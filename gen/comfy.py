"""Fills made by a ComfyUI on this PC. Other apps use the same ComfyUI, so this only ever touches its own prompts, and
only ends a ComfyUI it started itself, when nobody has anything in the queue.

Learned the hard way: its web server goes silent for minutes while a model loads (slow is not dead), a second copy
started by mistake can take the whole PC down, and it can die or hang in the middle of a picture."""
import base64
import json
import logging
import math
import os
import socket
import struct
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import NoReturn

from . import CONFIG, STATE, Cancelled, FillError, Requeue, system
from .engine import Engine
from .files import png_size, read_json, write_json
from .graphs import MODELS

log = logging.getLogger('gen')
STALL = 600          # seconds without any progress before a running picture counts as hung
START_LIMIT = 900    # cold starts of up to 9 minutes have been seen
NEEDS = 25 << 30     # what a ComfyUI with a model in it adds to the memory in use
MEMORY_LINE = .85    # share of the limit past which Windows itself is in danger
LOADING, DRAWING, FINISHING = 'Loading the model', 'Drawing {} of {}', 'Finishing'


class Gone(Exception):
    """Nothing listens at ComfyUI's address."""


class Slow(Exception):
    """It is there but does not answer, as while a model loads."""


class Progress(threading.Thread):
    """Reads ComfyUI's websocket for the step count, which its other addresses don't give. Only that: whether a fill is
    done comes from asking, so a lost socket costs a number on the screen and nothing else."""

    def __init__(self, host: str, port: int, client: str):
        super().__init__(daemon=True)
        self.at, self.client = (host, port), client
        self.node, self.step, self.steps, self.changes = None, 0, 0, 0
        self.closed, self.sock, self.connected = threading.Event(), None, False

    def run(self):
        while not self.closed.is_set():
            try:
                self._listen()
            except (OSError, ValueError, struct.error):
                pass
            self.connected = False
            self.closed.wait(1)  # also lets ComfyUI forget the old socket, or it drops the new one with it

    def _listen(self):
        with socket.create_connection(self.at, 10) as self.sock, self.sock.makefile('rb') as f:
            self.sock.sendall(f'GET /ws?clientId={self.client} HTTP/1.1\r\nHost: {self.at[0]}:{self.at[1]}\r\nUpgrade: websocket\r\n'
                              f'Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: '
                              f'{base64.b64encode(os.urandom(16)).decode()}\r\n\r\n'.encode())
            if b' 101 ' not in f.readline():
                raise ValueError('no websocket')
            while f.readline().strip():
                pass
            self.connected = True
            self.sock.settimeout(120)  # silent that long: connect again, in case the line is dead
            while True:
                kind, size = f.read(2)
                size &= 127
                if size > 125:
                    size, = struct.unpack('>H', f.read(2)) if size == 126 else struct.unpack('>Q', f.read(8))
                data = f.read(size)
                if kind & 15 == 1:
                    self._heard(json.loads(data))
                elif kind & 15 == 8:
                    return

    def _heard(self, message: dict):
        kind, data = message.get('type'), message.get('data') or {}
        if kind == 'executing':
            now = (data.get('node'), 0, 0)
            if now[0] == self.node:  # ComfyUI repeats it after a reconnect
                return
        elif kind == 'progress':
            now = (data.get('node'), int(data.get('value') or 0), int(data.get('max') or 0))
        else:
            return
        if now != (self.node, self.step, self.steps):
            self.node, self.step, self.steps = now
            self.changes += 1

    def words(self) -> str:
        if self.node in ('dec', 'out'):
            return FINISHING
        if self.node == 'ks' and self.step:  # before the first step is through, the model is still going to the card
            return DRAWING.format(min(self.step + 1, self.steps), self.steps)
        return LOADING

    def close(self):
        self.closed.set()
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except (OSError, AttributeError):
            pass


class ComfyEngine(Engine):
    def __init__(self, state: Path = STATE, config: Path = CONFIG):
        c = read_json(config, {})
        if not c and config.exists():
            raise SystemExit(f'{config} is not valid JSON.')
        self.url = c.get('comfy', 'http://127.0.0.1:8188').rstrip('/')
        parts = urllib.parse.urlsplit(self.url)
        self.at = (parts.hostname, parts.port or 80)
        self.folder = Path(c['folder']) if c.get('folder') else None
        self.command = c.get('start')
        self.idle_after = 60 * c.get('idleMinutes', 10)
        self.notify = c.get('notify')
        self.files = {id: {role: (where, c.get('files', {}).get(id, {}).get(role, name)) for role, (where, name) in m['files'].items()}
                      for id, m in MODELS.items()}
        self.log = state / 'comfyui.log'
        self.mine_file, self.last_file = state / 'engine.json', state / 'loaded.json'
        self.used, self.latest = time.monotonic(), None
        # No proxy: Windows' own proxy settings would apply to 127.0.0.1 too.
        self.open = urllib.request.build_opener(urllib.request.ProxyHandler({})).open

    # -- talking to it -------------------------------------------------------------------------------
    def _ask(self, path: str, body=None, timeout: float = 60, kind: str = 'application/json') -> bytes:
        data = json.dumps(body).encode() if isinstance(body, dict) else body
        try:
            with self.open(urllib.request.Request(self.url + path, data, {'Content-Type': kind} if data else {}), timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError:
            raise
        except OSError as e:
            refused = isinstance(getattr(e, 'reason', e), ConnectionRefusedError)
            raise (Gone if refused else Slow)(str(e)) from None
        except Exception as e:  # http.client's own: cut off halfway
            raise Slow(type(e).__name__) from None

    def _json(self, path: str, body=None, timeout: float = 60):
        return json.loads(self._ask(path, body, timeout))

    def _patient(self, *ask, **how) -> bytes:
        for left in (2, 1, 0):
            try:
                return self._ask(*ask, **how)
            except Slow:
                if not left:
                    raise
                time.sleep(2)

    def _known(self, prompt: str) -> dict | None:
        try:
            return self._json(f'/api/jobs/{prompt}')
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            raise Slow(str(e)) from None

    def _up(self) -> bool:
        try:
            self._ask('/system_stats', timeout=5)
            return True
        except (Gone, Slow, urllib.error.HTTPError):
            return False

    def _listening(self) -> bool:
        try:
            socket.create_connection(self.at, 5).close()
            return True
        except TimeoutError:
            return True
        except OSError:
            return False

    # -- its process ---------------------------------------------------------------------------------
    def _mine(self) -> int | None:
        """The ComfyUI this server started, if it is still running."""
        kept = read_json(self.mine_file) or {}
        return kept['pid'] if kept.get('born') and system.born(kept['pid']) == kept['born'] else None

    def _start(self) -> int:
        if not self.folder or not self.command:
            raise FillError('The image engine is not running, and the settings don\'t say how to start it.')
        try:
            pid = system.launch(self.command, self.folder, self.log)
        except (OSError, ValueError, subprocess.SubprocessError) as e:
            log.error('start: %s', e)
            raise FillError('The image engine could not be started.') from None
        write_json(self.mine_file, {'pid': pid, 'born': system.born(pid)})
        log.info('started ComfyUI, process %s', pid)
        return pid

    def _stop(self, pid: int) -> None:
        log.info('ending ComfyUI, process %s', pid)
        system.end(pid)
        self.mine_file.unlink(missing_ok=True)
        self.loaded = None

    def _ensure(self, run) -> None:
        """Wait until it answers. Starts one only when there is none at all: not ours, not one another app is starting."""
        mine, looked, end = self._mine(), None, time.monotonic() + START_LIMIT
        while not self._up():
            run.phase('Starting the image engine')
            run.check()
            now = time.monotonic()
            if mine and self._mine() != mine:
                raise FillError(self._died())
            if now > end:
                if mine and not self._listening():
                    self._stop(mine)
                raise FillError(f'The image engine did not start within {START_LIMIT // 60} minutes. Try again.')
            if not mine and (looked is None or now - looked > 60) and not self._listening():
                try:
                    if not self.folder or not system.running_from(self.folder):
                        mine = self._start()
                except (OSError, subprocess.SubprocessError):
                    pass  # Windows is too busy to say: ask again in a minute rather than risk a second copy
                looked = time.monotonic()
            run.sleep(2)

    def _died(self) -> str:
        try:
            last = self.log.read_text('utf-8', 'replace').rstrip().rsplit('\n', 1)[-1]
        except OSError:
            last = ''
        log.error('stopped while starting: %s', last[-300:])
        if 'WinError 4551' in last:
            return 'Windows (Smart App Control) blocked a part of the image engine, so it can\'t start. Try again later.'
        return 'The image engine stopped while it was starting. Try again.'

    # -- what jobs.py asks ---------------------------------------------------------------------------
    def _model_file(self, where: tuple, name: str) -> Path | None:
        found = [p for w in where if self.folder and (p := self.folder / 'models' / w / name).is_file()]
        return found[0] if found else None

    def models(self):
        return [{'id': id, 'name': m['name'], 'note': m['note'], 'ask': m['ask'], 'reference': m.get('reference', False),
                 'ready': all(self._model_file(*f) for f in self.files[id].values())} for id, m in MODELS.items()]

    def _look(self) -> None:
        """Which model is loaded: ours, if the last thing ComfyUI finished was our last fill."""
        try:
            latest = next(iter(self._json('/history?max_items=1', timeout=10)), None)
        except (Gone, Slow, urllib.error.HTTPError):
            self.loaded = None
            raise
        if latest != self.latest:
            self.latest, self.used = latest, time.monotonic()
        last = read_json(self.last_file) or {}
        self.loaded = last['model'] if latest and last.get('prompt') == latest else None

    def blocked(self):
        try:
            self._look()
            if self.latest:  # it has drawn something, so a model is in memory already
                return None
        except Slow:
            return None
        except (Gone, urllib.error.HTTPError):
            pass
        used, limit = system.commit()
        short = used + NEEDS - MEMORY_LINE * limit
        return f'Waiting for memory: free {math.ceil(short / 2 ** 30)} GB more' if (self.latest is None or not self._mine()) and short > 0 else None

    def idle(self):
        try:
            self._look()
            queue = self._json('/queue', timeout=10)
        except (Gone, Slow, urllib.error.HTTPError):
            return
        if queue['queue_running'] or queue['queue_pending']:
            self.used = time.monotonic()
        elif time.monotonic() - self.used > self.idle_after and (mine := self._mine()):
            self._stop(mine)

    def run(self, run):
        prompt = run.job['prompt_id']
        if not prompt:
            self._ensure(run)
        elif not self._remembers(run, prompt):  # the server was restarted, and ComfyUI too
            self._lost(run)
        progress = Progress(*self.at, prompt or str(uuid.uuid4()))
        progress.start()
        try:
            if not prompt:
                self._submit(run, progress.client)
            return self._result(self._follow(run, progress))
        except Cancelled:
            self._cancel(progress.client)
            raise
        except Gone:
            self._lost(run)
        except Slow as e:
            log.warning('fill %s: %s', run.job['id'], e)
            raise FillError('The image engine stopped answering. Try again.') from None
        finally:
            self.used = time.monotonic()
            progress.close()

    @staticmethod
    def _lost(run) -> NoReturn:
        """The engine died with this fill in it, most often because the graphics driver was reset. Made again once."""
        log.warning('fill %s: the engine is gone, %s', run.job['id'], 'for the second time' if run.job['retried'] else 'making it again')
        if run.job['retried']:
            raise FillError('The image engine stopped twice while making this. Try again.') from None
        raise Requeue from None

    def _remembers(self, run, prompt: str) -> bool:
        end = time.monotonic() + STALL
        while time.monotonic() < end:
            try:
                return bool(self._known(prompt))
            except Gone:
                return False
            except Slow:
                run.sleep(5)
        return False

    def _submit(self, run, prompt: str) -> None:
        run.phase(LOADING)
        names = [self._upload(f'{prompt}{suffix}.png', data) for suffix, data in (('', run.picture()), ('-mask', run.mask()))]
        reference = {'reference': self._upload(f'{prompt}-reference.png', run.reference())} if run.job.get('reference') else {}
        run.keep(prompt_id=prompt)  # before sending: a restart in between has to know what to look for
        run.check()
        model = run.job['model']
        graph = MODELS[model]['graph']({role: name for role, (_, name) in self.files[model].items()}, *names, run.job['prompt'],
                                       *png_size(run.picture()), run.job['seed'], run.job.get('whole', False), **reference)
        for left in (2, 1, 0):
            try:
                self._ask('/prompt', {'prompt': graph, 'prompt_id': prompt, 'client_id': prompt}, timeout=STALL)
                return
            except urllib.error.HTTPError as e:
                self._log_refusal(e)
                raise FillError('The image engine turned this fill down. Its version or model files may not fit.') from None
            except Slow:  # it doesn't notice duplicates, so look before sending again
                time.sleep(2)
                if self._known(prompt):
                    return
                if not left:
                    raise

    @staticmethod
    def _log_refusal(e: urllib.error.HTTPError) -> None:
        try:  # types and node names only: the details can hold the prompt
            body = json.loads(e.read())
            nodes = {n: [x.get('type') for x in v.get('errors', [])] for n, v in (body.get('node_errors') or {}).items()}
            log.error('turned down: %s %s', (body.get('error') or {}).get('type'), nodes)
        except (ValueError, AttributeError, OSError):
            log.error('turned down: %s', e.code)

    def _upload(self, name: str, png: bytes) -> str:
        """Into ComfyUI's temp folder, which it empties when it starts."""
        edge = uuid.uuid4().hex
        fields = ''.join(f'--{edge}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'
                         for k, v in (('type', 'temp'), ('subfolder', 'easel'), ('overwrite', 'true')))
        body = (f'{fields}--{edge}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\nContent-Type: image/png\r\n\r\n'
                .encode() + png + f'\r\n--{edge}--\r\n'.encode())
        self._patient('/upload/image', body, kind=f'multipart/form-data; boundary={edge}')
        return f'easel/{name} [temp]'

    def _follow(self, run, progress: Progress) -> dict:
        """Until ComfyUI is through with it. Returns what it says about the finished prompt."""
        quiet, changes, before, gone, missing = 0.0, 0, time.monotonic(), 0, 0
        while True:
            run.check()
            try:
                info, gone = self._known(run.job['prompt_id']), 0
            except Gone:  # one refused connection proves little
                if (gone := gone + 1) == 3:
                    raise
                info = {'status': 'silent'}
            except Slow:
                info = {'status': 'silent'}
            state = info['status'] if info else 'missing'
            if state == 'completed':
                write_json(self.last_file, {'prompt': run.job['prompt_id'], 'model': run.job['model']})
                self.loaded = run.job['model']
                return info
            if state == 'failed':
                raise FillError(self._why(info.get('execution_error') or {}))
            if state == 'cancelled':
                raise FillError('This fill was stopped in the image engine.')
            missing = missing + 1 if state == 'missing' else 0
            if missing == 3:
                raise FillError('The image engine was restarted while this was being made. Try again.')

            now = time.monotonic()
            # Only a picture of ours that is being drawn can hang, and without the progress line there is nothing to tell it by.
            if run.job['started'] and (state == 'silent' or progress.connected):
                quiet += min(now - before, 90)  # not the hours the PC was asleep
            before = now
            if state == 'pending':  # behind another app's picture: none of our time has started
                quiet = 0
                run.phase('Waiting for the graphics card')
                if run.job['started']:
                    run.keep(started=None, warm=False)
            else:
                if state == 'in_progress' and not run.job['started']:
                    run.keep(started=time.time())
                if progress.changes != changes:
                    quiet, changes = 0, progress.changes
                if run.job['started']:  # else still behind someone else's, and it just isn't answering
                    run.phase(progress.words())
            if quiet > STALL:
                self._unhang(run)
                raise FillError(f'Nothing moved for {STALL // 60} minutes, so this fill was stopped. Try again.')
            run.sleep(1.5)

    def _result(self, info: dict) -> bytes:
        try:
            image = info['outputs']['out']['images'][0]
            png = self._patient('/view?' + urllib.parse.urlencode({k: image[k] for k in ('filename', 'subfolder', 'type')}))
            png_size(png)
            return png
        except (KeyError, IndexError, ValueError, urllib.error.HTTPError) as e:
            log.error('result: %r', e)
            raise FillError('The picture was made but could not be fetched. Try again.') from None

    @staticmethod
    def _why(error: dict) -> str:
        kind, message = str(error.get('exception_type')), str(error.get('exception_message'))
        log.error('%s in %s: %s\n%s', kind, error.get('node_type'), message[:500], ''.join(error.get('traceback') or []))
        text = f'{kind} {message}'.lower()
        if 'outofmemory' in text or 'out of memory' in text or 'not enough memory' in text or 'paging file' in text:
            return 'The graphics card ran out of memory. Close other programs that use it and try again.'
        return 'The image engine ran into a problem. Try again.'

    def _cancel(self, prompt: str) -> None:
        try:  # by id, so it can't hit another app's picture
            self._patient(f'/api/jobs/{prompt}/cancel', b'{}')
        except (Gone, Slow, urllib.error.HTTPError) as e:
            log.warning('cancel: %r', e)

    def _unhang(self, run) -> None:
        """A hung ComfyUI ignores a cancel and would hold up every fill after this one. Ending it is fine only if it is
        ours and nobody else is waiting in it."""
        prompt = run.job['prompt_id']
        self._cancel(prompt)
        try:
            time.sleep(10)
            queue = self._json('/queue')
            others = [q for q in queue['queue_running'] + queue['queue_pending'] if q[1] != prompt]
            stuck = bool(queue['queue_running'])
        except (Gone, Slow, urllib.error.HTTPError):  # it doesn't even answer, so nothing in it will ever finish
            others, stuck = [], run.job['started'] is not None  # not while ours was still behind someone else's
        if stuck and not others and (mine := self._mine()):
            self._stop(mine)
