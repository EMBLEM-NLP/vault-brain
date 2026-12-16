import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt('commonmark', { html: true });
markdown.normalizeLink = (url) => url;

export function parseMarkdown(body: string) {
  return markdown.parse(body, {});
}

// markdown-it maps blocks to half-open line ranges after normalizing newlines.
// Translate those lines back to source offsets so citations retain the original text.
export function lineOffsets(body: string): number[] {
  const offsets = [0];
  for (const match of body.matchAll(/\r\n?|\n/g)) offsets.push(match.index + match[0].length);
  offsets.push(body.length);
  return offsets;
}
