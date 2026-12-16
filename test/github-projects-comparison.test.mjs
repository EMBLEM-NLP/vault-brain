import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreAction } from '../examples/github-projects/compare-retrieval.mjs';
import { importCliManual } from '../examples/github-projects/cli-manual.mjs';

test('action scoring rejects the same field under another REST operation', () => {
  const query = 'add sub_issue_id';
  const target = ['rest', 'sub_issue_id', ['Add sub-issue', 'Parameters', 'Body parameters']];
  const remove = { query, noteId: 'rest', body: 'sub_issue_id', rank: 1, headingPath: ['Remove sub-issue', 'Parameters', 'Body parameters'] };
  const add = { ...remove, rank: 2, headingPath: target[2] };
  assert.equal(scoreAction(query, target, [remove]).passed, false);
  assert.equal(scoreAction(query, target, [{ ...add, query: 'remove sub_issue_id' }]).passed, false);
  assert.deepEqual(scoreAction(query, target, [remove, add]), {
    passed: true, firstCorrectRank: 2, otherLiteralAboveCorrect: 1,
    matched: [add.headingPath], otherLiteralHeadings: [remove.headingPath],
  });
});

test('CLI importer preserves Options as sourced and keeps shell examples indented', () => {
  const html = '<main><h2>gh project item-edit</h2><h3>Options</h3><dl><dt><code>--single-select-option-id &lt;string&gt;</code></dt><dd>ID of option</dd></dl>'
    + '<h3>Examples</h3><pre>## shell comment\ngh project item-edit</pre><h3 id="see-also">See also</h3></main>';
  const parsed = importCliManual(html);
  assert.match(parsed, /^# gh project item-edit/);
  assert.match(parsed, /## Options[\s\S]*--single-select-option-id <string>[\s\S]*ID of option/);
  assert.match(parsed, / {4}## shell comment\n {4}gh project item-edit/);
  assert.doesNotMatch(parsed, /See also/);
  assert.throws(() => importCliManual(html.replace('Options', 'Flags')), /structure changed/);
});
