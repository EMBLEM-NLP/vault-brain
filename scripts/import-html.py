"""Build a fresh Markdown snapshot from authorized UTF-8 HTML. No network access.

python3 scripts/import-html.py source/ snapshot-1 --base https://example.org/docs/ --version 1
npm run index -- snapshot-1

Use a new output path for each import. Compare snapshots before switching vaults.
Only static headings, paragraphs, lists and links to known pages are mapped.
Directory links resolve when the snapshot has a single index.html or index.htm.
Fragments preserve source identifiers, which may differ from Markdown anchors.
"""
import argparse
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import quote, quote_from_bytes, unquote_to_bytes, urldefrag, urljoin, urlsplit, urlunsplit


def slug(url):
    return 'page_' + hashlib.sha256(url.encode()).hexdigest()[:24]


def canonical_url(url):
    """Normalize path escapes without turning an encoded slash into a separator."""
    parts = urlsplit(url)
    path = '/'.join(quote_from_bytes(unquote_to_bytes(segment), safe='')
                    for segment in parts.path.split('/'))
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, parts.fragment))


class Page(HTMLParser):
    def __init__(self, url, urls):
        super().__init__()
        self.url = url
        self.urls = urls
        self.parts = []
        self.hidden = 0
        self.heading = False
        self.title = []
        self.link = False
        self.list_depth = 0
        self.start_of_line = True
        self.empty_item = False

    def emit(self, text):
        if self.start_of_line or self.empty_item:
            text = text.lstrip()
            if not text:
                return
            if self.start_of_line:
                self.parts.append('  ' * self.list_depth)
        self.parts.append(text)
        self.start_of_line = False
        self.empty_item = False

    def block_break(self):
        if not self.empty_item:
            self.parts.append('\n\n')
            self.start_of_line = True

    def handle_starttag(self, tag, attrs):
        if tag in ('head', 'script', 'style', 'template'):
            self.hidden += 1
        elif not self.hidden:
            if re.fullmatch('h[1-6]', tag):
                self.heading = tag == 'h1' and not self.title
                self.block_break()
                self.emit('#' * int(tag[1]) + ' ')
            elif tag in ('p', 'br', 'div', 'section'):
                self.block_break()
            elif tag in ('ul', 'ol'):
                self.block_break()
                self.list_depth += 1
            elif tag == 'li':
                self.parts.append('\n' + '  ' * max(0, self.list_depth - 1) + '- ')
                self.start_of_line = False
                self.empty_item = True
            elif tag == 'a':
                href = dict(attrs).get('href')
                if href:
                    try:
                        target, anchor = urldefrag(urljoin(self.url, href))
                        target = canonical_url(target)
                    except ValueError:
                        # Malformed source links are retained as text, never followed.
                        return
                    if target.endswith('/'):
                        indexes = [target + name for name in ('index.html', 'index.htm')
                                   if target + name in self.urls]
                        if len(indexes) == 1:
                            target = indexes[0]
                    if target in self.urls:
                        fragment = '#' + quote(anchor, safe='%-') if anchor else ''
                        self.emit(f'[[Pages/{slug(target)}{fragment}|')
                        self.link = True

    def handle_endtag(self, tag):
        if tag in ('head', 'script', 'style', 'template'):
            self.hidden = max(0, self.hidden - 1)
        elif not self.hidden:
            if re.fullmatch('h[1-6]', tag):
                self.heading = False
                self.block_break()
            elif tag == 'a' and self.link:
                self.emit(']]')
                self.link = False
            elif tag in ('p', 'div', 'section'):
                self.block_break()
            elif tag in ('ul', 'ol'):
                self.list_depth = max(0, self.list_depth - 1)
                self.block_break()
            elif tag == 'li':
                self.empty_item = False

    def handle_data(self, text):
        if self.hidden:
            return
        text = re.sub(r'\s+', ' ', text)
        if self.heading:
            self.title.append(text)
        text = re.sub(r'[\\`*_<>#+\-.=~)]', lambda match: '\\' + match[0], text)
        text = (text.replace('&', '&amp;').replace('[', '&#91;').replace(']', '&#93;')
                .replace('|', '&#124;'))
        self.emit(text)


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
        (root / 'Pages').mkdir(parents=True)
        (root / '.brain').mkdir()
        with (root / '.brain/manifest.yaml').open('x', encoding='utf8', newline='\n') as out:
            out.write(json.dumps(manifest, indent=2))
        for url, path in sorted(pages.items()):
            data = path.read_bytes()
            parser = Page(url, pages)
            parser.feed(data.decode('utf-8-sig'))
            parser.close()
            metadata = dict(type='page', title=''.join(parser.title).strip() or path.stem,
                            slug=slug(url), source_url=url, source_version=version,
                            source_sha256=hashlib.sha256(data).hexdigest())
            front = ''.join(f'{k}: {json.dumps(v, ensure_ascii=False)}\n' for k, v in metadata.items())
            body = re.sub(r'\n(?: *\n)+', '\n\n', ''.join(parser.parts).strip())
            with (root / 'Pages' / (slug(url) + '.md')).open('x', encoding='utf8', newline='\n') as out:
                out.write(f'---\n{front}---\n\n{body}\n')
        root.rename(dest)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('source', type=Path)
    cli.add_argument('dest', type=Path)
    cli.add_argument('--base', required=True)
    cli.add_argument('--version', required=True)
    build(**vars(cli.parse_args()))
