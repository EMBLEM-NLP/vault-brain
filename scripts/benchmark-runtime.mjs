// Run from the repository root after npm ci: node scripts/benchmark-runtime.mjs
import console from 'node:console';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';

const id = (i) => 'page' + String(i).padStart(5, '0');
const file = (root, i) => join(root, 'Pages', id(i) + '.md');
const ms = (start) => +(performance.now() - start).toFixed(4);

function generate(root, count) {
  mkdirSync(join(root, 'Pages'));
  mkdirSync(join(root, '.brain'));
  writeFileSync(
    join(root, '.brain', 'manifest.yaml'),
    `spec_version: 1
vault: { name: benchmark }
links: { style: wikilink, resolution: path-qualified, id_field: slug }
taxonomy: { folders: { "Pages/": page } }
frontmatter: { all: [type, slug] }
retrieval: { chunk: by-heading }
`,
  );
  for (let i = 0; i < count; i++) {
    const token = 'topic' + Math.floor(i / 2) + 'x ';
    writeFileSync(
      file(root, i),
      `---
slug: ${id(i)}
type: page
---
# ${id(i)}
## Setup
${token.repeat(i % 2 ? 1 : 4)}
See [[Pages/${id((i + 1) % count)}]] for the next step.
`,
    );
  }
}

async function measure(root, count) {
  const { loadVault } = await import('../src/vault.ts');
  const { openDb, indexVault, searchFts } = await import('../src/db.ts');
  const start = performance.now();
  let model = await loadVault(root);
  const coldLoadMs = ms(start);
  const open = performance.now();
  const db = openDb(root);
  const openMs = ms(open);
  try {
    function index(expected) {
      const begin = performance.now();
      const stats = indexVault(model, db);
      const indexMs = ms(begin);
      assert.equal(stats.updated, expected);
      assert.equal(stats.removed, 0);
      assert.equal(stats.total, count);
      assert.equal(db.prepare('SELECT COUNT(*) FROM notes').pluck().get(), count);
      return indexMs;
    }
    const fullMs = index(count);
    for (let i = 0; i < count; i += 100) appendFileSync(file(root, i), 'revision' + i + '\n');
    const reload = performance.now();
    model = await loadVault(root);
    const reloadMs = ms(reload);
    const incrementalMs = index(count / 100);
    assert.equal(searchFts(db, 'revision0', 1)[0]?.id, id(0));
    const latency = [];
    for (let i = 0; i < 100; i++) {
      const pair = (i * 137) % (count / 2);
      const begin = performance.now();
      const rows = searchFts(db, 'topic' + pair + 'x', 5);
      latency.push(ms(begin));
      assert.deepEqual(
        rows.map((r) => r.id),
        [id(2 * pair), id(2 * pair + 1)],
      );
    }
    latency.sort((a, b) => a - b);
    return {
      sqlite: db.prepare('SELECT sqlite_version()').pluck().get(),
      coldLoadMs,
      openMs,
      fullMs,
      reloadMs,
      incrementalMs,
      p50Ms: latency[49],
      p95Ms: latency[94],
      peakKiB: process.resourceUsage().maxRSS,
    };
  } finally {
    db.close();
  }
}

if (process.argv[2] === '--measure') {
  const count = Number(process.argv[3]);
  assert.ok([1000, 10000].includes(count));
  const root = mkdtempSync(join(os.tmpdir(), 'vault-bench-'));
  try {
    generate(root, count);
    console.log(JSON.stringify(await measure(root, count)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
} else {
  const require = createRequire(import.meta.url);
  const environment = {
    node: process.version,
    sqliteBinding: require('better-sqlite3/package.json').version,
    tsx: require('tsx/package.json').version,
    platform: [os.platform(), os.release(), os.arch()].join(' '),
    cpu: os.cpus()[0]?.model,
    parallelism: os.availableParallelism(),
    memoryMiB: Math.round(os.totalmem() / 2 ** 20),
  };
  console.log(JSON.stringify(environment));
  for (const count of [1000, 10000]) {
    for (let run = 1; run <= 3; run++) {
      const result = execFileSync(process.execPath, [
        '--import',
        'tsx',
        process.argv[1],
        '--measure',
        String(count),
      ]);
      console.log(JSON.stringify({ count, run, ...JSON.parse(result.toString()) }));
    }
  }
}
