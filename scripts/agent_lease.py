"""Cross-clone leases for trusted coordinators with synchronized UTC clocks.

Reserve refs/heads/vault-lease/<issue> exclusively for markers. Ordinary branches
work with GitHub's Git transport and require create, force-update and delete
permission in this namespace. Use one remote with identical fetch/push URLs.
Renew well before expiry and immediately before publication. This is cooperative
coordination, not a transaction with GitHub's PR or board APIs.
"""
import os
from pathlib import Path
import re
import secrets
import subprocess
import time


class Lease:
    def __init__(self, n, ttl=600, remote='origin'):
        if type(n) is not int or n < 1 or type(ttl) is not int or ttl < 1:
            raise ValueError('expected positive issue number and TTL in seconds')
        self.cwd = Path.cwd()
        self.remote = remote
        self.ref = f'refs/heads/vault-lease/{n}'
        self.ttl = ttl
        self.oid = None
        self.expires = 0

    def _git(self, *args):
        try:
            return subprocess.run(
                ['git', '-c', 'user.name=Vault Coordinator',
                 '-c', 'user.email=vault-coordinator@localhost', *args],
                cwd=self.cwd, input='', text=True, capture_output=True,
                env=dict(os.environ, GIT_TERMINAL_PROMPT='0'),
                check=True, timeout=30,
            ).stdout.strip()
        except (subprocess.SubprocessError, OSError) as exc:
            raise RuntimeError(f'{self.ref}: {args[0]} failed or ownership changed') from exc

    def _push(self, previous, new):
        self._git('push', '--no-follow-tags', f'--force-with-lease={self.ref}:{previous}',
                  '--', self.remote, f'{new}:{self.ref}')

    def _claim(self, previous):
        expires = int(time.time()) + self.ttl
        message = f'[skip ci] {self.ref} {expires} {secrets.token_hex(16)}'
        oid = self._git('commit-tree', self._git('mktree'), '-m', message)
        if self.oid and time.time() >= self.expires:
            raise RuntimeError('lease expired')
        self._push(previous, oid)
        self.oid, self.expires = oid, expires
        if time.time() >= expires:
            raise RuntimeError('lease expired during push')

    def acquire(self):
        if self.oid:
            raise RuntimeError('already holding lease')
        fetch = self._git('remote', 'get-url', '--all', self.remote)
        push = self._git('remote', 'get-url', '--push', '--all', self.remote)
        if not fetch or fetch != push or '\n' in push:
            raise RuntimeError('inconsistent lease remote')
        listing = self._git('ls-remote', '--refs', '--', self.remote, self.ref)
        previous = ''
        if listing:
            previous, ref = listing.split('\t')
            if ref != self.ref:
                raise RuntimeError('unexpected lease ref')
            self._git('fetch', '--no-tags', '--no-write-fetch-head', '--', self.remote, previous)
            marker = self._git('show', '-s', '--format=%T %B', previous)
            pattern = rf'{self._git("mktree")} \[skip ci\] {self.ref} ([0-9]+) [a-f0-9]{{32}}'
            match = re.fullmatch(pattern, marker)
            if not match or time.time() < int(match[1]):
                raise RuntimeError('lease occupied or invalid marker')
        self._claim(previous)

    def renew(self):
        if not self.oid or time.time() >= self.expires:
            raise RuntimeError('lease missing or expired')
        self._claim(self.oid)

    def release(self):
        if not self.oid:
            raise RuntimeError('no lease to release')
        self._push(self.oid, '')
        self.oid = None
