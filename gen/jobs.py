"""The list of fills and the one thread that works through it. Each fill is a folder: job.json, the pictures, the result."""
import base64
import binascii
import logging
import re
import secrets
import shutil
import statistics
import subprocess
import threading
import time
from pathlib import Path

from . import MAX_PIXELS, MULTIPLE, Cancelled, FillError, Requeue
from .engine import Engine
from .files import png_size, read_json, write, write_json

log = logging.getLogger('gen')
UUID = re.compile(r'[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}')
PICTURES = ('picture', 'mask', 'paste')
SHOWN = ('id', 'state', 'phase', 'prompt', 'model', 'rect', 'document', 'created', 'started', 'finished', 'error')
UNFINISHED = ('waiting', 'working')
MAX_UNFINISHED, MAX_PROMPT, MAX_SIDE = 10, 1000, 100_000
KEEP = 30 * 86400
QUEUED = 'Waiting for the graphics card'


class Refused(Exception):
    """A request that is turned down, with a sentence for the person."""

    def __init__(self, status: int, words: str):
        super().__init__(words)
        self.status = status


def job_id(text) -> str:
    """Ids become folder names, so nothing but a plain uuid gets through."""
    if not isinstance(text, str) or not UUID.fullmatch(text):
        raise Refused(400, 'That is not a valid fill id.')
    return text


def _whole(value, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise Refused(400, 'The size or position of the area makes no sense.')
    return value


def _new(body: dict) -> tuple[dict, dict]:
    """What the page sent, checked: the fields to keep and the pictures as bytes."""
    prompt, rect, doc = body.get('prompt'), body.get('rect'), body.get('document')
    if not isinstance(prompt, str) or not isinstance(rect, dict) or not isinstance(doc, dict) or not isinstance(doc.get('name'), str):
        raise Refused(400, 'The request is missing something.')
    prompt = prompt.strip()
    if len(prompt) > MAX_PROMPT:
        raise Refused(400, f'Keep the description under {MAX_PROMPT} characters.')
    width, height = _whole(doc.get('width'), 1, MAX_SIDE), _whole(doc.get('height'), 1, MAX_SIDE)
    x, y = _whole(rect.get('x'), 0, width - 1), _whole(rect.get('y'), 0, height - 1)
    w, h = _whole(rect.get('w'), 1, width - x), _whole(rect.get('h'), 1, height - y)
    pictures, sizes = {}, {}
    for name in PICTURES:
        try:
            pictures[name] = base64.b64decode(body.get(name), validate=True)
            sizes[name] = png_size(pictures[name])
        except (TypeError, ValueError, binascii.Error):
            raise Refused(400, 'One of the pictures is not a PNG.') from None
    if body.get('reference') is not None:
        try:
            pictures['reference'] = base64.b64decode(body['reference'], validate=True)
            rw, rh = png_size(pictures['reference'])
        except (TypeError, ValueError, binascii.Error):
            raise Refused(400, 'The reference photo is not a PNG.') from None
        if not rw or not rh or rw * rh > MAX_PIXELS:
            raise Refused(400, 'The reference photo has a size the model cannot work with.')
    pw, ph = sizes['picture']
    if sizes['mask'] != (pw, ph) or sizes['paste'] != (w, h):
        raise Refused(400, 'The pictures do not fit together.')
    if not pw or not ph or pw % MULTIPLE or ph % MULTIPLE or pw * ph > MAX_PIXELS:
        raise Refused(400, 'The picture has a size the model cannot work with.')
    name = re.sub(r'[\x00-\x1f\x7f]', ' ', doc['name'])[:200]
    return {'prompt': prompt, 'whole': body.get('whole') is True, 'reference': 'reference' in pictures, 'rect': {'x': x, 'y': y, 'w': w, 'h': h},
            'document': {'name': name, 'width': width, 'height': height}}, pictures


class Run:
    """One fill as the engine sees it."""

    def __init__(self, jobs: 'Jobs', job: dict, resumed: bool):
        self._jobs, self.job, self.resumed, self.stop = jobs, job, resumed, threading.Event()

    def picture(self) -> bytes:
        return (self._jobs.folder(self.job) / 'picture.png').read_bytes()

    def mask(self) -> bytes:
        return (self._jobs.folder(self.job) / 'mask.png').read_bytes()

    def reference(self) -> bytes:
        return (self._jobs.folder(self.job) / 'reference.png').read_bytes()

    def phase(self, words: str) -> None:
        self.job['phase'] = words

    def keep(self, **values) -> None:
        """Remember something about this fill across a restart of the server."""
        self._jobs.keep(self.job, values)

    def check(self) -> None:
        if self.stop.is_set():
            raise Cancelled

    def sleep(self, seconds: float) -> None:
        self.stop.wait(seconds)
        self.check()


class Jobs:
    def __init__(self, state: Path, engine: Engine, notify: list[str] | None = None):
        self.root, self.engine, self.notify = state / 'jobs', engine, notify
        self.root.mkdir(parents=True, exist_ok=True)
        self.times_file = state / 'times.json'
        self.times = read_json(self.times_file, {})
        self.lock, self.wake = threading.RLock(), threading.Event()
        self.run: Run | None = None
        self.swept = 0.0
        self.news: dict | None = None  # the last long fill since the queue was empty
        self.jobs: dict[str, dict] = {}
        for folder in self.root.iterdir():
            job = read_json(folder / 'job.json')
            if job and job.get('id') == folder.name:
                self.jobs[folder.name] = job
            elif UUID.fullmatch(folder.name):
                shutil.rmtree(folder, ignore_errors=True)  # cut off half way, or damaged: nothing can show it any more

    # -- what the page asks ------------------------------------------------------------------------
    def status(self) -> dict:
        def usual(model: str, kind: str):
            times = self.times.get(model, {}).get(kind)
            return round(statistics.median(times)) if times else None
        return {'models': [{**m, 'warm': usual(m['id'], 'warm'), 'cold': usual(m['id'], 'cold')} for m in self.engine.models()],
                'loaded': self.engine.loaded, 'maxPixels': MAX_PIXELS, 'multiple': MULTIPLE}

    def all(self) -> list[dict]:
        with self.lock:
            return [self.show(j) for j in sorted(self.jobs.values(), key=lambda j: -j['created'])]

    def _usual(self, job: dict) -> dict:
        """How long fills like this one took. A second picture to read makes them slower, so those count apart."""
        return self.times.setdefault(job['model'] + ('+reference' if job.get('reference') else ''), {})

    def show(self, job: dict) -> dict:
        """A job the way contract.ts has it."""
        with self.lock:
            ahead = [j for j in self._unfinished() if j['created'] < job['created']] if job['state'] in UNFINISHED else []
            estimate = None
            if job['state'] in UNFINISHED:
                warm = job['warm'] if job['state'] == 'working' else (ahead[-1]['model'] if ahead else self.engine.loaded) == job['model']
                times = self._usual(job).get('warm' if warm else 'cold')
                estimate = round(statistics.median(times)) if times else None
            return {**{k: job[k] for k in SHOWN}, 'reference': bool(job.get('reference')), 'ahead': len(ahead), 'estimate': estimate}

    def put(self, id: str, body: dict) -> dict:
        with self.lock:
            if job_id(id) in self.jobs:
                return self.show(self.jobs[id])
        fields, pictures = _new(body)
        return self._add(id, body.get('model'), fields, pictures)

    def again(self, id: str, body: dict) -> dict:
        new = job_id(body.get('id'))
        with self.lock:
            if new in self.jobs:
                return self.show(self.jobs[new])
            job = self._get(id)
            names = (*PICTURES, 'reference') if job.get('reference') else PICTURES
            pictures = {n: (self.folder(job) / f'{n}.png').read_bytes() for n in names}
            return self._add(new, body.get('model') or job['model'], {k: job.get(k) for k in ('prompt', 'rect', 'document', 'whole', 'reference')}, pictures)

    def cancel(self, id: str) -> dict:
        with self.lock:
            job = self._get(id)
            if job['state'] in UNFINISHED:
                if self.run and self.run.job is job:
                    self.run.stop.set()
                self._end(job, 'cancelled', 'Stopped')
                self.wake.set()
            return self.show(job)

    def delete(self, id: str) -> None:
        with self.lock:
            self.cancel(id)
            folder = self.folder(self.jobs.pop(id))
            (folder / 'job.json').unlink(missing_ok=True)  # first: a folder without it is swept at the next start
            shutil.rmtree(folder, ignore_errors=True)

    def picture(self, id: str, name: str) -> bytes:
        with self.lock:
            job = self._get(id)
            if name not in ('result', 'paste', 'picture') or (name == 'result' and job['state'] != 'done'):
                raise Refused(404, 'There is no such picture.')
            return (self.folder(job) / f'{name}.png').read_bytes()

    # -- the list on disk ----------------------------------------------------------------------------
    def folder(self, job: dict) -> Path:
        return self.root / job['id']

    def _get(self, id: str) -> dict:
        if job_id(id) not in self.jobs:
            raise Refused(404, 'That fill is no longer in the list.')
        return self.jobs[id]

    def _unfinished(self) -> list[dict]:
        return sorted((j for j in self.jobs.values() if j['state'] in UNFINISHED), key=lambda j: j['created'])

    def _add(self, id: str, model, fields: dict, pictures: dict) -> dict:
        found = next((m for m in self.engine.models() if m['id'] == model), None)
        if not found:
            raise Refused(400, 'There is no such model.')
        if not found['ready']:
            raise Refused(409, f'{found["name"]} can\'t be used yet: some of its files are missing.')
        if fields.get('reference') and not found.get('reference'):
            raise Refused(400, f'{found["name"]} can\'t use a reference photo. Pick another model.')
        with self.lock:
            if id in self.jobs:  # the same request, twice at once
                return self.show(self.jobs[id])
            if len(self._unfinished()) >= MAX_UNFINISHED:
                raise Refused(429, f'{MAX_UNFINISHED} fills are waiting already. Let one finish first.')
            newest = max((j['created'] for j in self.jobs.values()), default=0)
            job = {'id': id, 'state': 'waiting', 'phase': QUEUED, **fields, 'model': model,
                   'created': max(time.time(), newest + .001), 'started': None, 'finished': None, 'error': None,
                   'seed': secrets.randbits(48), 'warm': False, 'prompt_id': None, 'retried': False}
            folder = self.folder(job)
            folder.mkdir(exist_ok=True)
            for name, data in pictures.items():
                write(folder / f'{name}.png', data)
            write_json(folder / 'job.json', job)
            self.jobs[id] = job
            self.wake.set()
            return self.show(job)

    def keep(self, job: dict, values: dict) -> None:
        with self.lock:
            job.update(values)
            if job['id'] in self.jobs:  # not one that was deleted meanwhile
                write_json(self.folder(job) / 'job.json', job)

    def _end(self, job: dict, state: str, phase: str, error: str | None = None) -> None:
        self.keep(job, {'state': state, 'phase': phase, 'finished': time.time(), 'error': error})

    # -- the worker ----------------------------------------------------------------------------------
    def work(self) -> None:
        while True:
            try:
                self.step()
            except Exception:  # a full disk, say: the thread has to outlive it
                log.exception('worker')
                time.sleep(5)

    def step(self) -> None:
        if time.time() - self.swept > 86400:
            self._sweep()
        with self.lock:
            queue = self._unfinished()
            # One that was working when the server stopped goes before the rest.
            job = next((j for j in queue if j['state'] == 'working'), queue[0] if queue else None)
        if not job:
            self._tell()
            self.engine.idle()
            return self._rest()
        resumed = job['prompt_id'] is not None  # anything earlier starts from the top, memory check included
        blocked = None if resumed else self.engine.blocked()
        with self.lock:
            if job['state'] not in UNFINISHED:  # stopped while the engine was looking
                return
            if blocked:
                job['phase'] = blocked
            elif not resumed:
                self.keep(job, {'state': 'working', 'started': time.time(), 'warm': self.engine.loaded == job['model']})
            self.run = run = None if blocked else Run(self, job, resumed)
        self._make(run) if run else self._rest()

    def _rest(self) -> None:
        self.wake.wait(20)
        self.wake.clear()

    def _make(self, run: Run) -> None:
        job, result, error = run.job, None, None
        try:
            run.check()
            result = self.engine.run(run)
        except Cancelled:
            pass
        except Requeue:
            return self._settle(run, lambda: self.keep(job, {'state': 'waiting', 'phase': QUEUED, 'started': None,
                                                             'prompt_id': None, 'retried': True}))
        except FillError as e:
            error = str(e)
        except Exception:
            if not run.stop.is_set():  # its pictures can be gone by now if it was deleted
                log.exception('fill %s', job['id'])
            error = 'Something went wrong while making this fill. Try again.'

        def settle():
            if result is None:
                return self._end(job, 'failed', 'Failed', error)
            write(self.folder(job) / 'result.png', result)
            self._end(job, 'done', 'Done')
            if not run.resumed and job['started']:
                self._time(job)
        self._settle(run, settle)
        if job['state'] in ('done', 'failed') and job['finished'] - (job['started'] or job['finished']) > 120:
            self.news = job

    def _settle(self, run: Run, change) -> None:
        """Record how it went, unless the person stopped it first: then whatever arrived late is dropped."""
        with self.lock:
            self.run = None
            if run.job['state'] == 'working':
                change()

    def _time(self, job: dict) -> None:
        kinds = self._usual(job)
        kind = 'warm' if job['warm'] else 'cold'
        kinds[kind] = [*kinds.get(kind, []), round(job['finished'] - job['started'], 1)][-10:]
        write_json(self.times_file, self.times)

    def _sweep(self) -> None:
        self.swept = time.time()
        with self.lock:
            for job in [j for j in self.jobs.values() if j['state'] not in UNFINISHED and j['finished'] < self.swept - KEEP]:
                self.delete(job['id'])

    def _tell(self) -> None:
        """One message when the last fill is through. The document's name only: the words typed stay here."""
        job, self.news = self.news, None
        if not job or not self.notify:
            return
        title = 'Fill ready' if job['state'] == 'done' else 'Fill failed'
        message = f'{job["document"]["name"]}, took {round((job["finished"] - job["started"]) / 60)}m'
        try:
            subprocess.run([*self.notify, title, message], stdin=subprocess.DEVNULL, capture_output=True, timeout=60,
                           creationflags=0x08000000, check=True)
        except (OSError, subprocess.SubprocessError) as e:
            log.warning('notify: %s', type(e).__name__)
