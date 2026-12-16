import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPowerShellPair } from '../src/powershell-reference.js';
import type { Note, VaultModel } from '../src/types.js';

function page(title: string, body: string): Note {
  const id = title.toLowerCase();
  return { id, title, body, path: id, file: id + '.md', type: 'page', summary: '', aliases: [], tags: [],
    frontmatter: {}, outlinks: [], relations: [] };
}

function vault(notes: Note[]): VaultModel {
  return { root: '', notes, byId: new Map(), byPath: new Map(), backlinks: new Map(),
    manifest: { vault: { name: 'PowerShell reference fixture' }, links: { style: 'wikilink', resolution: 'path', id_field: 'slug' },
      frontmatter: { all: [], by_type: {} }, taxonomy: { folders: { 'Pages/': 'page' } } } };
}

const get = page('Get-Item', '# Get-Item\n\n## PARAMETERS\n\n### -LiteralPath\n\nExact target.\n');
const copy = page('Copy-Item', '# Copy-Item\n\n## PARAMETERS\n\n### -LiteralPath\n\nDifferent command.\n\n### -Recurse\n\nCopy descendants.\n');

test('selects the requested cmdlet and exact parameter heading, case-insensitively', () => {
  const result = findPowerShellPair(vault([copy, get]), 'gEt-iTeM -lItErAlPaTh');
  assert.equal(result.kind, 'match');
  if (result.kind === 'match') {
    assert.equal(result.hit.id, 'get-item#literalpath');
    assert.equal(result.hit.snippet, 'Exact target.');
  }
});

test('does not confuse a sibling parameter match with support for the requested cmdlet', () => {
  assert.equal(findPowerShellPair(vault([copy,get]), 'Get-Item -Recurse').kind, 'parameter-not-documented');
  assert.equal(findPowerShellPair(vault([copy]), 'Get-Item -LiteralPath').kind, 'not-in-corpus');
  assert.equal(findPowerShellPair(vault([get]), 'how do I get an item?').kind, 'not-a-pair');
});

test('rejects duplicate, mismatched and incomplete references instead of guessing', () => {
  assert.equal(findPowerShellPair(vault([get,get]), 'Get-Item -LiteralPath').kind, 'incomplete-reference');
  const incomplete = page('Get-Item', '# Get-Item\n\n## PARAMETERS\n\nNo parameters were imported.');
  assert.equal(findPowerShellPair(vault([incomplete]), 'Get-Item -LiteralPath').kind, 'incomplete-reference');
  const mismatch = page('Get-Item', copy.body);
  assert.equal(findPowerShellPair(vault([mismatch]), 'Get-Item -LiteralPath').kind, 'incomplete-reference');
});

test('does not accept fake headings inside code or unresolvable duplicate anchors', () => {
  const fake = { ...get, body: get.body + '\n```text\n### -Recurse\nexample only\n```\n' };
  assert.equal(findPowerShellPair(vault([fake]), 'Get-Item -Recurse').kind, 'parameter-not-documented');
  const duplicate = { ...get, body: get.body + '\n```text\n### -LiteralPath\nexample only\n```\n' };
  assert.equal(findPowerShellPair(vault([duplicate]), 'Get-Item -LiteralPath').kind, 'incomplete-reference');
});

test('validates an explicit pair inside a question without borrowing a sibling section', () => {
  const model = vault([copy, get]);
  assert.equal(findPowerShellPair(model, 'What does the Get-Item -Recurse switch do?').kind, 'parameter-not-documented');
  assert.equal(findPowerShellPair(model, 'What does -Recurse do on Get-Item?').kind, 'parameter-not-documented');
  const wrapped = findPowerShellPair(model, 'What does -LiteralPath do on Get-Item?');
  assert.equal(wrapped.kind, 'match');
  if (wrapped.kind === 'match') assert.equal(wrapped.hit.id, 'get-item#literalpath');
});
