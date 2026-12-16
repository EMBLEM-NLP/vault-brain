import { chunkBody } from './chunk.js';
import type { SectionHit, VaultModel } from './types.js';

// Normalize vocabulary rather than binding questions to particular cmdlets or headings.
const concepts: Array<[RegExp, string]> = [
  [/\b(?:alternative|alternate)\b/g, ' alternate '],
  [/\b(?:inspect|examine|look up|show|retrieves?|gets?)\b/g, ' inspect '],
  [/\b(?:delete|remov(?:e|es|al|ing)|erase)\b/g, ' remove '],
  [/\b(?:retain|preserv(?:e|es|ing)|keep)\b/g, ' preserve '],
  [/\b(?:container|folder|directory) objects?\b/g, ' containerobject '],
  [/\b(?:lines? before|before (?:a |the )?match)\b/g, ' beforematch line '],
  [/\b(?:lines? after|after (?:a |the )?match)\b/g, ' aftermatch line '],
  [/\bnested levels?\b/g, ' recursion depth '],
  [/\b(?:without expanding|not interpreted as) (?:them as )?(?:a )?patterns?\b/g, ' literalpath wildcard '],
  [/\b(?:first|beginning) (?:[a-z]+ )?lines?\b|\blines? from the beginning\b/g, ' leadinglines beginning line '],
  [/\b(?:literal path|used exactly as (?:it is |it's )?typed)\b/g, ' literalpath wildcard '],
  [/\b(?:sub[- ]?director(?:y|ies)|sub[- ]?folders?|nested (?:folders?|levels?))\b/g, ' recursion '],
  [/\b(?:folders?|directories)\b/g, ' directory '],
  [/\b(?:recur(?:se|sion|sive|sively)|nested)\b/g, ' recursion '],
  [/\b(?:depth|levels?)\b/g, ' depth '],
  [/\b(?:wildcards?|(?:square )?brackets|(?:literal(?:ly)?|exactly) as (?:it is |it's )?typed|without expanding)\b/g, ' wildcard '],
  [/\b(?:turn(?:ing)? off regular[- ]expression(?: matching)?|(?:simple|literal|plain) match(?:ing)?|(?:instead of|rather than|without) (?:a )?regular[- ]expression(?: match(?:ing)?)?)\b/g, ' literalmatch '],
  [/\b(?:case[- ]sensitive|upper[- ]?case|lower[- ]?case|capital letters)\b/g, ' casesensitive '],
  [/\b(?:in one string|as one string|one single string|a single string)\b/g, ' singlestring '],
  [/\b(?:line breaks?|newlines?)\b/g, ' newline '],
  [/\b(?:entire|whole)\b/g, ' entire '],
  [/\b(?:first|beginning|start of)\b/g, ' beginning '],
  [/\b(?:lines)\b/g, ' line '],
  [/\b(?:read(?:ing|s)?|content(?:s)?)\b/g, ' content '],
  [/\b(?:matches|matching|match|finds?|search(?:es|ing)?)\b/g, ' match '],
  [/\b(?:list(?:s|ing)?|displays?)\b/g, ' list '],
  [/\b(?:rename(?:s|d)?|renaming|chang(?:e|ing) (?:a |the )?(?:file(?:'s)? )?name)\b/g, ' rename '],
];

// Intentionally small, closed vocabulary expansion; no generated answer or external model.
const noise = new Set('a an the i me my you your if of at as in is it its into that than and or not but by to how do does can could would should when what with without from on for be only after before make want use uses powershell cmdlet parameter get select item number files file exact so please include included same different new five two one description type system true false position default required value accepts input specifies indicates'.split(' '));

function terms(value: string): Set<string> {
  let prepared = value.toLowerCase();
  for (const [pattern, word] of concepts) prepared = prepared.replace(pattern, word);
  return new Set((prepared.match(/[a-z][a-z0-9]+/g) ?? []).filter((word) => !noise.has(word)));
}

function prose(body: string): string {
  return body.replace(/^[ \t]*```[^\n]*\n[\s\S]*?^[ \t]*```[^\n]*$/gm, ' ')
    .replace(/https?:\/\/\S+/g, ' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

function queryFocus(query: string): string {
  // Do not give a contrast introduced by “not” the same weight as the positive request.
  return query.split(/,\s*not\s+|\s+without (?:deleting|removing|erasing)\b/i, 1)[0];
}

function overlap(words: Set<string>, target: Set<string>): number {
  let count = 0;
  for (const word of words) if (target.has(word)) count++;
  return count;
}

/** Rank anchored PowerShell reference prose; unrelated text is not a fallback. */
export function rankPowerShellLanguage(model: VaultModel, query: string, limit: number): SectionHit[] {
  const focus = queryFocus(query);
  const queryTerms = terms(focus.replace(/\b[A-Z][a-z]+-[A-Z][A-Za-z0-9]+\b/g, ' '));
  if (queryTerms.size < 2) return [];
  const exclude = new Set(model.manifest.retrieval?.exclude_types ?? []);
  const explicit = [...new Set(focus.match(/\b[A-Za-z]+-[A-Za-z][A-Za-z0-9]*\b/g)?.map(x => x.toLowerCase()) ?? [])]
    .filter(word => model.notes.some(n => n.title.toLowerCase() === word));
  if (explicit.length > 1) return [];
  const sections = model.notes.flatMap((note) => {
    if (exclude.has(note.type) || !/^[a-z][a-z0-9]*-[a-z][a-z0-9]*$/i.test(note.title) ||
      (explicit.length && explicit[0] !== note.title.toLowerCase())) return [];
    const chunks = chunkBody(note.id, note.body);
    const synopsis = terms(prose(chunks.find((chunk) => chunk.heading.toLowerCase() === 'synopsis')?.body ?? ''));
    let inParameters = false;
    return chunks.flatMap((chunk) => {
      if (chunk.level === 2) inParameters = chunk.heading.toLowerCase() === 'parameters';
      if (!chunk.anchor || !chunk.body.trim() || /^syntax$/i.test(chunk.heading)) return [];
      const clean = prose(chunk.body);
      const text = clean.trim().split(/\n\s*\n/).slice(0, 3).join('\n');
      const bodyTerms = terms(text);
      if (/\blines?\b/i.test(text) && /\b(?:first|beginning)\b/i.test(text)) bodyTerms.add('beginning');
      const headingTerms = terms(chunk.heading.replace(/([a-z])([A-Z])/g, '$1 $2'));
      return [{ note, chunk, synopsis, bodyTerms, headingTerms, inParameters, text }];
    });
  });
  const frequency = new Map<string, number>();
  for (const section of sections) {
    for (const word of new Set([...section.bodyTerms, ...section.headingTerms])) {
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
    }
  }
  return sections.flatMap(({ note, chunk, synopsis, bodyTerms, headingTerms, inParameters, text }) => {
    // A named action must be supported by the section or its own command, not
    // supplied by a competing section with the same feature name.
    const commandTerms = terms(note.title.replace('-', ' '));
    const actionTerms = ['inspect', 'remove'].filter(word => queryTerms.has(word));
    if (actionTerms.length && !actionTerms.some(word => bodyTerms.has(word) ||
      headingTerms.has(word) || commandTerms.has(word))) return [];
    const termsFound = [...queryTerms].filter(word => bodyTerms.has(word) || headingTerms.has(word));
    if (termsFound.length < 2) return [];
    const weighted = termsFound.reduce((score, word) =>
      score + Math.log1p(sections.length / (1 + (frequency.get(word) ?? 0))) *
        (headingTerms.has(word) ? 1.35 : 1), 0);
    const score = (weighted + overlap(queryTerms, synopsis) * 0.75 + overlap(queryTerms, commandTerms) * 1.35) *
      (inParameters && chunk.level === 3 ? 1.45 : 1) /
      (1 + Math.log1p(bodyTerms.size) * 0.06);
    return [{ id: chunk.id, noteId: note.id, path: note.path, noteTitle: note.title,
      heading: chunk.heading, anchor: chunk.anchor, score, snippet: text.replace(/\s+/g, ' ').slice(0, 200) }];
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id, 'en')).slice(0, limit);
}
