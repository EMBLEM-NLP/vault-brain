import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { createSchema, indexVault } from '../src/db.js';
import { loadVault } from '../src/vault.js';
import { evalVault, type GoldenQuery } from '../src/eval.js';

const ROOT = path.join(fileURLToPath(import.meta.url), '../..');
const SAMPLE_VAULT = path.join(ROOT, 'examples/sample-vault');
const GOLDEN = JSON.parse(
  readFileSync(path.join(ROOT, 'examples/golden-queries.json'), 'utf8'),
) as GoldenQuery[];

// The real ~844-note vault is a git submodule; absent on a shallow clone.
const VENDOR_VAULT = path.join(ROOT, 'vendor/grandma2-manual-vault');
const VENDOR_PRESENT = existsSync(path.join(VENDOR_VAULT, '.brain/manifest.yaml'));
const VENDOR_GOLDEN = JSON.parse(
  readFileSync(path.join(ROOT, 'examples/golden-queries.vendor.json'), 'utf8'),
) as GoldenQuery[];

test('eval: in-memory keyword search recalls every golden answer', async () => {
  const model = await loadVault(SAMPLE_VAULT);
  const report = evalVault(model, undefined, GOLDEN);
  assert.equal(report.results.length, GOLDEN.length);
  for (const r of report.results) {
    assert.equal(r.retriever, 'search');
    assert.equal(r.recall_at_k, 1, `recall<1 for "${r.query}" (got ${r.hit_ids.join(', ')})`);
    assert.ok(r.mrr > 0);
  }
  assert.equal(report.mean_recall, 1);
  // Graph enrichment: queries with expected_parent resolve it on the top hit.
  assert.equal(report.enrichment_rate, 1);
});

test('eval: DB-backed FTS recalls every golden answer', async () => {
  const model = await loadVault(SAMPLE_VAULT);
  const db = new Database(':memory:');
  createSchema(db);
  indexVault(model, db);
  const report = evalVault(model, db, GOLDEN);
  db.close();
  for (const r of report.results) {
    assert.equal(r.retriever, 'searchFts');
    assert.equal(r.recall_at_k, 1, `recall<1 for "${r.query}" (got ${r.hit_ids.join(', ')})`);
  }
  assert.equal(report.mean_recall, 1);
  assert.ok(report.mean_mrr > 0);
});

test('eval: section-level retriever runs over the golden set', async () => {
  const model = await loadVault(SAMPLE_VAULT);
  const report = evalVault(model, undefined, GOLDEN, { sections: true });
  assert.equal(report.results.length, GOLDEN.length);
  for (const r of report.results) assert.equal(r.retriever, 'searchSectionsInMemory');
  // At least one query should surface some section hit.
  assert.ok(report.results.some((r) => r.hit_ids.length > 0));
});

// Regression gate against the real vault. Thresholds sit below the measured
// baseline (FTS recall 0.917 / MRR 0.854) so a retrieval regression trips them.
// Skips cleanly when the submodule isn't checked out.
test('eval: vendor vault meets the retrieval baseline (FTS + in-memory)', { skip: !VENDOR_PRESENT }, async () => {
  const model = await loadVault(VENDOR_VAULT);
  const db = new Database(':memory:');
  createSchema(db);
  indexVault(model, db);
  const fts = evalVault(model, db, VENDOR_GOLDEN);
  db.close();
  assert.ok(fts.mean_recall >= 0.8, `FTS mean_recall ${fts.mean_recall} < 0.8`);
  assert.ok(fts.mean_mrr >= 0.7, `FTS mean_mrr ${fts.mean_mrr} < 0.7`);

  const mem = evalVault(model, undefined, VENDOR_GOLDEN);
  assert.ok(mem.mean_recall >= 0.8, `in-memory mean_recall ${mem.mean_recall} < 0.8`);
  assert.ok(mem.mean_mrr >= 0.7, `in-memory mean_mrr ${mem.mean_mrr} < 0.7`);

  // Graph enrichment (the differentiator over plain FTS): top page hits resolve
  // their parent section. Measured 1.0; gate above total breakage.
  assert.ok(
    (fts.enrichment_rate ?? 0) >= 0.5,
    `FTS enrichment_rate ${fts.enrichment_rate} < 0.5`,
  );
});

test('eval: exact heading and no-answer controls use separate denominators', async () => {
  const model = await loadVault(SAMPLE_VAULT);
  const queries: GoldenQuery[] = JSON.parse(
    readFileSync(path.join(ROOT, 'examples/golden-sections.json'), 'utf8'),
  );
  const db = new Database(':memory:');
  try {
    createSchema(db);
    indexVault(model, db);
    for (const backend of [undefined, db]) {
      const report = evalVault(
        model,
        backend,
        [...queries, { query: 'syntax', expected_ids: [], no_answer: true }],
        { sections: true },
      );
      assert.deepEqual(report.results[0].hit_ids, ['key_keyword_store#syntax']);
      assert.equal(report.results[1].rejected, true);
      assert.equal(report.results[2].rejected, false);
      assert.equal(report.rejection_rate, 0.5);
      assert.equal(report.mean_recall, 1);
      assert.equal(report.mean_mrr, 1);
    }
  } finally {
    db.close();
  }
  assert.throws(() => evalVault(model, undefined, [{ ...queries[0], no_answer: true }]));
  assert.throws(() => evalVault(model, undefined, [{ ...queries[1], k: 0 }]));
});

test('eval: malformed golden targets and no-answer flags fail validation', async () => {
  const model = await loadVault(SAMPLE_VAULT);
  for (const [label, value] of Object.entries({
    expected_ids: '',
    expected_section_ids: '',
    no_answer: 'false',
  })) {
    const queries: GoldenQuery[] = JSON.parse(
      JSON.stringify([{ query: 'xylophonemissing', expected_ids: [], [label]: value }]),
    );
    assert.throws(
      () => evalVault(model, undefined, queries, { sections: true }),
      new RegExp(`${label} must be`),
    );
  }
});

test('eval: an unavailable section index fails instead of scoring a rejection', async () => {
  const model = await loadVault(SAMPLE_VAULT);
  const db = new Database(':memory:');
  try {
    assert.throws(
      () => evalVault(model, db, [{ query: 'xylophonemissing', expected_ids: [], no_answer: true }], {
        sections: true,
      }),
      /no such table: chunks_fts/,
    );
  } finally {
    db.close();
  }
});

test('eval: CommonMark duplicate basenames and missing anchors require exact targets', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eval-sections-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.brain'));
  const { manifest } = await loadVault(SAMPLE_VAULT);
  writeFileSync(
    path.join(dir, '.brain/manifest.yaml'),
    JSON.stringify({
      ...manifest,
      links: { ...manifest.links, style: 'commonmark' },
    }),
  );
  for (const side of ['left', 'right']) {
    mkdirSync(path.join(dir, side));
    writeFileSync(path.join(dir, side, 'Output.md'), `## Alignment\n${side}projector`);
  }
  writeFileSync(
    path.join(dir, 'Guide.md'),
    '## Setup\nConfigure [screen](right/Output.md#alignment "parent")',
  );
  const model = await loadVault(dir);
  const query = { query: 'rightprojector', expected_ids: ['right/Output'] };
  const report = evalVault(
    model,
    undefined,
    [
      { ...query, expected_section_ids: ['right/Output#alignment'] },
      { ...query, expected_section_ids: ['left/Output#alignment'] },
      { ...query, expected_section_ids: ['right/Output#missing'] },
      {
        query: 'configure',
        expected_ids: ['Guide'],
        expected_section_ids: ['Guide#setup'],
        expected_parent: 'right/Output',
      },
    ],
    { sections: true },
  );
  assert.deepEqual(
    report.results.map((r) => r.recall_at_k),
    [1, 0, 0, 1],
  );
  assert.equal(report.mean_mrr, 0.5);
  assert.equal(report.enrichment_rate, 1);
});
