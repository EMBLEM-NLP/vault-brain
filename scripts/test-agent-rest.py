"""Exercise the installed gh client on paginated loopback responses only."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import runpy
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
import tempfile
import threading
from unittest.mock import patch

module = runpy.run_path(str(Path(__file__).with_name('agent-queue.py')))
tasks = module['TASKS']
read = module['read_issues']
plan = module['plan']


def issue(n):
    return dict(number=n, title=tasks[n][0], state='open', assignees=[])


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        second = 'page=2&' in self.path
        page = [target] if second else [source, dict(issue(15), pull_request={'url': 'unused'})]
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        if not second:
            self.send_header('Link', f'<{url}?page=2&per_page=100>; rel="next"')
        self.end_headers()
        self.wfile.write(json.dumps(page).encode())

    def log_message(self, *args):
        pass


source, target = issue(14), issue(15)
with tempfile.TemporaryDirectory() as tmp, HTTPServer(('127.0.0.1', 0), Fixture) as server:
    url = f'http://127.0.0.1:{server.server_port}/issues'
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with patch.dict(os.environ, dict(PATH=os.environ['PATH'], HOME=tmp,
                                     GH_NO_UPDATE_NOTIFIER='1', GH_TOKEN='fixture'), clear=True):
        for state, reason, ready in [('open', None, False), ('closed', None, False),
                                     ('closed', 'not_planned', False), ('closed', 'duplicate', False),
                                     ('closed', 'completed', True), ('open', 'reopened', False)]:
            source.update(state=state, state_reason=reason)
            rows = read(url)
            assert [row['number'] for row in rows] == [14, 15]
            assert (plan(rows, Path(tmp))[15] == 'ready') == ready, (state, reason)
        source.update(state='closed', state_reason='completed')
        target['assignees'] = [{'login': 'fixture'}]
        assert plan(read(url), Path(tmp))[15] == 'assigned'
        target['assignees'] = None
        try:
            read(url)
        except ValueError as e:
            assert 'Inconsistent' in str(e)
        else:
            raise AssertionError('invalid assignment metadata accepted')
    server.shutdown()
print('PASS: installed gh, pagination, PR filtering, state reasons, reopen and assignees')
