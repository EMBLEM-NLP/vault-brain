import type Database from 'better-sqlite3';
import type { VaultModel, SearchHit, SectionHit } from './types.js';
import { search, searchSectionsInMemory } from './retrieve.js';
import { searchFts, searchSections } from './db.js';
import { relations } from './graph.js';

/** One labelled query in a golden set: which note/section ids should rank in the top k. */
export interface GoldenQuery {
  query: string;
  /** An empty list is a negative control. */
  expected_ids: string[];
  /** Overrides expected_ids in section mode. Use noteId#anchor for exact matches. */
  expected_section_ids?: string[];
  /** Explicit unsupported query. Requires empty target lists. */
  no_answer?: boolean;
  k?: number;
  /** The expected outgoing parent note ID for the top hit. */
  expected_parent?: string;
}

/** Per-query retrieval score. */
export interface QueryEval {
  query: string;
  retriever: 'search' | 'searchFts' | 'searchSections' | 'searchSectionsInMemory';
  k: number;
  recall_at_k: number; // fraction of expected_ids present in the top-k
  mrr: number; // reciprocal rank of the first expected hit (0 if none)
  hit_ids: string[];
  /** Only present for negative controls, excluded from rank averages. */
  rejected?: boolean;
  /** Whether the top hit carries the expected `parent` (graph enrichment); undefined if not checked. */
  parent_ok?: boolean;
}

/** Aggregate report over a golden set. */
export interface EvalReport {
  results: QueryEval[];
  mean_recall: number;
  mean_mrr: number;
  /** Fraction of unsupported queries with no returned hits. */
  rejection_rate?: number;
  /** Fraction of queries with an `expected_parent` whose top hit resolved it (undefined if none). */
  enrichment_rate?: number;
}

function isTargetList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string');
}

function recallAtK(ids: string[], expected: string[], k: number): number {
  if (!expected.length) return 0;
  const top = new Set(ids.slice(0, k));
  const found = expected.filter((e) => top.has(e)).length;
  return found / expected.length;
}

function reciprocalRank(ids: string[], expected: string[]): number {
  const want = new Set(expected);
  for (let i = 0; i < ids.length; i++) {
    if (want.has(ids[i])) return 1 / (i + 1);
  }
  return 0;
}

/**
 * Score a golden query set against the brain's retrievers. Pass a `db` to evaluate the
 * SQLite/FTS path; omit it to evaluate the in-memory keyword path. `sections: true` scores
 * the section-level retrievers instead of note-level.
 */
export function evalVault(
  model: VaultModel,
  db: Database.Database | undefined,
  queries: GoldenQuery[],
  opts: { sections?: boolean } = {},
): EvalReport {
  const exclude = model.manifest.retrieval?.exclude_types ?? [];
  const results: QueryEval[] = queries.map((q) => {
    const k = q.k ?? 10;
    if (!isTargetList(q.expected_ids)) {
      throw new Error('expected_ids must be an array of strings');
    }
    if (q.expected_section_ids !== undefined && !isTargetList(q.expected_section_ids)) {
      throw new Error('expected_section_ids must be an array of strings');
    }
    if (q.no_answer !== undefined && typeof q.no_answer !== 'boolean') {
      throw new Error('no_answer must be a boolean');
    }
    const expected = opts.sections ? (q.expected_section_ids ?? q.expected_ids) : q.expected_ids;
    if (!Number.isSafeInteger(k) || k < 1) throw new Error('k must be a positive integer');
    if (q.no_answer && (q.expected_ids.length || q.expected_section_ids?.length)) {
      throw new Error('no_answer requires empty targets');
    }
    if (!expected.length && (q.expected_parent || q.no_answer === false)) {
      throw new Error('missing expected targets for an answerable query');
    }
    let hits: SearchHit[] | SectionHit[];
    let retriever: QueryEval['retriever'];
    if (opts.sections) {
      hits = db
        ? searchSections(db, q.query, k, exclude)
        : searchSectionsInMemory(model, q.query, k);
      retriever = db ? 'searchSections' : 'searchSectionsInMemory';
    } else {
      hits = db ? searchFts(db, q.query, k, exclude) : search(model, q.query, k);
      retriever = db ? 'searchFts' : 'search';
    }
    const ids = hits.map((h) => h.id);
    const result: QueryEval = {
      query: q.query,
      retriever,
      k,
      recall_at_k: recallAtK(ids, expected, k),
      mrr: reciprocalRank(ids, expected),
      hit_ids: ids,
      ...(!expected.length ? { rejected: ids.length === 0 } : {}),
    };
    // Graph enrichment: does the top hit resolve the expected parent section?
    if (q.expected_parent) {
      const hit = hits[0];
      const top = hit && 'noteId' in hit ? hit.noteId : hit?.id;
      result.parent_ok = top
        ? relations(model, top, 'parent').some(
            (r) => r.direction === 'out' && r.note.id === q.expected_parent,
          )
        : false;
    }
    return result;
  });

  const ranked = results.filter((r) => r.rejected === undefined);
  const negatives = results.filter((r) => r.rejected !== undefined);
  const n = ranked.length || 1;
  const enriched = results.filter((r) => r.parent_ok !== undefined);
  return {
    results,
    mean_recall: ranked.reduce((s, r) => s + r.recall_at_k, 0) / n,
    mean_mrr: ranked.reduce((s, r) => s + r.mrr, 0) / n,
    ...(negatives.length
      ? { rejection_rate: negatives.filter((r) => r.rejected).length / negatives.length }
      : {}),
    ...(enriched.length
      ? { enrichment_rate: enriched.filter((r) => r.parent_ok).length / enriched.length }
      : {}),
  };
}
