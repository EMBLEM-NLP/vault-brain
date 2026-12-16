import { promises as fs } from 'node:fs';
import path from 'node:path';
import MarkdownIt from 'markdown-it';
import YAML, { isMap } from 'yaml';
import type { Manifest, Note } from './types.js';

type Fields = Record<string, unknown>;

const markdown = new MarkdownIt('commonmark', { html: true });
markdown.normalizeLink = (url) => url;

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length ? value : undefined;
}

function entries(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Fields)[key]
    : undefined;
}

export function parseOkfMarkdown(raw: string, file: string): { data: Fields; body: string } {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(raw);
  if (!opening) return { data: {}, body: raw };
  const rest = raw.slice(opening[0].length);
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!closing) throw new Error(file + ': unclosed OKF YAML frontmatter');

  const document = YAML.parseDocument(rest.slice(0, closing.index), { version: '1.2' });
  if (document.errors.length || !isMap(document.contents)) {
    throw new Error(file + ': invalid OKF YAML mapping', { cause: document.errors[0] });
  }
  return {
    data: document.toJS({ maxAliasCount: 100 }) as Fields,
    body: rest.slice(closing.index + closing[0].length),
  };
}

/** Resolve URI paths against the containing file without following anything on disk. */
export function resolveOkfPath(target: string, from: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//') || /\s/.test(target)) {
    return;
  }
  const uriPath = target.split(/[?#]/, 1)[0];
  if (!uriPath) return from;
  if (uriPath.endsWith('/') || /(?:^|\/)\.{1,2}$/.test(uriPath)) return;
  const resolved = uriPath.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const rawPart of uriPath.split('/')) {
    let part: string;
    try {
      part = decodeURIComponent(rawPart);
    } catch {
      return;
    }
    if (/[/\\\0]/.test(part)) return;
    if (part === '..') {
      if (!resolved.length) return;
      resolved.pop();
    } else if (part && part !== '.') {
      if (part.startsWith('.')) return;
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function markdownTargets(body: string): string[] {
  return markdown.parse(body, {}).flatMap((block) =>
    (block.children ?? []).flatMap((token) => {
      const target = token.type === 'link_open' ? string(token.attrGet('href')) : undefined;
      return target ? [target] : [];
    }),
  );
}

function pathFields(data: Fields): Array<[string, unknown]> {
  return [
    ['resource', data.resource],
    ...entries(data.sources).map((source): [string, unknown] => [
      'sources', field(source, 'resource'),
    ]),
    ['computation', data.computation],
    ['executor', field(data.executor, 'resource')],
    ['attester', field(data.attester, 'resource')],
    ['superseded_by', data.superseded_by],
  ];
}

function instant(value: unknown): number | undefined {
  const text = string(value);
  if (!text) return;
  const parts = /^(\d{4}-\d{2}-\d{2})(?:[Tt]((?:[01]\d|2[0-3]):[0-5]\d:)([0-5]\d|60)(\.\d+)?([Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(text);
  if (!parts) return;
  const [, date, clock, second, fraction = '', offset] = parts;
  const midnight = Date.parse(date);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) return;
  if (!clock) return midnight;
  const leap = second === '60';
  const parsed = Date.parse(date + 'T' + clock + (leap ? '59' : second) + fraction + offset);
  if (Number.isFinite(parsed)) return parsed + (leap ? 1000 : 0);
}

function missing(value: unknown): boolean {
  return value == null || value === '' || (Array.isArray(value) && value.length === 0);
}

function readTrust(data: Fields): NonNullable<Note['okf']> {
  const generated = string(field(data.generated, 'by')) ? data.generated : undefined;
  const generatedAt = instant(field(generated, 'at'));
  let trustTier: NonNullable<Note['okf']>['trustTier'] = 'unverified';
  for (const event of entries(data.verified)) {
    const actor = string(field(event, 'by'));
    const verifiedAt = instant(field(event, 'at'));
    if (!actor || verifiedAt === undefined) continue;
    if (generated && (generatedAt === undefined || verifiedAt < generatedAt)) continue;
    trustTier = actor.startsWith('human:') && actor.length > 'human:'.length
      ? 'human-reviewed'
      : 'machine-confirmed';
    if (trustTier === 'human-reviewed') break;
  }
  return {
    trustTier,
    staleAfter: missing(data.stale_after) ? undefined : instant(data.stale_after) ?? null,
  };
}

/** Trust is a property of the note. Freshness is evaluated when the note is read. */
export function okfMetadata(note: Note, now = Date.now()) {
  if (!note.okf) return;
  const { trustTier, staleAfter } = note.okf;
  return {
    trustTier,
    status: missing(note.frontmatter.status) ? 'stable' : note.frontmatter.status,
    freshness: staleAfter === undefined ? 'unspecified'
      : staleAfter === null ? 'malformed'
      : now >= staleAfter ? 'stale' : 'fresh',
  };
}

async function* markdownFiles(dir: string, prefix = ''): AsyncGenerator<string> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relative = prefix + entry.name;
    if (entry.isDirectory()) {
      yield* markdownFiles(path.join(dir, entry.name), relative + '/');
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      yield relative;
    }
  }
}

export async function readOkfBundle(root: string): Promise<{ manifest: Manifest; notes: Note[] }> {
  const notes = new Map<string, Note>();
  let index: Fields = {};
  for await (const file of markdownFiles(root)) {
    const filename = path.posix.basename(file);
    if (filename === 'log.md' || (filename === 'index.md' && file !== filename)) continue;
    const { data, body } = parseOkfMarkdown(await fs.readFile(path.join(root, file), 'utf8'), file);
    if (file === 'index.md') {
      index = data;
      continue;
    }
    const type = string(data.type);
    if (!type) continue;
    const notePath = file.slice(0, -3);
    notes.set(file, {
      id: notePath.split('/').map(encodeURIComponent).join('/'),
      path: notePath,
      file,
      type,
      title: string(data.title) ?? path.posix.basename(notePath),
      summary: string(data.description) ?? '',
      aliases: [],
      tags: entries(data.tags).filter((value): value is string => string(value) !== undefined),
      frontmatter: data,
      body,
      outlinks: [],
      relations: [],
      okf: readTrust(data),
    });
  }
  for (const note of notes.values()) {
    const outbound = new Set<string>();
    for (const target of markdownTargets(note.body)) {
      const file = resolveOkfPath(target, note.file);
      const to = file && notes.get(file);
      if (to && to !== note) outbound.add(to.path);
    }
    for (const [kind, value] of pathFields(note.frontmatter)) {
      const target = string(value);
      const file = target && resolveOkfPath(target, note.file);
      const to = file && notes.get(file);
      if (to && to !== note) {
        outbound.add(to.path);
        if (!note.relations.some((r) => r.kind === kind && r.to === to.path)) {
          note.relations.push({ kind, to: to.path });
        }
      }
    }
    note.outlinks = [...outbound];
  }
  return {
    manifest: {
      vault: { name: string(index.title) ?? path.basename(path.resolve(root)), description: string(index.description) },
      links: { style: 'commonmark', resolution: 'source-relative', id_field: 'path' },
      taxonomy: { folders: {} },
      frontmatter: { all: ['type'], by_type: {} },
      retrieval: { chunk: 'by-heading', summary_field: 'description' },
    },
    notes: [...notes.values()],
  };
}
