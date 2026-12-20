"""Build a fresh Markdown snapshot from authorized UTF-8 HTML. No network access.

python3 scripts/import-html.py source/ snapshot-1 --base https://example.org/docs/ --version 1
npm run index -- snapshot-1

Use a new output path for each import. Compare snapshots before switching vaults.
Static headings, lists, code, simple tables and safe links are mapped.
Raw HTML and conversion receipts are retained under .brain/; no browser runs.
Directory links resolve when the snapshot has a single index.html or index.htm.
Known HTML heading fragments are mapped through the Vault Brain runtime parser.
Run npm ci in this checkout before importing; Node.js executes only the local parser.
"""
import argparse
from dataclasses import dataclass, field
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4
from urllib.parse import quote, quote_from_bytes, unquote_to_bytes, urldefrag, urljoin, urlsplit, urlunsplit


def slug(url):
    return 'page_' + hashlib.sha256(url.encode()).hexdigest()[:24]


def canonical_url(url):
    """Normalize path escapes without turning an encoded slash into a separator."""
    parts = urlsplit(url)
    path = '/'.join(quote_from_bytes(unquote_to_bytes(segment), safe='')
                    for segment in parts.path.split('/'))
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, parts.fragment))


VOID = set('area base br col embed hr img input link meta param source track wbr'.split())
NOISE = set('head script style template nav footer form button input select textarea iframe svg noscript'.split())
BLOCK = set('address article aside blockquote dd details div dl dt figure figcaption h1 h2 h3 h4 h5 h6 hr li main ol p pre section summary table ul'.split())


@dataclass
class Element:
    tag: str
    attrs: dict = field(default_factory=dict)
    children: list = field(default_factory=list)


class Document(HTMLParser):
    """Small DOM for static manuals; no resources are loaded or executed."""

    def __init__(self, source):
        super().__init__()
        self.root = Element('document')
        self.stack = [self.root]
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        # Recover the common optional end tags without pretending to be an HTML5 browser.
        if tag == 'tr':
            for index in range(len(self.stack) - 1, 0, -1):
                if self.stack[index].tag == 'table':
                    break
                if self.stack[index].tag == 'tr':
                    del self.stack[index:]
                    break
        if self.stack[-1].tag in (
            {'td', 'th'} if tag in ('td', 'th') else {tag} if tag in ('li', 'p') else set()
        ):
            self.stack.pop()
        node = Element(tag, dict(attrs))
        self.stack[-1].children.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                return

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def excluded(node):
    return (node.tag in NOISE or 'hidden' in node.attrs or node.attrs.get('aria-hidden') == 'true'
            or node.attrs.get('role') in ('navigation', 'contentinfo', 'search', 'toolbar', 'button'))


def elements(node):
    for item in node.children:
        if isinstance(item, Element) and not excluded(item):
            yield item
            yield from elements(item)


def select_body(doc):
    mains = [node for node in elements(doc) if node.tag == 'main']
    if len(mains) > 1:
        raise ValueError('ambiguous extraction: multiple main elements')
    articles = [node for node in elements(mains[0] if mains else doc) if node.tag == 'article']
    if len(articles) > 1:
        raise ValueError('ambiguous extraction: multiple article elements')
    if articles:
        return articles[0], 'article'
    if mains:
        return mains[0], 'main'
    return next((n for n in elements(doc) if n.tag == 'body'), doc), 'body-fallback'


def raw_text(item):
    if isinstance(item, str):
        return item
    if excluded(item):
        return ''
    if item.tag == 'br':
        return '\n'
    return ''.join(map(raw_text, item.children))


def text_content(text):
    text = re.sub(r'\s+', ' ', text)
    text = re.sub(r'[\\\x60*_<>#+\-.=~)]', lambda m: '\\' + m[0], text)
    return text.replace('&', '&amp;').replace('[', '&#91;').replace(']', '&#93;').replace('|', '&#124;')


def line_prefix(value, prefix):
    return '\n'.join(prefix + line if line else '' for line in value.split('\n'))


def join_blocks(parts):
    return '\n\n'.join(s for s in parts if s)


class Renderer:
    def __init__(self, url, urls):
        self.url, self.urls = url, urls
        self.warnings = []
        self.marker = f'VAULT-BRAIN-HEADING-{uuid4().hex}-'
        self.marked_ids = []
        self.in_heading = False
        self.fragments = None
        self.references = []

    def render(self, node, skip_header):
        self.marked_ids = []
        self.references = []
        body = self.body(node, skip_header)
        ids = {}
        pattern = re.compile(re.escape(self.marker) + r'(\d+);')
        lines = []
        for line_no, line in enumerate(body.split('\n')):
            markers = list(pattern.finditer(line))
            if len(markers) > 1:
                raise ValueError('multiple HTML heading candidates in one Markdown line')
            if markers:
                ids[line_no] = self.marked_ids[int(markers[0][1])]
            lines.append(pattern.sub('', line))
        return '\n'.join(lines), ids

    def warn(self, code):
        self.warnings.append(code)

    def link(self, node, label):
        href = node.attrs.get('href')
        if not href or any(ord(c) < 32 for c in href):
            return label
        try:
            url = urljoin(self.url, href)
            p = urlsplit(url)
            if p.scheme not in ('https', 'http') or not p.hostname or p.username is not None:
                return label
            _ = p.port  # Reject malformed ports as well as malformed hosts.
            target, anchor = urldefrag(url)
            target = canonical_url(target)
        except ValueError:
            return label
        if target.endswith('/'):
            indexes = [target + name for name in ('index.html', 'index.htm') if target + name in self.urls]
            if len(indexes) == 1:
                target = indexes[0]
        if target in self.urls:
            page = f'Pages/{slug(target)}'
            matched = None
            if anchor and self.fragments is not None:
                if re.search(r'%(?![a-fA-F0-9]{2})', anchor):
                    status = 'invalid_fragment'
                else:
                    try:
                        fragment = unquote_to_bytes(anchor).decode('utf-8')
                        status, matched = self.fragments[target].get(fragment, ('missing_fragment', None))
                    except UnicodeDecodeError:
                        status = 'invalid_fragment'
                if self.in_heading and matched:
                    status, matched = 'unsupported_link_context', None
                self.references.append(dict(source_url=self.url, original_url=url, target_url=target,
                                            status=status, section_id=matched and matched['section_id']))
            destination = '#' + matched['anchor'] if matched else ''
            return f'[[{page}{destination}|{label}]]'
        if anchor and self.fragments is not None and is_local_page(target, self.base):
            self.references.append(dict(source_url=self.url, original_url=url, target_url=target,
                                        status='missing_page', section_id=None))
        # No external resource is opened. Escape Markdown delimiters without losing URL query semantics.
        safe_url = quote(url, safe=":/?#@!$&'*+,;=%-._~")
        return f'[{label}]({safe_url})' if label else f'<{safe_url}>'

    def inline(self, item):
        if isinstance(item, str):
            return text_content(item)
        if excluded(item):
            return ''
        if item.tag == 'br':
            return ' '
        if item.tag == 'code':
            value = re.sub(r'\s+', ' ', raw_text(item))
            if not value.strip():
                return ''
            mark = chr(96) * max([1, *(len(m) + 1 for m in re.findall(r'\x60+', value))])
            pad = ' ' if value.startswith(chr(96)) or value.endswith(chr(96)) or value != value.strip() else ''
            return mark + pad + value + pad + mark
        content = ''.join(self.inline(child) for child in item.children)
        if item.tag == 'a':
            return self.link(item, content)
        if item.tag in ('strong', 'b', 'em', 'i') and content.strip():
            mark = '**' if item.tag in ('strong', 'b') else '*'
            return mark + content.strip() + mark
        return content

    def body(self, node, skip_header=False):
        parts, inline = [], []
        for child in node.children:
            if isinstance(child, Element) and (excluded(child) or (skip_header and child.tag == 'header')):
                continue
            if isinstance(child, Element) and (child.tag in BLOCK or child.tag == 'header'):
                parts.append(''.join(inline).strip())
                inline.clear()
                parts.append(self.block(child))
            else:
                inline.append(self.inline(child))
        parts.append(''.join(inline).strip())
        return join_blocks(parts)

    def block(self, node):
        tag = node.tag
        if re.fullmatch(r'h[1-6]', tag):
            self.in_heading = True
            try:
                label = ''.join(self.inline(child) for child in node.children).strip()
            finally:
                self.in_heading = False
            if not label:
                return ''
            fragment = node.attrs.get('id')
            marker = ''
            if fragment:
                marker = f'{self.marker}{len(self.marked_ids)};'
                self.marked_ids.append(fragment)
            return '#' * int(tag[1]) + ' ' + label + marker
        if tag == 'pre':
            value = raw_text(node).replace('\r\n', '\n').replace('\r', '\n')
            if not value:
                return ''
            code = next((child for child in node.children if isinstance(child, Element) and child.tag == 'code'), None)
            language = ''
            for item in (code, node):
                if item:
                    classes = (item.attrs.get('class') or '').split()
                    match = next((m for c in classes if (m := re.fullmatch(
                        r'(?:language|lang)-([A-Za-z0-9_+.-]+)', c))), None)
                    candidate = match[1] if match else (item.attrs.get('data-language') or item.attrs.get('data-lang') or '')
                    if re.fullmatch(r'[A-Za-z0-9_+.-]+', candidate):
                        language = candidate
                        break
            fence = '~' * max([3, *(len(m) + 1 for m in re.findall('~+', value))])
            return fence + language + '\n' + value + ('' if value.endswith('\n') else '\n') + fence
        if tag in ('ol', 'ul'):
            return self.list(node)
        if tag == 'table':
            return self.table(node)
        if tag == 'dl':
            return join_blocks(
                self.body(item) for item in node.children
                if isinstance(item, Element) and item.tag in ('dt', 'dd') and not excluded(item)
            )
        role = node.attrs.get('role')
        classes = (node.attrs.get('class') or '').lower().split()
        if tag in ('aside', 'blockquote') or role in ('alert', 'note') or 'warning' in classes:
            value = self.body(node)
            if not value:
                return ''
            label = 'Warning' if 'warning' in classes else 'Alert' if role == 'alert' else ''
            if label and not re.match(r'^\**' + label + r'\b', value, re.IGNORECASE):
                value = '**' + label + ':** ' + value
            return line_prefix(value, '> ')
        if tag == 'hr':
            return '***'
        return self.body(node)

    def list(self, node):
        ordered = node.tag == 'ol'
        items = [child for child in node.children
                 if isinstance(child, Element) and child.tag == 'li' and not excluded(child)]
        if (ordered and ('reversed' in node.attrs or any('value' in item.attrs for item in items))):
            self.warn('unsupported-list-numbering')
            return join_blocks((f'> Ordered numbering requires review: <{self.url}>',
                                *(self.body(item) for item in items)))
        number = 1
        if ordered and 'start' in node.attrs:
            raw = node.attrs['start'] or ''
            if not re.fullmatch(r'[0-9]{1,9}', raw) or int(raw) + len(items) > 1_000_000_000:
                self.warn('unsupported-list-numbering')
                return join_blocks((f'> Ordered numbering requires review: <{self.url}>',
                                    *(self.body(item) for item in items)))
            number = int(raw)
        out = []
        for item in items:
            marker = f'{number}. ' if ordered else '- '
            first, split, rest = self.body(item).partition('\n')
            value = marker + first
            if split:
                value += '\n' + line_prefix(rest, ' ' * len(marker))
            out.append(value.rstrip())
            number += 1
        return join_blocks(out)

    def table(self, node):
        descendants = list(elements(node))
        rows = [[x for x in row.children if isinstance(x, Element) and x.tag in ('th', 'td')
                 and not excluded(x)] for row in descendants if row.tag == 'tr']
        merged = any(cell.attrs.get(attr, '1') != '1' for row in rows for cell in row
                     for attr in ('rowspan', 'colspan'))
        simple = (rows and rows[0] and all(c.tag == 'th' for c in rows[0])
                  and all(len(row) == len(rows[0]) for row in rows)
                  and all(c.tag == 'td' for row in rows[1:] for c in row)
                  and not any(x.tag in BLOCK or x.tag == 'br' for row in rows for cell in row
                              for x in elements(cell))
                  and not any(x.tag == 'table' for x in descendants))
        if merged or not simple:
            self.warn('merged-table' if merged else 'unsupported-table')
            return f'> Table requires review; see the original table at <{self.url}>.'
        caption = next((self.body(x) for x in descendants if x.tag == 'caption'), '')
        def render_row(row):
            cells = (''.join(self.inline(x) for x in cell.children).strip().replace('|', r'\|')
                     for cell in row)
            return '| ' + ' | '.join(cells) + ' |'
        return join_blocks((caption, '\n'.join((render_row(rows[0]),
                            '| ' + ' | '.join('---' for _ in rows[0]) + ' |',
                            *(render_row(row) for row in rows[1:])))))


CONVERTER = 'vault-brain-html/2'


def walk_all(node):
    yield node
    for item in node.children:
        if isinstance(item, Element):
            yield from walk_all(item)


def is_local_page(url, base):
    target, source = urlsplit(url), urlsplit(base)
    return ((target.scheme, target.netloc) == (source.scheme, source.netloc)
            and target.path.startswith(source.path))


def prepare(source, url, urls, fallback_title, base):
    doc = Document(source).root
    selected, selection = select_body(doc)
    renderer = Renderer(url, urls)
    renderer.base = base
    if selection == 'body-fallback':
        renderer.warn('no-semantic-body')
    if not raw_text(selected).strip():
        raise ValueError('empty extraction: documentation body has no readable text')
    body, ids = renderer.render(selected, selection == 'body-fallback')
    if not body:
        raise ValueError('empty extraction: documentation body has no readable blocks')
    heading = next((node for node in elements(selected) if node.tag == 'h1'), None)
    title = re.sub(r'\s+', ' ', raw_text(heading)).strip() if heading else fallback_title
    all_ids = {}
    for node in walk_all(doc):
        fragment = node.attrs.get('id')
        if fragment:
            all_ids[fragment] = all_ids.get(fragment, 0) + 1
    return dict(selected=selected, renderer=renderer, body=body, ids=ids,
                selection=selection, title=title or fallback_title, all_ids=all_ids)


def runtime_inventory(bodies):
    repo = Path(__file__).resolve().parent.parent
    command = ['node', '--import', 'tsx', str(repo / 'scripts/import-heading-inventory.mjs')]
    try:
        result = subprocess.run(command, input=json.dumps(bodies), stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, cwd=repo, encoding='utf-8',
                                timeout=120, check=True)
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError('runtime heading parser unavailable: run npm ci with supported Node.js') from error
    return json.loads(result.stdout)


def resolve_fragments(url, document, headings):
    result = {key: ('ambiguous_fragment' if count > 1 else 'unsupported_target', None)
              for key, count in document['all_ids'].items()}
    used = {}
    for row in headings:
        anchor = row['anchor']
        used[anchor] = used.get(anchor, 0) + 1
    for row in headings:
        anchor, fragment = row['anchor'], document['ids'].get(row['line'])
        if not fragment or result[fragment][0] == 'ambiguous_fragment':
            continue
        if not anchor:
            continue
        if used[anchor] != 1:
            result[fragment] = ('ambiguous_runtime_anchor', None)
            continue
        result[fragment] = ('resolved', dict(anchor=anchor, fragment=fragment,
                                             heading=row['heading'],
                                             section_id=f'{slug(url)}#{anchor}'))
    return result


def build(source, dest, base, version):
    parsed = urlsplit(base)
    if (parsed.scheme not in ('http', 'https') or not parsed.hostname or
            parsed.username is not None or parsed.query or parsed.fragment or
            not base.endswith('/')):
        raise ValueError('Use an HTTP(S) base URL ending in / without credentials or query')
    if dest.exists() or dest.is_symlink():
        raise FileExistsError('Choose a new snapshot path')
    def abort(error):
        raise error

    pages = {}
    for folder, dirs, files in os.walk(source, onerror=abort):
        dirs[:] = [d for d in dirs if not d.startswith('.') and d not in ('node_modules', 'dist')]
        for name in files:
            path = Path(folder) / name
            if path.suffix.lower() in ('.htm', '.html') and not path.is_symlink():
                pages[canonical_url(urljoin(base, quote(path.relative_to(source).as_posix())))] = path
    if not pages:
        raise ValueError('No HTML pages found')
    manifest = {
        'spec_version': 1,
        'vault': {'name': f'HTML snapshot {version}', 'source': base},
        'links': {'id_field': 'slug', 'style': 'wikilink', 'resolution': 'path'},
        'taxonomy': {'folders': {'Pages/': 'page'}},
        'frontmatter': {'all': ['type', 'title', 'slug'], 'by_type': {
            'page': ['source_url', 'source_version', 'source_sha256']}},
        'retrieval': {'chunk': 'by-heading'},
    }
    dest.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dest.parent) as stage:
        root = Path(stage) / 'snapshot'
        root.mkdir(mode=0o700)
        (root / 'Pages').mkdir()
        (root / '.brain/source-html').mkdir(mode=0o700, parents=True)
        (root / '.gitignore').write_bytes(
            b'# Retained input and source paths require intentional review before publishing.\n'
            b'/.brain/source-html/\n/.brain/import-provenance.json\n/.brain/import-fragments.json\n')
        receipts = []
        with (root / '.brain/manifest.yaml').open('x', encoding='utf8', newline='\n') as out:
            out.write(json.dumps(manifest, indent=2))
        documents = {}
        for url, path in sorted(pages.items()):
            data = path.read_bytes()
            try:
                documents[url] = prepare(data.decode('utf-8-sig'), url, pages, path.stem, base) | {'raw': data}
            except (ValueError, RecursionError) as error:
                raise ValueError(f'{url}: {error}') from error
        first = runtime_inventory([document['body'] for document in documents.values()])
        fragments = {url: resolve_fragments(url, document, rows)
                     for (url, document), rows in zip(documents.items(), first, strict=True)}
        mappings, references = {}, []
        for url, document in documents.items():
            renderer = document['renderer']
            renderer.fragments = fragments
            renderer.warnings = (['no-semantic-body'] if document['selection'] == 'body-fallback' else [])
            body, ids = renderer.render(document['selected'], document['selection'] == 'body-fallback')
            if document['ids'] != ids:
                raise ValueError('internal error: section lines changed during fragment rewriting')
            document['final'] = body
            references.extend(renderer.references)
        final = runtime_inventory([document['final'] for document in documents.values()])
        if first != final:
            raise ValueError('runtime heading anchors changed during fragment rewriting')
        for url, document in documents.items():
            data, body = document['raw'], document['final']
            title, selection = document['title'], document['selection']
            warnings = list(dict.fromkeys(document['renderer'].warnings))
            identifier = slug(url)
            raw_path = f'.brain/source-html/{identifier}.html'
            note_path = f'Pages/{identifier}.md'
            raw_hash = hashlib.sha256(data).hexdigest()
            sections = [entry for status, entry in fragments[url].values() if status == 'resolved']
            section_hash = hashlib.sha256(json.dumps(sections, separators=(',', ':'),
                                                     ensure_ascii=False).encode('utf-8')).hexdigest()
            metadata = dict(type='page', title=title, slug=identifier,
                            source_url=url, source_version=version, source_sha256=raw_hash)
            if sections:
                metadata['source_sections_sha256'] = section_hash
            front = ''.join(f'{k}: {json.dumps(v, ensure_ascii=False)}\n' for k, v in metadata.items())
            output = f'---\n{front}---\n\n{body}\n'.encode('utf-8')
            (root / raw_path).write_bytes(data)
            (root / note_path).write_bytes(output)
            mappings[note_path] = dict(source_url=url, note_sha256=hashlib.sha256(output).hexdigest(),
                                       sections=sections)
            receipts.append(dict(source_url=url, source_version=version, raw_path=raw_path,
                                 raw_sha256=raw_hash, note_path=note_path,
                                 note_sha256=hashlib.sha256(output).hexdigest(),
                                 selection=selection, warnings=warnings))
        receipt = dict(schema=1, converter=CONVERTER, base_url=base, source_version=version,
                       settings=dict(selection='unique article in unique main; else unique main; else body fallback',
                                     output='markdown', external_links='http(s), never fetched',
                                     merged_tables='source reference with warning',
                                     source_encoding='utf-8-sig'),
                       documents=receipts)
        (root / '.brain/import-provenance.json').write_bytes(
            (json.dumps(receipt, indent=2, ensure_ascii=False) + '\n').encode('utf-8'))
        (root / '.brain/import-fragments.json').write_bytes(
            (json.dumps(dict(schema=1, documents=mappings, references=references), indent=2,
                        ensure_ascii=False) + '\n').encode('utf-8'))
        root.rename(dest)
        for document in receipts:
            for warning in document['warnings']:
                print(f"warning: {document['source_url']}: {warning}", file=sys.stderr)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('source', type=Path)
    cli.add_argument('dest', type=Path)
    cli.add_argument('--base', required=True)
    cli.add_argument('--version', required=True)
    try:
        build(**vars(cli.parse_args()))
    except (OSError, ValueError) as error:
        cli.exit(1, f'import failed: {error}\n')
