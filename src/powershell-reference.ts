import MarkdownIt from 'markdown-it';
import { chunkBody } from './chunk.js';
import type { SectionHit, VaultModel } from './types.js';

const markdown = new MarkdownIt('commonmark');
const pairQuery = /^([a-z][a-z0-9]*-[a-z][a-z0-9]*)[ \t]+(-[a-z][a-z0-9]*)$/i;

const pairQuestion = /^what does (?:the )?`?([a-z][a-z0-9]*-[a-z][a-z0-9]*)[ \t]+(-[a-z][a-z0-9]*)`?(?: (?:switch|parameter|option))? do(?: in powershell(?: \d+(?:\.\d+)*)?)?\??$/i;

export type PowerShellPairResult =
  | { kind: 'not-a-pair' }
  | { kind: 'not-in-corpus' | 'incomplete-reference' | 'parameter-not-documented' }
  | { kind: 'match'; hit: SectionHit };

/**
 * Exact, read-only lookup over a selected PowerShell reference vault. An absent
 * heading is corpus-level evidence, not a claim about every PowerShell runtime.
 */
export function findPowerShellPair(model: VaultModel, query: string): PowerShellPairResult {
  const pair = pairQuery.exec(query.trim()) ?? pairQuestion.exec(query.trim());
  const words = query.match(/\b[a-z][a-z0-9]*-[a-z][a-z0-9]*\b/gi) ?? [];
  const switches = [...query.matchAll(/(?:^|[\s`])(-[a-z][a-z0-9]*)(?=$|[\s`?,.!;])/gi)].map(match => match[1]);
  const named = [...new Set(words.map(word => word.toLowerCase()))]
    .filter(word => model.notes.some(note => note.title.toLowerCase() === word) ||
      /^(?:get|set|new|remove|select|copy|move|rename|test|add|clear|format|find|read|write|import|export|where)-[a-z][a-z0-9]*$/.test(word));
  if (!pair && (named.length !== 1 || switches.length !== 1)) return { kind: 'not-a-pair' };
  const [command, parameter] = pair ? pair.slice(1) : [named[0], switches[0]];
  const omit = new Set(model.manifest.retrieval?.exclude_types ?? []);
  const notes = model.notes.filter((note) => !omit.has(note.type) && note.title.toLowerCase() === command.toLowerCase());
  if (!notes.length) return { kind: 'not-in-corpus' };
  if (notes.length !== 1) return { kind: 'incomplete-reference' };

  const [note] = notes;
  const tokens = markdown.parse(note.body, {});
  const headings = tokens.flatMap((token, i) =>
    token.type === 'heading_open' && token.level === 0 && tokens[i + 1]?.type === 'inline'
      ? [{ tag: token.tag, text: tokens[i + 1].content.trim(), line: token.map?.[0] }]
      : [],
  );
  const docTitles = headings.filter((h) => h.tag === 'h1');
  const parameterBlocks = headings.flatMap((h, i) => h.tag === 'h2' && h.text.toLowerCase() === 'parameters' ? [i] : []);
  if (docTitles.length !== 1 || docTitles[0] !== headings[0] ||
    docTitles[0].text.toLowerCase() !== command.toLowerCase() || parameterBlocks.length !== 1 ||
    parameterBlocks[0] === 0) return { kind: 'incomplete-reference' };
  const end = headings.findIndex((h, i) => i > parameterBlocks[0] && ['h1', 'h2'].includes(h.tag));
  const formal = headings.slice(parameterBlocks[0] + 1, end === -1 ? undefined : end)
    .filter((h) => h.tag === 'h3' && /^-[a-z][a-z0-9]*$/i.test(h.text));
  if (!formal.length) return { kind: 'incomplete-reference' };
  const expected = formal.filter((h) => h.text.toLowerCase() === parameter.toLowerCase());
  if (!expected.length) return { kind: 'parameter-not-documented' };
  if (expected.length !== 1 || expected[0].line === undefined ||
    !/^###\s+/.test(note.body.split(/\r?\n/)[expected[0].line] ?? '')) {
    return { kind: 'incomplete-reference' };
  }
  // Only return an unambiguous anchor the existing get_note parser can resolve.
  const chunks = chunkBody(note.id, note.body).filter((chunk) =>
    chunk.level === 3 && chunk.heading.toLowerCase() === parameter.toLowerCase());
  if (chunks.length !== 1 || !chunks[0].anchor || !chunks[0].body.trim()) return { kind: 'incomplete-reference' };
  const [c] = chunks;
  return { kind: 'match', hit: {
    id: c.id, noteId: note.id, path: note.path, noteTitle: note.title,
    heading: c.heading, anchor: c.anchor, score: 1, snippet: c.body.slice(0, 200),
  } };
}
