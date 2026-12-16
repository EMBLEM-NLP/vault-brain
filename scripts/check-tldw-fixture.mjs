import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { log } from 'node:console';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import matter from 'gray-matter';
import MarkdownIt from 'markdown-it';
import YAML, { isMap } from 'yaml';

export const fixtureRoot = fileURLToPath(new URL('../examples/tldw-okf/', import.meta.url));

export async function validateFixture() {
  const root = path.join(fixtureRoot, 'bundle');
  const manifest = JSON.parse(await readFile(path.join(fixtureRoot, 'fixture.json'), 'utf8'));
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  assert.ok(files.every((entry) => entry.isFile() || entry.isDirectory()), 'Fixture contains a special file');
  const regularFiles = files.filter((entry) => entry.isFile()).map((entry) =>
    path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
  );
  assert.deepEqual(regularFiles.sort(), Object.keys(manifest.files).sort());

  const markdown = new MarkdownIt('commonmark');
  const origin = 'https://tldw-fixture.invalid';
  const available = new Set(regularFiles);
  const read = (file) => readFile(path.join(root, file), 'utf8');
  function referencedFile(file, target) {
    const url = new URL(target, origin + '/' + file.split('/').map(encodeURIComponent).join('/'));
    assert.equal(url.origin, origin, 'Fixture must be usable offline');
    const resolved = decodeURIComponent(url.pathname.slice(1));
    assert.ok(available.has(resolved), file + ' references missing ' + resolved);
    return resolved;
  }

  let concepts = 0;
  for (const file of regularFiles) {
    const bytes = await readFile(path.join(root, file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[file], file);
    if (!file.endsWith('.md')) continue;
    const { matter: frontmatter, data, content } = matter(bytes);
    if (frontmatter) {
      const document = YAML.parseDocument(frontmatter, { version: '1.2' });
      assert.deepEqual(document.errors, [], file);
      assert.ok(isMap(document.contents), file);
    }
    if (file === 'index.md') {
      assert.equal(data.okf_version, manifest.specVersion);
      assert.ok(data.title);
    } else if (file === 'log.md') {
      assert.equal(frontmatter, '');
      assert.match(content, /^## \d{4}-\d{2}-\d{2}$/m);
    } else {
      assert.equal(typeof data.type, 'string', file);
      assert.ok(data.type.trim(), file);
      concepts++;
    }
    for (const token of markdown.parse(content, {}).flatMap((item) => item.children ?? [])) {
      const target = token.attrGet(token.type === 'image' ? 'src' : 'href');
      if (target) referencedFile(file, target);
    }
    for (const source of data.sources ?? []) {
      assert.ok(source.id, file);
      referencedFile(file, source.resource);
      assert.ok(content.includes('[^' + source.id + ']'), file);
    }
    if (data.resource) referencedFile(file, data.resource);
  }
  assert.equal(concepts, manifest.expected.conceptCount);
  const plan = JSON.parse(await read('sources/reviewed-plan.json'));
  assert.equal(plan.synthetic, true);
  assert.equal(plan.reviewStatus, 'fixture-approved');
  const guide = matter(await read(manifest.expected.guidePath + '.md')).data;
  assert.deepEqual(guide['x-tldw-cue-ids'], plan.cues.map((cue) => cue.id));
  const source = referencedFile('sources/reviewed-plan.json', plan.transcript);
  const toMs = (v) => v.split(/[:.]/).map(Number).reduce((sum, number, i) =>
    sum + number * [3600000, 60000, 1000, 1][i], 0);
  const cues = [...(await read(source)).matchAll(/^([a-z]+)\r?\n([\d:.]+) --> ([\d:.]+)$/gm)];
  assert.deepEqual(cues.map(([, id, start, end]) => [id, toMs(start), toMs(end)]),
    plan.cues.map(({ id, startMs, endMs }) => [id, startMs, endMs]));
  for (const { startMs, endMs, frameEvidence } of plan.cues) {
    if (!frameEvidence) continue;
    assert.ok(frameEvidence.timestampMs >= startMs && frameEvidence.timestampMs < endMs);
    const frame = referencedFile('sources/reviewed-plan.json', frameEvidence.file);
    assert.ok((await read(frame)).includes(frameEvidence.label));
  }
  return { root, manifest, receipt: {
    status: 'pass', profile: 'tldw-okf-producer-fixture', fixtureVersion: manifest.fixtureVersion,
    specVersion: manifest.specVersion, specRevision: manifest.specRevision,
    concepts, files: manifest.files,
  } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { receipt } = await validateFixture();
    log(JSON.stringify(receipt, null, 2));
  } catch (error) {
    log(JSON.stringify({ status: 'fail', profile: 'tldw-okf-producer-fixture', detail: String(error) }));
    process.exitCode = 1;
  }
}
