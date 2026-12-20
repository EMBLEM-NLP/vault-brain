"""Run python3 scripts/test-import-html.py after npm ci in the checkout."""
import hashlib
import json
import os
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
            self.assertIn(f'[[Pages/{setup}|Setup guide]]', start)
            receipt = json.loads((dest / '.brain/import-fragments.json').read_text())
            self.assertTrue(any(row['status'] == 'missing_fragment' and row['original_url'].endswith('/setup/#alignment')
                                for row in receipt['references']))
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

    def test_optional_table_row_ends_and_collapsible_block_content(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / 'src'
            source.mkdir()
            (source / 'manual.html').write_text(
                '<main><h1>Manual</h1>'
                '<table><tr><th>Option<th>Meaning<tr><td><code>--safe</code><td>No writes'
                '<tr><td><code>--check</code><td>Read only</table>'
                '<details><summary>Install</summary><h2>Setup</h2>'
                '<pre><code>example setup\n  --safe\n</code></pre>'
                '<ol><li>First</li><li>Second</li></ol></details></main>', encoding='utf8')
            snapshot = root / 'snapshot'
            build(source, snapshot, 'https://example.org/manual/', '1')
            note = next((snapshot / 'Pages').glob('*.md')).read_text(encoding='utf8')
            self.assertIn('| Option | Meaning |\n| --- | --- |\n'
                          '| `--safe` | No writes |\n| `--check` | Read only |', note)
            self.assertIn('Install\n\n## Setup\n\n~~~\nexample setup\n  --safe\n~~~', note)
            self.assertIn('1. First\n\n2. Second', note)

    def test_documentation_fixture_preserves_structure_and_provenance(self):
        source = Path(__file__).resolve().parent.parent / 'test/fixtures/html-manual'
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dest = root / 'snapshot'
            build(source, dest, 'https://example.org/manual/', '2.1')
            build(source, root / 'replay', 'https://example.org/manual/', '2.1')
            files = {p.relative_to(dest): p.read_bytes() for p in dest.rglob('*') if p.is_file()}
            self.assertEqual(files, {p.relative_to(root / 'replay'): p.read_bytes()
                                     for p in (root / 'replay').rglob('*') if p.is_file()})
            if os.name == 'posix':
                for private_dir in (dest, dest / '.brain/source-html'):
                    self.assertEqual(private_dir.stat().st_mode & 0o077, 0)
            subprocess.run(['git', 'init', '-q', str(dest)], check=True)
            staged = subprocess.check_output(
                ['git', '-C', str(dest), '-c', 'core.excludesFile=/dev/null',
                 'add', '--dry-run', '--', '.'], text=True)
            self.assertIn('Pages/', staged)
            self.assertNotIn('.brain/source-html/', staged)
            self.assertNotIn('.brain/import-provenance.json', staged)
            receipt = json.loads(files[Path('.brain/import-provenance.json')])
            self.assertEqual(receipt['converter'], 'vault-brain-html/2')
            self.assertEqual(receipt['source_version'], '2.1')
            self.assertEqual(len(receipt['documents']), 2)
            pages = {}
            for document in receipt['documents']:
                filename = document['source_url'].rsplit('/', 1)[1]
                raw = files[Path(document['raw_path'])]
                note = files[Path(document['note_path'])]
                self.assertEqual(raw, (source / filename).read_bytes())
                self.assertEqual(document['raw_sha256'], hashlib.sha256(raw).hexdigest())
                self.assertEqual(document['note_sha256'], hashlib.sha256(note).hexdigest())
                self.assertIn(document['raw_sha256'].encode(), note)
                pages[filename] = (document, note.decode())
            document, guide = pages['guide.html']
            fields_document, fields = pages['fields.html']
            self.assertEqual(document['selection'], 'article')
            self.assertEqual(document['warnings'], [])
            self.assertEqual(fields_document['selection'], 'main')
            self.assertEqual(fields_document['warnings'], ['merged-table'])
            self.assertIn('## Colour options', guide)
            self.assertIn('## Install in order', guide)
            self.assertIn('| Option | Value |\n| --- | --- |\n| @--amber@ | Purple |\n| @--indigo@ | Teal |'.replace('@', chr(96)), guide)
            self.assertIn('4. Prepare fixture\\.\n\n   8. Check power\\.\n\n'
                          '   9. Check address\\.\n\n5. Confirm fixture\\.', guide)
            self.assertIn('> **Warning:** Disconnect power', guide)
            self.assertIn('~~~bash\nlantern apply \\\n  --target "desk light" \\\n'
                          '  --amber purple\n~~~', guide)
            self.assertIn('[External reference](https://example.net/fixture?guide=1&chapter=2#values)', guide)
            for unwanted in ('noise', 'javascript:', 'data:text', 'user@example.net', 'example.net:no'):
                self.assertNotIn(unwanted, guide)
            self.assertIn('[[Pages/' + Path(fields_document['note_path']).stem + '#single-select|Field reference]]', guide)
            self.assertIn('Table requires review; see the original table at <https://example.org/manual/fields.html>', fields)
            self.assertNotIn('| Internal | Alpha |', fields)

    def test_ambiguous_and_empty_extraction_never_publish_a_partial_snapshot(self):
        cases = (
            ('<main><h1>One</h1></main><main><h1>Two</h1></main>', 'ambiguous extraction'),
            ('<main><article>A</article><article>B</article></main>', 'ambiguous extraction'),
            ('<main><article><nav>Menu</nav></article></main>', 'empty extraction'),
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / 'src'
            src.mkdir()
            (src / 'a.html').write_text('<main><h1>Valid first page</h1></main>', encoding='utf8')
            for html, expected in cases:
                with self.subTest(expected=expected):
                    (src / 'z.html').write_text(html, encoding='utf8')
                    with self.assertRaisesRegex(ValueError, f'z.html: {expected}'):
                        build(src, root / 'snapshot', 'https://example.org/docs/', '1')
                    self.assertFalse((root / 'snapshot').exists())

    def test_fragment_provenance_round_trip_and_stale_rejection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / 'source'
            source.mkdir()
            (source / 'Guide.html').write_text(
                '<h2>Guide</h2><p><a href="Field%20types.html#choice">Cross page</a>'
                ' <a href="Field%20types.html#missing">Missing</a>'
                ' <a href="Field%20types.html#duplicate">Duplicate</a>'
                ' <a href="Field%20types.html#caf%C3%A9%2Btools">Encoded</a>.</p>',
                encoding='utf8')
            (source / 'Field types.html').write_text(
                '<h2 id="choice">Pick one</h2><p>primaryquartz <a href="#second">Same page</a></p>'
                '<h2 id="second">Pick one</h2><p>secondaryquartz</p>'
                '<h2 id="café+tools">Special</h2><p>unicodequartz</p>'
                '<div id="duplicate">DIV</div><h2 id="duplicate">Duplicate</h2>',
                encoding='utf8')
            snapshot = root / 'snapshot'
            build(source, snapshot, 'https://example.org/docs/', '1')
            self.assertIn('/.brain/import-fragments.json', (snapshot / '.gitignore').read_text())
            receipt = json.loads((snapshot / '.brain/import-fragments.json').read_text())
            self.assertEqual(sorted(row['status'] for row in receipt['references']),
                             ['ambiguous_fragment', 'missing_fragment', 'resolved', 'resolved', 'resolved'])
            subprocess.run([
                'node', '--import', 'tsx', '--input-type=module', '-e',
                """import assert from 'node:assert/strict'
                import path from 'node:path'
                import fs from 'node:fs/promises'
                import {Client} from '@modelcontextprotocol/sdk/client/index.js'
                import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
                import {loadVault} from './src/vault.ts'
                import {buildServer} from './src/mcp/server.ts'
                import {createSchema, indexVault} from './src/db.ts'
                import Database from 'better-sqlite3'
                const root = process.argv[1]
                const pageUrl = 'https://example.org/docs/Field%20types.html'
                const model = await loadVault(root)
                const field = model.notes.find(n => n.frontmatter.source_url === pageUrl)
                const guide = model.notes.find(n => n.frontmatter.source_url.endsWith('/Guide.html'))
                assert.deepEqual(guide.outlinks, [field.path])
                assert.ok(guide.body.includes('#pick-one|Cross page'))
                assert.ok(field.body.includes('#pick-one-2|Same page'))
                const db = new Database(':memory:')
                createSchema(db)
                indexVault(model, db)
                for (const index of [undefined, db]) {
                  const server = buildServer(model, index)
                  const [clientPipe, serverPipe] = InMemoryTransport.createLinkedPair()
                  const client = new Client({name:'fragment-fixture',version:'1'})
                  await server.connect(serverPipe)
                  await client.connect(clientPipe)
                  const call = (name,args) => client.callTool({name,arguments:args})
                  for (const [query, fragment] of [['primaryquartz','choice'],['secondaryquartz','second'],['unicodequartz','caf%C3%A9%2Btools']]) {
                    const result = await call('search_sections',{query})
                    const [hit] = JSON.parse(result.content[0].text)
                    const note = await call('get_note',{id:hit.id})
                    assert.equal(hit.sourceUrl,pageUrl+'#'+fragment)
                    assert.equal(JSON.parse(note.content[0].text).sourceUrl,hit.sourceUrl)
                  }
                  const error = await call('get_note',{id:field.id+'#absent'})
                  assert.equal(JSON.parse(error.content[0].text).code,'ANCHOR_NOT_FOUND')
                  await client.close()
                  await server.close()
                }
                db.close()
                const receipt = path.join(root,'.brain/import-fragments.json')
                const original = await fs.readFile(receipt,'utf8')
                await fs.writeFile(receipt,original.replace('"fragment": "choice"','"fragment": "invented"'))
                assert.equal((await loadVault(root)).sectionSources.size,0)
                await fs.writeFile(receipt,original)
                await fs.appendFile(path.join(root,field.file),'\\nEdited note.\\n')
                assert.equal((await loadVault(root)).sectionSources.size,0)
                """, str(snapshot)
            ], check=True)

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
            other.write_text('<h1>Output</h1><h2 id="width">Width</h2><p>Measure</p>', encoding='utf8')

            def snapshot(name):
                build(src, root / name, 'https://example.org/docs/', '1.2')
                return {p.stem: p.read_text(encoding='utf8')
                        for p in (root / name / 'Pages').glob('*.md')}

            def snapshot_bytes(name):
                dest = root / name
                files = [file for file in dest.rglob('*') if file.is_file()]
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
