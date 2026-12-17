"""Offline review checks. No model or GitHub calls."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import agent_review as module


class ReviewTest(unittest.TestCase):
    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.tree).decode().strip()

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.tree = self.folder / 'repo'
        self.tree.mkdir()
        self.git('init', '-q')
        self.note = self.tree / 'note.md'
        self.note.write_text('before')
        self.git('add', '.')
        self.git('-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                 'commit', '-qm', 'base')
        self.base = self.git('rev-parse', 'HEAD')

    def run_review(self, decision='approve', stale=False):
        def fake(cmd, cwd, env, prompt, log, check, **kwargs):
            self.assertEqual(cmd[cmd.index('--sandbox') + 1], 'read-only')
            self.assertNotEqual(self.tree, cwd)
            data = (self.folder / 'review.diff').read_bytes()
            self.assertTrue(prompt.endswith(data.decode()))
            result = dict(decision=decision, summary='checked',
                          sha256=hashlib.sha256(data).hexdigest())
            if decision == 'incomplete':
                result.pop('summary')
            if decision == 'wrong':
                result.update(decision='approve', sha256='unrelated')
            if stale:
                self.note.write_text('late change')
            Path(cmd[cmd.index('-o') + 1]).write_text(json.dumps(result))
        with patch.object(module, 'run_monitored', fake):
            return module.review(self.tree, self.base, self.folder, {}, 'task', lambda: None)

    def test_approved_tree_is_exact_and_index_untouched(self):
        self.note.write_text('after')
        (self.tree / 'new').write_text('added')
        oid = self.run_review()
        self.assertEqual(self.git('show', oid + ':new'), 'added')
        self.assertEqual(self.git('show', oid + ':note.md'), 'after')
        self.assertEqual(self.git('write-tree'), self.git('rev-parse', 'HEAD^{tree}'))
        self.assertEqual(json.loads((self.folder / 'review.json').read_text())['tree'], oid)

    def test_stale_or_invalid_review(self):
        self.note.write_text('after')
        for decision in ('block', 'incomplete', 'wrong', 'approve'):
            with self.subTest(decision=decision), self.assertRaises(RuntimeError):
                self.run_review(decision, stale=decision == 'approve')
            self.assertEqual(json.loads((self.folder / 'review.json').read_text())['state'],
                             'blocked')

    def test_reject_before_review(self):
        with self.assertRaises(RuntimeError):
            self.run_review()
        for name, data in [('.github/workflows/x.yml', 'a'), ('.env', 'a'),
                           ('a.pem', 'a'), ('link', None), ('large', 'x' * 100000),
                           ('key.txt', 'api_key = "example123456"'), ('binary', 'a\0b')]:
            path = self.tree / name
            path.parent.mkdir(parents=True, exist_ok=True)
            if data is None:
                path.symlink_to(self.note)
            else:
                path.write_text(data)
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                self.run_review()
            path.unlink()
        self.assertFalse((self.folder / 'review.diff').exists())


if __name__ == '__main__':
    unittest.main()
