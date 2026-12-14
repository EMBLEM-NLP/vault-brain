"""Monitor one worker. The coordinator supplies a bounded eligibility/lease check."""
import math
import os
import signal
import subprocess
import tempfile
import threading
import time


def _stop(proc):
    if os.name == 'nt':
        if proc.poll() is None:
            try:
                subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'],
                               capture_output=True, timeout=5, check=True)
            except (OSError, subprocess.SubprocessError):
                proc.kill()
    else:
        # Kill the entire session's initial group, even if its leader exited.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    proc.wait(timeout=5)


def run_monitored(cmd, cwd, env, prompt, log_path, check, *, timeout=1800,
                  attempts=2, interval=60):
    """Return attempt count. Exit 75 alone permits retry on an unchanged clean tree.

    check() must raise on lost ownership or eligibility. Bound its own I/O. A
    watchdog stops the worker at the shared deadline even during a slow check.
    """
    if (type(attempts) is not int or not 1 <= attempts <= 3 or
            not math.isfinite(timeout) or not 0 < timeout <= 7200 or
            not math.isfinite(interval) or not 0 < interval <= 120):
        raise ValueError('Invalid worker budget')
    deadline = time.monotonic() + timeout

    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError('Worker budget exhausted')
        return seconds

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=cwd, env=env,
                                       timeout=remaining()).strip()

    def clean():
        return not git('status', '--porcelain', '--untracked-files=all', '--ignored')

    options = (dict(creationflags=subprocess.CREATE_NEW_PROCESS_GROUP)
               if os.name == 'nt' else dict(start_new_session=True))
    with open(log_path, 'ab', buffering=0) as log, tempfile.TemporaryFile() as inp:
        def event(label):
            log.write(f'\n[monitor {time.time():.3f}] {label}\n'.encode())
            os.fsync(log.fileno())

        inp.write(prompt.encode())
        try:
            base = git('rev-parse', 'HEAD') if attempts > 1 and clean() else None
            for attempt in range(1, attempts + 1):
                check()
                remaining()
                event(f'attempt {attempt}/{attempts}')
                inp.seek(0)
                proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=inp, stdout=log,
                                        stderr=subprocess.STDOUT, **options)
                timer = threading.Timer(max(0, deadline - time.monotonic()), _stop, [proc])
                try:
                    timer.start()
                    while True:
                        try:
                            code = proc.wait(timeout=min(interval, remaining()))
                            break
                        except subprocess.TimeoutExpired:
                            remaining()
                            check()
                finally:
                    timer.cancel()
                    _stop(proc)
                event(f'exit {code}')
                remaining()
                check()
                remaining()
                if code == 0:
                    event('finished')
                    return attempt
                if (code != 75 or attempt == attempts or not base or
                        git('rev-parse', 'HEAD') != base or not clean()):
                    raise subprocess.CalledProcessError(code, cmd)
                delay = 2 ** (attempt - 1)
                event(f'temporary failure, retry in {delay}s')
                time.sleep(min(delay, remaining()))
                remaining()
        except BaseException as exc:
            event('stopped ' + type(exc).__name__)
            raise
