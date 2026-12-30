// The official gh manual uses h2 for its command title and h3 for its own sections.
export function importCliManual(html) {
  const article = html.match(/<main\b[^>]*>([\s\S]*?)<h3 id="see-also"/)?.[1];
  if (!article) throw new Error('CLI manual structure changed');
  const entities = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#34;': '"' };
  const plain = (s) => s.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|#39|#34);/g, (e) => entities[e]);
  const headings = [];
  const body = article.split(/(<pre\b[^>]*>[\s\S]*?<\/pre>)/gi).map((fragment, i) => {
    if (i % 2) {
      const code = plain(fragment).trimEnd();
      // Indentation keeps command comments from becoming chunks in the heading parser.
      return '\n\n' + code.split('\n').map((line) => '    ' + line).join('\n') + '\n\n';
    }
    return fragment.split(/(<h[23]\b[^>]*>[\s\S]*?<\/h[23]>)/gi).map((part, j) => {
      if (!(j % 2)) return plain(part);
      const heading = plain(part).trim();
      headings.push(heading);
      return '\n\n' + (part[2] === '2' ? '# ' : '## ') + heading + '\n\n';
    }).join('');
  }).join('').trim();
  const options = body.split('\n## Options\n')[1]?.split('\n## Examples\n')[0];
  if (headings.join('|') !== 'gh project item-edit|Options|Examples' || !options?.includes('--single-select-option-id')) {
    throw new Error('CLI manual structure changed');
  }
  return body;
}
