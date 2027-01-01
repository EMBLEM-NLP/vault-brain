import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';

const engineRevision = '85bec4479a35a8e6d32ccb28e8f1d1505f09bdfb';
const fixturePath = 'examples/tldw-okf';
const guide = 'guides/TL;DW.md';
const checklist = 'reference/Output Checklist.md';
const cases = [
  ['amber checksum', guide, 'Verify the amber checksum', 'verify-the-amber-checksum', 1],
  ['caption review result', guide, 'Review result', 'review-result', 1],
  ['asset review result', guide, 'Review result', 'review-result-2', 2],
  ['inspect the handoff', checklist, 'Inspect the handoff', 'inspect-the-handoff', 1],
];
const absentQuery = 'qzxphantomexport92741';
const protectedInputs = [
  'src', 'package.json', 'package-lock.json', 'tsconfig.json', fixturePath,
  'scripts/execution-audit.mjs', 'scripts/verify-execution-audit.mjs',
  'scripts/lib/execution-evidence.mjs', 'scripts/check-okf.mjs',
];

const [arg, ...extra] = process.argv.slice(2);
assert.ok(arg && extra.length === 0,
  'Usage: node scripts/benchmark-retrieval-payload.mjs NEW_OUTPUT_DIR (run from the repository root)');
const repo = realpathSync(process.cwd());
const requested = path.resolve(arg);
const output = path.join(realpathSync(path.dirname(requested)), path.basename(requested));
const relative = path.relative(repo, output);
assert.ok(relative.startsWith('..' + path.sep), 'Use a new output directory outside the repository');
execFileSync('git', ['diff', '--exit-code', engineRevision, '--', ...protectedInputs], { cwd: repo });
const require = createRequire(path.join(repo, 'package.json'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJSON = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJSON = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const fixtureManifest = path.join(repo, fixturePath, 'fixture.json');
const fixture = readJSON(fixtureManifest);
const bundle = path.join(repo, fixturePath, 'bundle');
const documentId = (file) => file.slice(0, -3).split('/').map(encodeURIComponent).join('/');
const fixtureHeadingCount = (file) => cases.filter(([, source]) => file === source).length;

mkdirSync(output, { mode: 0o700 });
const vault = path.join(output, 'vault');
for (const [file, digest] of Object.entries(fixture.files)) {
  const source = realpathSync(path.join(bundle, file));
  assert.ok(path.relative(bundle, source) === file.split('/').join(path.sep), file);
  const content = readFileSync(source);
  assert.equal(sha256(content), digest, file);
  const copy = path.join(vault, file);
  mkdirSync(path.dirname(copy), { recursive: true });
  writeFileSync(copy, content, { flag: 'wx' });
}

const queries = path.join(output, 'golden-queries.json');
writeJSON(queries, cases.map(([query, file]) => ({ query, k: 3, expected_ids: [documentId(file)] })));
const evidence = path.join(output, 'execution-audit');
execFileSync('npm', ['run', 'audit:execution', '--', '--vault', vault, '--queries', queries, '--out', evidence],
  { cwd: repo, stdio: 'inherit', timeout: 180_000 });
execFileSync('npm', ['run', 'audit:verify', '--', evidence, '--require-success', 'index,query,mcp,eval,okf'],
  { cwd: repo, stdio: 'inherit', timeout: 60_000 });
const audit = readJSON(path.join(evidence, 'run-manifest.json'));
const indexed = readJSON(path.join(evidence, 'indexed-documents.json'));
assert.equal(indexed.document_count, fixture.expected.conceptCount);

function sourceSection(file, heading, occurrence) {
  // This fixture uses plain level-two Markdown headings without fenced headings.
  const markdown = readFileSync(path.join(vault, file), 'utf8');
  const sections = [...markdown.matchAll(/^## (.+)\n/gm)];
  assert.equal(sections.length, fixtureHeadingCount(file), file);
  let at = -1;
  let matches = 0;
  for (const [i, section] of sections.entries()) {
    if (section[1] === heading && ++matches === occurrence) {
      at = i;
      break;
    }
  }
  assert.ok(at >= 0, heading);
  const first = sections[at].index + sections[at][0].length;
  return markdown.slice(first, sections[at + 1]?.index).trim();
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(repo, 'dist/src/cli.js'), 'serve', vault, '--read-only'],
  cwd: output,
  stderr: 'inherit',
});
const client = new Client({ name: 'vault-brain-retrieval-payload-benchmark', version: '1.0.0' });
async function call(tool, args) {
  const reply = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 15_000 });
  assert.ok(!reply.isError && reply.content?.length === 1 && reply.content[0].type === 'text', tool);
  const text = reply.content[0].text;
  return { tool, arguments: args, text, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha256(text) };
}
function record(callResult) {
  assert.ok(!callResult.text.includes(output) && !callResult.text.includes(repo),
    'A measured response contained an absolute workspace path');
  return callResult;
}
const results = [];
const negative = [];
try {
  await client.connect(transport);
  const served = JSON.parse((await call('list_vaults', {})).text);
  assert.deepEqual(served.map(({ root, notes }) => ({ root, notes })), [{ root: vault, notes: indexed.document_count }]);
  for (const [query, file, heading, anchor, occurrence] of cases) {
    const noteId = documentId(file);
    const citationId = noteId + '#' + anchor;
    const expectedBody = sourceSection(file, heading, occurrence);
    const queryArgs = { query, k: 1 };

    const noteSearch = record(await call('search_with_context', queryArgs));
    const noteHits = JSON.parse(noteSearch.text);
    assert.equal(noteHits.length, 1, query);
    assert.equal(noteHits[0].id, noteId, query);
    const noteFetch = record(await call('get_note', { id: noteHits[0].id }));
    const note = JSON.parse(noteFetch.text);
    assert.equal(note.file, file, query);
    assert.ok(expectedBody && note.body.includes(expectedBody), query);

    const sectionSearch = record(await call('search_sections', queryArgs));
    const sectionHits = JSON.parse(sectionSearch.text);
    assert.equal(sectionHits.length, 1, query);
    assert.equal(sectionHits[0].id, citationId, query);
    const sectionFetch = record(await call('get_note', { id: sectionHits[0].id }));
    const section = JSON.parse(sectionFetch.text);
    assert.deepEqual([section.id, section.noteId, section.path, section.heading, section.body],
      [citationId, noteId, file.slice(0, -3), heading, expectedBody], query);

    results.push({ query, file, expectedNote: noteId, expectedCitation: citationId, expectedHeading: heading,
      note: [noteSearch, noteFetch], section: [sectionSearch, sectionFetch] });
  }
  for (const tool of ['search_with_context', 'search_sections']) {
    const empty = record(await call(tool, { query: absentQuery, k: 1 }));
    assert.deepEqual(JSON.parse(empty.text), [], tool);
    negative.push(empty);
  }
} finally {
  await client.close();
}

for (const [file, digest] of Object.entries(fixture.files)) {
  assert.equal(sha256(readFileSync(path.join(vault, file))), digest, file);
}
const sum = (key) => results.flatMap((row) => row[key]).reduce((total, reply) => total + reply.bytes, 0);
const lock = readJSON(path.join(repo, 'package-lock.json'));
const receipt = {
  schemaVersion: 1,
  engineRevision,
  benchmarkScriptSha256: sha256(readFileSync(new URL(import.meta.url))),
  observedOn: new Date().toISOString().slice(0, 10),
  runtime: { node: process.version, sdk: lock.packages['node_modules/@modelcontextprotocol/sdk'].version },
  corpus: { fixturePath, manifestSha256: sha256(readFileSync(fixtureManifest)),
    okfRevision: fixture.specRevision, files: fixture.files, indexedNotes: indexed.document_count,
    indexedLinks: indexed.link_count, headingSections: cases.length },
  audit: { runId: audit.run_id, engineCommit: audit.engine_revision.commit,
    workingTreeClean: audit.engine_revision.working_tree_clean,
    bundleManifestSha256: sha256(readFileSync(path.join(evidence, 'SHA256SUMS'))),
    checkedOperations: audit.operations.filter(({ kind }) => kind !== 'provenance') },
  measurement: 'UTF-8 bytes in the MCP tool result text block. Excludes protocol framing and the no-match control.',
  results,
  negative,
  totals: { queries: results.length, callsPerPath: results.length * 2, noteBytes: sum('note'), sectionBytes: sum('section') },
};
writeJSON(path.join(output, 'retrieval-payload.json'), receipt);
console.log(JSON.stringify(receipt.totals));
