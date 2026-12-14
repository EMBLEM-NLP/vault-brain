"""Run python3 scripts/test-import-html.py after npm ci in the checkout."""
import hashlib
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest

build = runpy.run_path(str(Path(__file__).with_name('import-html.py')))['build']


class ImportTest(unittest.TestCase):
    def test_snapshots(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / 'src'
            (src / 'setup').mkdir(parents=True)
            overview = src / 'setup/index.html'
            other = src / 'beam width.html'
            overview.write_text('<h1>Output</h1><h2>Align</h2><p>Grid</p>'
                                '<a href="../beam%20width.html#width">Details</a>'
                                '<script>ignored</script>', encoding='utf8')
            other.write_text('<h1>Output</h1><h2>Width</h2><p>Measure</p>', encoding='utf8')

            def snapshot(name):
                build(src, root / name, 'https://example.org/docs/', '1.2')
                return {p.stem: p.read_text(encoding='utf8')
                        for p in (root / name / 'Pages').glob('*.md')}

            first = snapshot('first')
            self.assertEqual(len(first), 2)
            self.assertEqual(first, snapshot('second'))
            with self.assertRaises(FileExistsError):
                snapshot('first')
            self.assertTrue(all('title: "Output"' in text for text in first.values()))
            key = next(k for k in first if '## Align' in first[k])
            target = next(k for k in first if k != key)
            self.assertIn(f'[[Pages/{target}#width|Details]]', first[key])
            self.assertIn('https://example.org/docs/setup/index.html', first[key])
            self.assertIn('source_version: "1.2"', first[key])
            self.assertIn(hashlib.sha256(overview.read_bytes()).hexdigest(), first[key])
            self.assertNotIn('ignored', first[key])
            other.write_text('<h1>Output</h1><p>Edited</p>', encoding='utf8')
            edited = snapshot('edited')
            self.assertEqual(first.keys(), edited.keys())
            self.assertIn('Edited', edited[target])
            other.unlink()
            removed = snapshot('removed')
            self.assertEqual(list(removed), [key])
            self.assertNotIn('[[Pages/', removed[key])
            for name, stats in [('first', ('2 notes', '1 links')), ('removed', ('1 notes', '0 links'))]:
                subprocess.run([
                    'node', '--import', 'tsx', '--input-type=module', '-e',
                    """import {loadVault} from './src/vault.ts'
                    import assert from 'node:assert/strict'
                    const model = await loadVault(process.argv[1])
                    const note = model.byId.get(process.argv[2])
                    assert.equal(note.title, 'Output')
                    assert.deepEqual(note.outlinks, process.argv[3] ? ['Pages/' + process.argv[3]] : [])
                    """, str(root / name), key, target if name == 'first' else ''
                ], check=True)
                report = subprocess.check_output(
                    ['node', '--import', 'tsx', 'src/cli.ts', 'index', str(root / name)],
                    text=True)
                for expected in stats:
                    self.assertIn(expected, report)


if __name__ == '__main__':
    unittest.main()
