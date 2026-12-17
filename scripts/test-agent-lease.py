"""Two independent checkouts and a temporary bare remote. No network required."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import tempfile
from threading import Barrier
from unittest import TestCase, main
from unittest.mock import patch

from agent_lease import Lease


class TestLease(TestCase):
    def test_race_and_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def git(*args):
                subprocess.run(['git', *args], cwd=root, check=True, capture_output=True)

            git('init', '--bare', 'remote')
            workers = []
            for host in ['one', 'two']:
                git('clone', 'remote', host)
                with patch.object(Path, 'cwd', return_value=root / host):
                    workers.append(Lease(14))

            barrier = Barrier(2)
            def race(worker):
                barrier.wait(timeout=10)
                try:
                    worker.acquire()
                except RuntimeError:
                    return False
                return True

            with patch('agent_lease.time.time', return_value=1000) as clock:
                with ThreadPoolExecutor(2) as pool:
                    outcomes = list(pool.map(race, workers))
                self.assertEqual(sum(outcomes), 1)
                winner = workers[outcomes.index(True)]
                other = workers[outcomes.index(False)]
                clock.return_value = 1500
                winner.renew()
                clock.return_value = 1601
                with self.assertRaises(RuntimeError):
                    other.acquire()
                clock.return_value = 2101
                with self.assertRaises(RuntimeError):
                    winner.renew()
                other.acquire()
                with self.assertRaises(RuntimeError):
                    winner.release()
                other.renew()
                other.release()
                other.acquire()
                other.release()
            git('--git-dir=remote', 'fsck')


if __name__ == '__main__':
    main()
