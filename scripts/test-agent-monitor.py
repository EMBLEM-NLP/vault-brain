"""Exercise real worker process groups in a disposable local checkout."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

from agent_monitor import run_monitored


class Monitor(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name) / 'repo'
        self.log = self.repo.parent / 'run.log'
        subprocess.run(['git', 'init', '-q', self.repo], check=True)
        subprocess.run(['git', '-c', 'user.email=test@example.org', '-c',
                        'user.name=test', 'commit', '-q', '--allow-empty', '-m', 'init'],
                       cwd=self.repo, check=True)

    def worker(self, script, check=lambda: None, **kw):
        return run_monitored([sys.executable, '-c', script], self.repo,
                             os.environ.copy(), 'task', self.log, check,
                             interval=.05, **kw)

    def test_retry(self):
        script = """from pathlib import Path
assert input() == 'task'
flag = Path('../first')
if not flag.exists():
    flag.touch()
    raise SystemExit(75)
"""
        self.assertEqual(self.worker(script), 2)
        self.assertIn('finished', self.log.read_text())

    def test_nonretryable(self):
        for script in ["raise SystemExit(1)", "open('edit','w').close();raise SystemExit(75)"]:
            with self.assertRaises(subprocess.CalledProcessError):
                self.worker(script)
        self.assertEqual(self.log.read_text().count('attempt 1/2'), 2)
        self.assertNotIn('attempt 2/', self.log.read_text())

    def test_total_budget(self):
        with self.assertRaises(ValueError):
            self.worker('pass', attempts=4)
        with self.assertRaises(TimeoutError):
            self.worker('raise SystemExit(75)', timeout=.5)
        self.assertNotIn('attempt 2/', self.log.read_text())
        with self.assertRaises(TimeoutError):
            self.worker('import time; time.sleep(10)', timeout=.5)

    def test_cancel(self):
        for failure in [RuntimeError('dependency reopened'), OSError('API down'),
                        KeyboardInterrupt()]:
            def eligible():
                if (self.repo / 'ready').exists():
                    raise failure

            with self.assertRaises(type(failure)):
                self.worker("""import subprocess, sys, time
subprocess.Popen([sys.executable, '-c',
                  "import time; time.sleep(.35); open('leak','w').close()"])
open('ready','w').close()
time.sleep(10)
""", eligible, timeout=4)
            (self.repo / 'ready').unlink()
        time.sleep(.5)
        self.assertFalse((self.repo / 'leak').exists())
        self.assertNotIn('attempt 2/', self.log.read_text())


if __name__ == '__main__':
    unittest.main()
