"""py -3.11 -m gen serve [--port 5010] [--fake 20]
py -3.11 -m gen check"""
import argparse
import logging
import msvcrt
import threading
from logging.handlers import RotatingFileHandler

from . import CONFIG, DIST, STATE, system
from .comfy import MEMORY_LINE, NEEDS, ComfyEngine
from .engine import FakeEngine
from .jobs import Jobs
from .server import Server


def serve(port: int, fake: float | None) -> None:
    state = STATE if fake is None else STATE / f'fake-{port}'
    state.mkdir(parents=True, exist_ok=True)
    lock = open(state / 'lock', 'a')
    try:
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)  # two servers would both work through the same list
    except OSError:
        raise SystemExit('The job server is already running.') from None
    out = RotatingFileHandler(state / 'gen.log', maxBytes=1 << 20, backupCount=2, encoding='utf-8')
    logging.basicConfig(level=logging.INFO, handlers=[out], format='%(asctime)s %(levelname)s %(message)s')
    engine = ComfyEngine(state) if fake is None else FakeEngine(fake)
    jobs = Jobs(state, engine, getattr(engine, 'notify', None))
    try:
        server = Server(port, jobs, DIST)
    except OSError:
        raise SystemExit(f'Port {port} is taken.') from None
    threading.Thread(target=jobs.work, daemon=True).start()
    print(f'Easel on http://127.0.0.1:{port}' + (' (fake fills)' if fake is not None else ''), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


def check() -> None:
    engine = ComfyEngine()
    print('Settings  ', CONFIG if CONFIG.exists() else f'missing: copy {CONFIG.with_name("config.example.json").name} to {CONFIG.name}')
    print('Engine    ', engine.url, '(running)' if engine._up() else '(not running)')
    print('Folder    ', engine.folder, '' if engine.folder and (engine.folder / 'main.py').is_file() else '(no ComfyUI there)')
    for model in engine.models():
        print(f'{model["name"]:10}', 'ready' if model['ready'] else 'not ready')
        for where, name in engine.files[model['id']].values():
            file = engine._model_file(where, name)
            print(' ' * 11 + (f'{file.stat().st_size / 1e9:6.2f} GB  ' if file else 'missing    ') + f'{where[0]}/{name}')
    used, limit = system.commit()
    room = MEMORY_LINE * limit - used
    print(f'Memory     {used >> 30} of {limit >> 30} GB promised, room for {max(0, int(room)) >> 30} GB more, a start takes {NEEDS >> 30} GB'
          + ('' if room > NEEDS else ': fills would wait for memory'))


parser = argparse.ArgumentParser(prog='gen', description='The job server behind "Fill with a prompt".')
commands = parser.add_subparsers(dest='command', required=True)
s = commands.add_parser('serve', help='serve the built app and make fills')
s.add_argument('--port', type=int, default=5010)
s.add_argument('--fake', type=float, metavar='SECONDS', help='no model: every fill takes this long and changes nothing')
commands.add_parser('check', help='show what is found, start nothing')
args = parser.parse_args()
serve(args.port, args.fake) if args.command == 'serve' else check()
