"""Run python3 scripts/test-import-html.py after npm ci in the checkout."""
import hashlib
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest

build = runpy.run_path(str(Path(__file__).with_name('import-html.py')))['build']


class ImportTest(unittest.TestCase):
    def test_path_encoding_and_invalid_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / 'src'
            src.mkdir()
            (src / 'setup').mkdir()
            (src / 'ambiguous').mkdir()
            (src / 'start.html').write_text(
                '<h1>Start</h1><a href="beam width.html">Raw</a>'
                '<a href="%62eam%20width.html">Encoded</a>'
                '<a href="beam%2Fwidth.html">Not the same path</a>'
                '<a href="setup/#alignment">Setup guide</a>'
                '<a href="ambiguous/">Ambiguous index</a>'
                '<a href="http://[invalid">Malformed</a>', encoding='utf8')
            (src / 'beam width.html').write_text('<h1>Beam</h1>', encoding='utf8')
            (src / 'setup' / 'index.html').write_text('<h1>Setup</h1><h2>Alignment</h2>', encoding='utf8')
            (src / 'ambiguous' / 'index.html').write_text('<h1>One</h1>', encoding='utf8')
            (src / 'ambiguous' / 'index.htm').write_text('<h1>Two</h1>', encoding='utf8')
            dest = root / 'snapshot'
            build(src, dest, 'https://example.org/docs/', '1')
            notes = {p.stem: p.read_text(encoding='utf8')
                     for p in (dest / 'Pages').glob('*.md')}
            target = next(k for k, v in notes.items() if 'title: "Beam"' in v)
            setup = next(k for k, v in notes.items() if 'title: "Setup"' in v)
            start = next(v for v in notes.values() if 'title: "Start"' in v)
            self.assertIn(f'[[Pages/{target}|Raw]]', start)
            self.assertIn(f'[[Pages/{target}|Encoded]]', start)
            self.assertIn(f'[[Pages/{setup}#alignment|Setup guide]]', start)
            self.assertEqual(start.count('[[Pages/'), 3)
            self.assertIn('Not the same path', start)
            self.assertIn('Ambiguous index', start)
            self.assertIn('Malformed', start)

    def test_literal_text_and_list_structure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / 'src'
            src.mkdir()
            (src / 'list.html').write_text(
                '<h1>Fixture</h1><p>## Literal heading</p>'
                '<ul><li>\n<p>First item</p><p>Second paragraph</p>'
                '<ul><li><p>Nested item</p></li></ul>'
                '<p>After nesting</p></li><li><p>Last item</p></li></ul>'
                '<h2>Actual section</h2>', encoding='utf8')
            dest = root / 'snapshot'
            build(src, dest, 'https://example.org/docs/', '1')
            note = next((dest / 'Pages').glob('*.md')).read_text(encoding='utf8')
            self.assertIn(r'\#\# Literal heading', note)
            self.assertNotIn('\n## Literal heading', note)
            self.assertIn('- First item\n\n  Second paragraph\n\n  - Nested item'
                          '\n\n  After nesting\n\n- Last item', note)
            self.assertIn('\n## Actual section', note)

    def test_snapshots(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / 'src'
            (src / 'setup').mkdir(parents=True)
            (src / 'beam width').mkdir()
            overview = src / 'setup/index.html'
            other = src / 'beam width/index.html'
            overview.write_text('<h1>Output</h1><h2>Align</h2><p>Grid</p>'
                                '<a href="../beam%20width/#width">Details</a>'
                                '<script>ignored</script>', encoding='utf8')
            other.write_text('<h1>Output</h1><h2>Width</h2><p>Measure</p>', encoding='utf8')

            def snapshot(name):
                build(src, root / name, 'https://example.org/docs/', '1.2')
                return {p.stem: p.read_text(encoding='utf8')
                        for p in (root / name / 'Pages').glob('*.md')}

            def snapshot_bytes(name):
                dest = root / name
                files = [dest / '.brain/manifest.yaml', *dest.glob('Pages/*.md')]
                return {file.relative_to(dest): file.read_bytes() for file in files}

            first = snapshot('first')
            self.assertEqual(len(first), 2)
            snapshot('second')
            self.assertEqual(snapshot_bytes('first'), snapshot_bytes('second'))
            self.assertTrue(all(b'\r\n' not in data for data in snapshot_bytes('first').values()))
            with self.assertRaises(FileExistsError):
                snapshot('first')
            self.assertTrue(all('title: "Output"' in text for text in first.values()))
            key = next(k for k in first if '## Align' in first[k])
            target = next(k for k in first if k != key)
            self.assertIn(f'[[Pages/{target}#width|Details]]', first[key])
            self.assertIn('https://example.org/docs/setup/index.html', first[key])
            self.assertIn('https://example.org/docs/beam%20width/index.html', first[target])
            self.assertIn('source_version: "1.2"', first[key])
            self.assertIn(hashlib.sha256(overview.read_bytes()).hexdigest(), first[key])
            self.assertNotIn('ignored', first[key])
            other.write_text('<h1>Output</h1><p>Edited</p>', encoding='utf8')
            edited = snapshot('edited')
            self.assertEqual(first.keys(), edited.keys())
            self.assertIn('Edited', edited[target])
            self.assertIn(hashlib.sha256(other.read_bytes()).hexdigest(), edited[target])
            self.assertNotEqual(first[target], edited[target])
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
