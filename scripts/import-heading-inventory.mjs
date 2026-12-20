// Private batch protocol for the local HTML importer. No network and no path inputs.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { chunkBody } from '../src/chunk.ts';

const documents = JSON.parse(readFileSync(0, 'utf8'));
if (!Array.isArray(documents) || documents.some((body) => typeof body !== 'string')) {
  throw new Error('Expected an array of generated Markdown bodies');
}
process.stdout.write(JSON.stringify(documents.map((body) => {
  const headings = [];
  chunkBody('', body, (line, anchor, heading) => headings.push({ line, anchor, heading }));
  return headings;
})));
