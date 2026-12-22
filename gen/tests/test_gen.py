"""Rules of the job server whose breaking nobody would notice. Run: py -3.11 -m unittest discover -s gen/tests -t ."""
import base64
import http.client
import json
import tempfile
import threading
import time
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from gen.comfy import ComfyEngine
from gen.engine import Engine, FakeEngine
from gen.files import flat_png
from gen.jobs import Jobs
from gen.server import Server

PICTURE, RESULT = flat_png(64, 64, b'\1\2\3'), flat_png(64, 64, b'\7\7\7')


def new_job(**changes) -> dict:
    png = lambda data: base64.b64encode(data).decode()
    return {'prompt': 'a red hat', 'model': 'zimage', 'picture': png(PICTURE), 'mask': png(PICTURE), 'paste': png(flat_png(30, 20, b'\xff' * 3)),
            'rect': {'x': 5, 'y': 5, 'w': 30, 'h': 20}, 'document': {'name': 'beach.psd', 'width': 100, 'height': 80}, **changes}


class Case(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.state = Path(temp.name)

    def serve(self, engine: Engine) -> Jobs:
        dist = self.state / 'dist'
        dist.mkdir()
        (dist / 'index.html').write_text('page')
        (self.state / 'secret.txt').write_text('secret')
        jobs = Jobs(self.state, engine)
        self.server = Server(0, jobs, dist)
        self.background(self.server)
        return jobs

    def background(self, server):
        threading.Thread(target=server.serve_forever, args=(.02,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def ask(self, method: str, path: str, body=None, **headers) -> tuple[int, bytes]:
        port = self.server.server_port
        c = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        self.addCleanup(c.close)
        send = {'Host': f'127.0.0.1:{port}', 'Content-Type': 'application/json', 'X-Easel': '1',
                **{k.replace('_', '-'): v for k, v in headers.items()}}
        c.request(method, path, None if body is None else json.dumps(body), {k: v for k, v in send.items() if v is not None})
        answer = c.getresponse()
        return answer.status, answer.read()


class Gate(Case):
    """A web page elsewhere, a re-pointed domain name and the public tunnel can all reach 127.0.0.1. None may get in."""

    def test_only_this_pcs_own_page_gets_in(self):
        self.serve(FakeEngine(0))
        port = self.server.server_port
        job = f'/gen/jobs/{uuid.uuid4()}'
        self.assertEqual(self.ask('GET', '/')[0], 200)
        self.assertEqual(self.ask('GET', '/', Host=f'localhost:{port}', Sec_Fetch_Site='none')[0], 200)
        for headers in ({'Host': f'evil.example:{port}'}, {'Host': '127.0.0.1'}, {'Host': f'127.0.0.1:{port + 1}'},
                        {'Sec_Fetch_Site': 'cross-site'}, {'Sec_Fetch_Site': 'same-site'}, {'CF_Connecting_IP': '1.2.3.4'},
                        {'CF_Ray': 'x'}, {'Tailscale_Funnel_Request': '?1'}, {'X_Forwarded_For': '1.2.3.4'}):
            for method, path, body in (('GET', '/', None), ('GET', '/gen/jobs', None), ('PUT', job, new_job())):
                with self.subTest(headers, method=method, path=path):
                    self.assertEqual(self.ask(method, path, body, **headers)[0], 403)
        for headers in ({'X_Easel': None}, {'Origin': 'http://evil.example'}, {'Origin': f'http://127.0.0.1:{port + 1}'}, {'Origin': 'null'}):
            with self.subTest(headers):
                self.assertEqual(self.ask('PUT', job, new_job(), **headers)[0], 403)
        self.assertEqual(json.loads(self.ask('GET', '/gen/jobs')[1]), {'jobs': []})
        self.assertEqual(self.ask('PUT', job, new_job(), Origin=f'http://127.0.0.1:{port}', Sec_Fetch_Site='same-origin')[0], 200)

    def test_ids_and_file_names_stay_in_their_folder(self):
        jobs = self.serve(FakeEngine(0))
        id = str(uuid.uuid4())
        self.assertEqual(self.ask('PUT', f'/gen/jobs/{id}', new_job())[0], 200)
        for path in ('/../secret.txt', '/..%2fsecret.txt', '/..\\secret.txt', '/C:/Windows/win.ini', '//127.0.0.1/c$/x', '/a//b',
                     f'/gen/jobs/{id}/job.json', f'/gen/jobs/{id}/mask.png', f'/gen/jobs/{id}/../{id}/picture.png',
                     f'/gen/jobs/{id}/..\\{id}\\picture.png', f'/gen/jobs/{id}/result.png'):
            with self.subTest(path):
                status, body = self.ask('GET', path)
                self.assertIn(status, (400, 404))
                self.assertNotIn(b'secret', body)
        for bad in ('..', id.upper(), id + '%0a', id + '.', id[:-1], '..%5c' + id):
            with self.subTest(bad):
                self.assertIn(self.ask('PUT', f'/gen/jobs/{bad}', new_job())[0], (400, 404))
                self.assertIn(self.ask('DELETE', f'/gen/jobs/{bad}')[0], (400, 404))
        self.assertEqual([f.name for f in jobs.root.iterdir()], [id])


class Held(Engine):
    """Works on a fill until told to finish, whether or not it was stopped meanwhile."""

    def __init__(self):
        self.started, self.finish = threading.Event(), threading.Event()

    def models(self):
        return FakeEngine(0).models()

    def run(self, run):
        self.started.set()
        self.finish.wait(10)
        return RESULT


class Work(Case):
    def test_sent_twice_is_one_fill(self):
        """The page sends again when an answer gets lost. That must not cost another quarter of an hour."""
        jobs = Jobs(self.state, FakeEngine(0))
        id = str(uuid.uuid4())
        first = jobs.put(id, new_job())
        self.assertEqual(jobs.put(id, new_job(prompt='something else')), first)
        jobs.step()
        self.assertEqual(jobs.put(id, new_job())['state'], 'done')
        self.assertEqual(jobs.picture(id, 'result'), PICTURE)

    def test_a_stopped_fill_never_gets_a_result(self):
        engine = Held()
        jobs = Jobs(self.state, engine)
        id = str(uuid.uuid4())
        jobs.put(id, new_job())
        worker = threading.Thread(target=jobs.step)
        worker.start()
        engine.started.wait(10)
        self.assertEqual(jobs.cancel(id)['state'], 'cancelled')
        engine.finish.set()
        worker.join(10)
        self.assertEqual(jobs.all()[0]['state'], 'cancelled')
        self.assertFalse((jobs.root / id / 'result.png').exists())

    def test_stopping_a_finished_fill_keeps_its_result(self):
        jobs = Jobs(self.state, FakeEngine(0))
        id = str(uuid.uuid4())
        jobs.put(id, new_job())
        jobs.step()
        self.assertEqual(jobs.cancel(id)['state'], 'done')
        self.assertEqual(jobs.picture(id, 'result'), PICTURE)


class Comfy(BaseHTTPRequestHandler):
    """As much of ComfyUI as looking up one finished prompt takes."""

    def do_GET(self):
        known = self.path == f'/api/jobs/{self.server.prompt}'
        body = RESULT if self.path.startswith('/view?filename=a.png') else json.dumps(
            {'status': 'completed', 'outputs': {'out': {'images': [{'filename': 'a.png', 'subfolder': '', 'type': 'temp'}]}}} if known else {}).encode()
        self.send_response(200 if known or body is RESULT else 404)
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        self.server.posts.append(self.path)
        self.send_response(200)
        self.end_headers()

    def log_message(self, *args):
        pass


class Restart(Case):
    """The server can be restarted in the middle of a fill. ComfyUI keeps drawing, and that work must not be lost."""

    def restarted(self, comfy_knows: bool) -> Jobs:
        comfy = ThreadingHTTPServer(('127.0.0.1', 0), Comfy)
        comfy.prompt, comfy.posts = str(uuid.uuid4()) if comfy_knows else None, []
        self.background(comfy)
        self.comfy = comfy
        before = Jobs(self.state, FakeEngine(0))
        id = str(uuid.uuid4())
        before.put(id, new_job())
        before.keep(before.jobs[id], {'state': 'working', 'started': time.time(), 'prompt_id': comfy.prompt or str(uuid.uuid4())})
        config = self.state / 'config.json'
        config.write_text(json.dumps({'comfy': f'http://127.0.0.1:{comfy.server_port}'}))
        return Jobs(self.state, ComfyEngine(self.state, config))

    def test_the_result_is_fetched_and_nothing_is_made_twice(self):
        jobs = self.restarted(comfy_knows=True)
        jobs.step()
        job = jobs.all()[0]
        self.assertEqual((job['state'], job['error']), ('done', None))
        self.assertEqual(jobs.picture(job['id'], 'result'), RESULT)
        self.assertEqual(self.comfy.posts, [])

    def test_a_lost_fill_is_made_again_once(self):
        jobs = self.restarted(comfy_knows=False)
        jobs.step()
        self.assertEqual(jobs.all()[0]['state'], 'waiting')
        job = next(iter(jobs.jobs.values()))
        jobs.keep(job, {'state': 'working', 'prompt_id': str(uuid.uuid4())})
        jobs.step()
        self.assertEqual(jobs.all()[0]['state'], 'failed')


if __name__ == '__main__':
    unittest.main()
