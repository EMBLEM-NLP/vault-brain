import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { chunkBody } from './chunk.js';
import type { Note } from './types.js';

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export async function loadFragmentReceipt(root: string): Promise<Record<string, unknown> | undefined> {
  const file = path.join(root, '.brain', 'import-fragments.json');
  try {
    if (!(await fs.lstat(path.dirname(file))).isDirectory() || !(await fs.lstat(file)).isFile()) return;
    const receipt = record(JSON.parse(await fs.readFile(file, 'utf8')));
    return receipt?.schema === 1 ? record(receipt.documents) : undefined;
  } catch {
    // Missing or malformed provenance is not permission to invent a citation.
    return;
  }
}

export function importedSectionSources(
  note: Note,
  raw: string,
  value: unknown,
): Map<string, string> | undefined {
  const row = record(value);
  if (
    !row || !Array.isArray(row.sections) || !row.sections.length ||
    row.note_sha256 !== createHash('sha256').update(raw).digest('hex') ||
    note.frontmatter.source_sections_sha256 !== createHash('sha256').update(JSON.stringify(row.sections)).digest('hex') ||
    typeof row.source_url !== 'string' || row.source_url !== note.frontmatter.source_url
  ) return;
  let page: URL;
  try {
    page = new URL(row.source_url);
  } catch {
    return;
  }
  if (!['http:', 'https:'].includes(page.protocol) || page.username || page.password ||
      page.hash || page.search || !page.hostname) return;
  const expectedId = 'page_' + createHash('sha256').update(row.source_url).digest('hex').slice(0, 24);
  if (note.id !== expectedId || note.path !== 'Pages/' + expectedId) return;
  const chunks = new Map<string, string | null>();
  for (const chunk of chunkBody(note.id, note.body)) {
    if (chunk.anchor) chunks.set(chunk.anchor, chunks.has(chunk.anchor) ? null : chunk.heading);
  }
  const candidates = new Map<string, string | null>();
  const seen = new Set<string>();
  const duplicateFragments = new Set<string>();
  for (const section of row.sections) {
    const candidate = record(section);
    if (typeof candidate?.fragment !== 'string') continue;
    if (seen.has(candidate.fragment)) duplicateFragments.add(candidate.fragment);
    seen.add(candidate.fragment);
  }
  for (const section of row.sections) {
    const candidate = record(section);
    if (typeof candidate?.anchor !== 'string' || typeof candidate.fragment !== 'string' ||
        typeof candidate.heading !== 'string' || !candidate.fragment ||
        [...candidate.fragment].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
        duplicateFragments.has(candidate.fragment) ||
        candidate.section_id !== note.id + '#' + candidate.anchor ||
        chunks.get(candidate.anchor) !== candidate.heading) continue;
    try {
      const resolved = new URL(page);
      resolved.hash = encodeURIComponent(candidate.fragment);
      candidates.set(candidate.section_id, candidates.has(candidate.section_id) ? null : resolved.href);
    } catch {
      // An invalid fragment cannot identify a section.
    }
  }
  return new Map([...candidates].filter((pair): pair is [string, string] => pair[1] !== null));
}
