import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const cases = [
  {
    "url": "https://spec.commonmark.org/0.31.2/",
    "version": "0.31.2",
    "heading": "Fenced commands and code spans"
  },
  {
    "url": "https://github.github.com/gfm/",
    "version": "0.29-gfm",
    "heading": "Table header and delimiter"
  },
  {
    "url": "https://github.com/open-knowledge-format/open-knowledge-format/blob/527e81aff55992be21507e97004286789126f88c/SPEC.md",
    "version": "0.3 @ 527e81aff55992be21507e97004286789126f88c",
    "heading": "Provenance and freshness metadata"
  }
];

test('standards vault preserves sections and pinned source metadata through the connector', async () => {
  const client = new Client({ name: 'standards-fixture', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
        'serve', fileURLToPath(new URL('../examples/standards-vault', import.meta.url)), '--read-only'],
    }));
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const r = await client.callTool({ name, arguments: args });
      assert.notEqual(r.isError, true);
      const [first] = r.content as Array<{ type: string; text?: string }>;
      assert.equal(first.type, 'text');
      return JSON.parse(first.text ?? '');
    };
    for (const c of cases) {
      const hits = await call<Array<{ heading: string; id: string; noteId: string }>>(
        'search_sections', { query: c.heading, k: 3 },
      );
      const hit = hits.find((h) => h.heading === c.heading);
      assert.ok(hit, c.heading);
      const note = await call<{ frontmatter: Record<string, unknown>; sections: Array<{ heading: string }> }>(
        'get_note', { id: hit.noteId },
      );
      assert.equal(note.frontmatter.source_url, c.url);
      assert.equal(note.frontmatter.source_version, c.version);
      const { body } = await call<{ body: string }>('get_note', { id: hit.id });
      assert.ok(body);
      if (c.version === '0.31.2') {
        const fence = new MarkdownIt('commonmark').parse(body, {}).find((x) => x.type === 'fence');
        assert.ok(fence?.content.includes('  --sample-only\n## Example comment'));
        assert.deepEqual(note.sections.map((s) => s.heading), [c.heading, 'After the example']);
      } else if (c.version === '0.29-gfm') {
        const tokens = new MarkdownIt('commonmark').enable('table').parse(body, {});
        assert.equal(tokens.filter((x) => x.type === 'table_open').length, 1);
        assert.deepEqual(tokens.filter((x) => x.type === 'inline').map((x) => x.content).slice(1, 7),
          ['Mode', 'Outcome', 'Preview', 'No writes', 'Export', 'File output']);
      }
    }
  } finally {
    await client.close();
  }
});
