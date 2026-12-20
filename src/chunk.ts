import { lineOffsets, parseMarkdown } from './markdown.js';

/** A section chunk of a note body, split at ATX headings (`chunk: by-heading`). */
export interface Chunk {
  id: string; // `${noteId}#${anchor}`, or `noteId` for the lead chunk
  noteId: string;
  heading: string; // '' for the lead chunk (content before the first ## heading)
  anchor: string; // slugified heading; '' for the lead chunk
  level: number; // heading depth (0 for the lead chunk)
  ord: number; // order within the note
  body: string;
}

/** Slugify a heading into a URL/anchor-safe token. */
export function slugifyAnchor(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Split a note body into section chunks at ATX headings of level >= 2 (the manifest's
 * `chunk: by-heading`). Content before the first such heading — including a leading
 * `# Title` — becomes the lead chunk. Duplicate heading anchors are de-duped (`-2`, `-3`).
 */
export function chunkBody(
  noteId: string,
  body: string,
  observeHeading?: (line: number, anchor: string, heading: string) => void,
): Chunk[] {
  const chunks: Chunk[] = [];
  const used = new Map<string, number>();
  const offsets = lineOffsets(body);
  let start = 0;
  let heading = '';
  let headingLine = -1;
  let level = 0;

  const flush = (end: number): void => {
    // Drop blank boundary lines without trimming spaces from command lines.
    const blank = (line: number) => !body.slice(offsets[line], offsets[line + 1]).trim();
    while (start < end && blank(start)) start++;
    while (end > start && blank(end - 1)) end--;
    const text = body.slice(offsets[start], offsets[end]).replace(/(?:\r\n?|\n)$/, '');
    if (!text && !heading) return; // skip an empty lead chunk
    let anchor = heading ? slugifyAnchor(heading) : '';
    if (anchor) {
      const n = (used.get(anchor) ?? 0) + 1;
      used.set(anchor, n);
      if (n > 1) anchor = `${anchor}-${n}`;
    }
    if (headingLine >= 0) observeHeading?.(headingLine, anchor, heading);
    chunks.push({
      id: anchor ? `${noteId}#${anchor}` : noteId,
      noteId,
      heading,
      anchor,
      level,
      ord: chunks.length,
      body: text,
    });
  };

  const blocks = body.includes('##') ? parseMarkdown(body) : [];
  for (const [i, block] of blocks.entries()) {
    if (block.type !== 'heading_open' || block.level !== 0 || !block.map) continue;
    if (!block.markup.startsWith('#') || block.markup.length < 2) continue;
    const title = blocks[i + 1].content;
    if (!title) continue;
    flush(block.map[0]);
    start = block.map[1];
    heading = title;
    headingLine = block.map[0];
    level = block.markup.length;
  }
  flush(offsets.length - 1);
  return chunks;
}
