import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankPowerShellLanguage } from '../src/powershell-language.js';
import type { Note, VaultModel } from '../src/types.js';

function page(title: string, body: string): Note {
  const id = title.toLowerCase();
  return { id, title, body, path: id + '.md', file: id + '.md', type: 'page', summary: '',
    aliases: [], tags: [], frontmatter: {}, outlinks: [], relations: [] };
}

const notes = [
  page('Select-String', '# Select-String\n\n## SYNOPSIS\n\nFinds matching text.\n\n## PARAMETERS\n\n### -Raw\n\nOutputs the matching strings instead of objects.'),
  page('Get-Content', '# Get-Content\n\n## SYNOPSIS\n\nReads file contents.\n\n## PARAMETERS\n\n### -Raw\n\nReturns the entire file in one string with the newlines preserved.'),
];
const model: VaultModel = {
  root: '', notes, byId: new Map(), byPath: new Map(), backlinks: new Map(),
  manifest: { vault: { name: 'Reference fixture' }, links: { style: 'wikilink', resolution: 'path', id_field: 'slug' },
    frontmatter: { all: [], by_type: {} }, taxonomy: { folders: {} } },
};

test('uses section meaning to choose between identical parameter headings', () => {
  const query = 'Read the whole file as a single string and keep the line breaks.';
  const hits = rankPowerShellLanguage(model, query, 2);
  assert.equal(hits[0]?.id, 'get-content#raw');
  assert.equal(hits[0]?.heading, '-Raw');
  assert.match(hits[0]?.snippet ?? '', /newlines preserved/);
  assert.deepEqual(rankPowerShellLanguage({ ...model, notes: [...model.notes].reverse() }, query, 2), hits);
});

test('does not replace a supplied command with a different command', () => {
  const hits = rankPowerShellLanguage(model, 'Read the whole file as one string with Select-String.', 3);
  assert.ok(hits.every((hit) => hit.noteId === 'select-string'));
});

test('returns no candidates for unrelated or very weak input', () => {
  assert.deepEqual(rankPowerShellLanguage(model, 'mandatory-wombat-zz9', 3), []);
  assert.deepEqual(rankPowerShellLanguage(model, 'search', 3), []);
});

test('honors excluded note types', () => {
  const filtered = { ...model, manifest: { ...model.manifest, retrieval: { exclude_types: ['page'] } } };
  assert.deepEqual(rankPowerShellLanguage(filtered, 'read the whole file as one string', 3), []);
});
