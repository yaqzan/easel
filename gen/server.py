"""The web server: the built app from dist/ and the fills under gen/, on 127.0.0.1 and for this PC only."""
import json
import logging
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .jobs import Jobs, Refused

log = logging.getLogger('gen')
MAX_BODY = 40 << 20
# Headers only a tunnel or proxy adds. Whatever comes through one is not this PC, though it arrives from 127.0.0.1.
FORWARDED = ('cf-connecting-ip', 'cf-ray', 'tailscale-funnel-request', 'x-forwarded-for')
# In step with ops/easel.example.caddy, except that nothing may frame a page that can start work on this PC.
HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; "
                               "connect-src 'self' blob: data:; font-src 'self' data:; object-src 'none'; base-uri 'none'; "
                               "form-action 'none'; frame-ancestors 'none'",
}
# Own table: Python's asks the Windows registry, where any program can have changed what .js means.
TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
         '.txt': 'text/plain; charset=utf-8', '.ts': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
         '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.woff2': 'font/woff2', '.wasm': 'application/wasm'}
# Only switches fills on. The build's own settings stay in force, and broken ones still keep Easel from starting.
CONFIG_JS = b"import own from './easel.config.own.js';\nexport default own && typeof own === 'object' ? { ...own, fill: true } : own;\n"


def static_file(root: Path, rel: str) -> Path | None:
    """The file in `root` that `rel` names, or None. Judged by its text before the disk is touched: on Windows a `C:` or
    `\\\\host\\share` part leaves the folder, and only looking at a share already sends that host a password hash."""
    if any(p in ('', '.', '..') or '\\' in p or ':' in p or '\0' in p for p in rel.split('/')):
        return None
    f = (root / rel).resolve()
    return f if root.resolve() in f.parents and f.is_file() else None


class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # on Windows it would let a second server share the port unnoticed
    daemon_threads = True

    def __init__(self, port: int, jobs: Jobs, dist: Path):
        super().__init__(('127.0.0.1', port), Handler)
        self.jobs, self.dist = jobs, dist
        self.names = tuple(f'{h}:{self.server_port}' for h in ('127.0.0.1', 'localhost'))

    def server_bind(self):
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class Handler(BaseHTTPRequestHandler):
    server: Server
    server_version, sys_version = 'Easel', ''
    timeout = 60

    def log_message(self, *args):
        pass

    def _send(self, status: int, body: bytes, kind: str, cache: str = 'private, no-store'):
        self.send_response(status)
        for k, v in {**HEADERS, 'Content-Type': kind, 'Content-Length': str(len(body)), 'Cache-Control': cache}.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def _gate(self, writes: bool) -> None:
        """Every site open in the browser can reach 127.0.0.1, so say no to anything Easel's own page would not send."""
        h = self.headers
        hosts = h.get_all('Host') or []
        if len(hosts) != 1 or hosts[0] not in self.server.names or any(f in h for f in FORWARDED):
            raise Refused(403, 'This only answers the PC it runs on.')
        if h.get('Sec-Fetch-Site', 'none') not in ('same-origin', 'none'):
            raise Refused(403, 'This does not answer other sites.')
        if writes and (h.get('X-Easel') != '1' or h.get('Origin', f'http://{hosts[0]}') != f'http://{hosts[0]}'):
            raise Refused(403, 'This only takes orders from Easel.')

    def _drain(self) -> bytes:
        """Read what was sent even when the answer is no, or the browser reports a broken line instead of the answer."""
        size = self.headers.get('Content-Length', '0')
        if not size.isdecimal() or 'Transfer-Encoding' in self.headers:
            raise Refused(411, 'The request has no size.')
        if int(size) > MAX_BODY:
            for _ in range(min(int(size), 5 * MAX_BODY) >> 20):
                if not self.rfile.read(1 << 20):
                    break
            raise Refused(413, 'The picture is too large to send.')
        return self.rfile.read(int(size))

    def _body(self, raw: bytes) -> dict:
        if self.headers.get_content_type() != 'application/json':
            raise Refused(415, 'Only JSON is accepted.')
        try:
            body = json.loads(raw)
        except (ValueError, RecursionError):
            body = None
        if not isinstance(body, dict):
            raise Refused(400, 'The request could not be read.')
        return body

    def _handle(self):
        path, writes = self.path.split('?')[0], self.command not in ('GET', 'HEAD')
        try:
            raw = self._drain()
            self._gate(writes)
            if path.startswith('/gen/'):
                answer = self._gen(path[5:].split('/'), raw)
                if isinstance(answer, bytes):
                    return self._send(200, answer, 'image/png')
                return self._send(200, json.dumps(answer).encode(), 'application/json')
            if writes:
                raise Refused(405, 'That is not possible here.')
            self._static(path)
        except Refused as e:
            self._send(e.status, json.dumps({'error': str(e)}).encode(), 'application/json')
        except (ConnectionError, TimeoutError):
            pass  # the page went away
        except Exception:
            log.exception('%s %s', self.command, path)
            self._send(500, b'{"error": "Something went wrong here. Try again."}', 'application/json')

    do_GET = do_HEAD = do_PUT = do_POST = do_DELETE = _handle

    def _gen(self, parts: list[str], raw: bytes):
        jobs, method = self.server.jobs, 'GET' if self.command == 'HEAD' else self.command
        match method, parts:
            case 'GET', ['status']:
                return jobs.status()
            case 'GET', ['jobs']:
                return {'jobs': jobs.all()}
            case 'GET', ['jobs', id, file] if file.endswith('.png'):
                return jobs.picture(id, file[:-4])
            case 'PUT', ['jobs', id]:
                return jobs.put(id, self._body(raw))
            case 'POST', ['jobs', id, 'cancel']:
                return jobs.cancel(id)
            case 'POST', ['jobs', id, 'again']:
                return jobs.again(id, self._body(raw))
            case 'DELETE', ['jobs', id]:
                jobs.delete(id)
                return {}
        raise Refused(404, 'There is nothing here.')

    def _static(self, path: str):
        rel = path[1:] or 'index.html'
        if rel == 'easel.config.js':
            return self._send(200, CONFIG_JS, TYPES['.js'])
        own = rel == 'easel.config.own.js'
        file = static_file(self.server.dist, 'easel.config.js' if own else rel)
        if not file:
            raise Refused(404, 'There is nothing here.' if rel != 'index.html' else 'Easel is not built yet: npm run build.')
        cache = 'private, no-store' if own else 'public, max-age=31536000, immutable' if rel.startswith('assets/') else 'no-cache'
        self._send(200, file.read_bytes(), TYPES.get(file.suffix, 'application/octet-stream'), cache)
