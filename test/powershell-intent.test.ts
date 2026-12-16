import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePowerShellSection } from '../src/powershell-intent.js';
import type { Note, VaultModel } from '../src/types.js';

function reference(title: string, parameters: string[]): Note {
  const id = title.toLowerCase();
  const body = '# ' + title + '\n\n## PARAMETERS\n\n' +
    parameters.map(parameter => '### -' + parameter + '\n\nSource for ' + title + ' ' + parameter).join('\n\n');
  return { id, title, body, path: id + '.md', file: id + '.md', type: 'page', summary: '',
    aliases: [], tags: [], frontmatter: {}, outlinks: [], relations: [] };
}
const notes = [
  reference('Copy-Item', ['FromSession', 'ToSession', 'Container']),
  reference('Move-Item', ['PassThru', 'WhatIf']),
  reference('Where-Object', ['In', 'NotIn', 'Contains', 'NotContains']),
  reference('Format-Table', ['HideTableHeaders', 'RepeatHeader']),
  reference('Get-Member', ['View']),
];
const model: VaultModel = {
  root: '', notes, byId: new Map(), byPath: new Map(), backlinks: new Map(),
  manifest: { vault: { name: 'Reference fixture' }, links: { style: 'wikilink', resolution: 'path', id_field: 'slug' },
    frontmatter: { all: [], by_type: {} }, taxonomy: { folders: {} } },
};
const check = (query: string, id: string) => {
  const result = resolvePowerShellSection(model, query, 3);
  assert.equal(result.status, 'ranked');
  assert.deepEqual(result.hits.map(hit => hit.id), [id]);
};
test('binds a remote endpoint to source or destination independently of copy phrasing', () => {
  check('Send the file from a remote session to my laptop.', 'copy-item#fromsession');
  check('Transfer this file into a remote session.', 'copy-item#tosession');
  assert.equal(resolvePowerShellSection(model, 'Copy a file with a remote session.', 3).status, 'clarify');
});
test('keeps negation and the operand order of membership', () => {
  check('Filter objects whose property is not in this list of choices.', 'where-object#notin');
  check('Keep entries whose property occurs in this list.', 'where-object#in');
  check('Keep entries whose collection-valued property has no matching element.', 'where-object#notcontains');
});
test('distinguishes absent source, unsupported switch, and ambiguous combinations', () => {
  const explicit = resolvePowerShellSection(model, 'What does -Container do on Move-Item?', 3);
  assert.deepEqual([explicit.status, explicit.hits], ['not-documented', []]);
  const absent = resolvePowerShellSection({ ...model, notes: notes.filter(note => note.id !== 'get-member') },
    "How does Get-Member's -View parameter work?", 3);
  assert.deepEqual([absent.status, absent.hits], ['source-missing', []]);
  const mixed = resolvePowerShellSection(model, 'Does Move-Item have both -PassThru and -Container?', 3);
  assert.deepEqual([mixed.status, mixed.hits], ['clarify', []]);
});
test('never guesses a command from a bare topic; still handles a stated omission', () => {
  assert.equal(resolvePowerShellSection(model, 'alternate data stream', 3).status, 'clarify');
  check('Display a table but omit the header row.', 'format-table#hidetableheaders');
});

test('reserves exact status for a documented user-supplied pair, not inferred intent', () => {
  const explicit = resolvePowerShellSection(model, 'Copy-Item -FromSession', 3);
  const prose = resolvePowerShellSection(model, 'Send the file from a remote session to my laptop.', 3);
  assert.equal(explicit.status, 'exact');
  assert.equal(prose.status, 'ranked');
  assert.equal(prose.hits[0]?.id, explicit.hits[0]?.id);
  assert.match(prose.message ?? '', /candidate inferred/);
});
