// What the page needs to put text it didn't write into HTML: esc() for every stored value, and
// md() for the preview of a Markdown file. Neither needs a browser, so the test imports them too.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// A small Markdown renderer: enough for notes, memory files and briefs.
export function md(src) {
  let text = src.replace(/\r/g, '');
  let front = '';
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) { front = `<div class="fm">${esc(fm[1])}</div>`; text = text.slice(fm[0].length); }
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
    // The text of a link holds no bracket of its own and its address has an end: a file that is
    // one long run of brackets is then read once, not once per bracket.
    .replace(/\[\[([^\][|]+)(?:\|([^\][]+))?\]\]/g, (_, a, b) => `<span class="wl">${b || a}</span>`)
    .replace(/\[([^\][]+)\]\((https?:[^)\s]{1,2000})\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre>${esc(buf.join('\n'))}</pre>`);
      continue;
    }
    // The rest of the line, whatever is in it: a pattern that stops at some characters would try
    // every split of a long line before it gave up.
    const h = line.match(/^(#{1,6})\s+([\s\S]*)$/);
    if (h) { const n = Math.min(4, h[1].length); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^\|/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\|/.test(lines[i])) buf.push(lines[i++]);
      const cells = (l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const body = buf.filter((l) => !/^\|[\s:|-]+\|?$/.test(l));
      out.push(`<table>${body.map((l, r) => `<tr>${cells(l).map((c) => (r === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`)).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const buf = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) buf.push(lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, '').replace(/^\[( |x)\]\s*/i, (m, x) => (x.trim() ? '☑ ' : '☐ ')));
      out.push(`<${ordered ? 'ol' : 'ul'}>${buf.map((b) => `<li>${inline(b)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    // Whatever got here is text. Taking this line first means no line can hold the reader in place.
    const buf = [lines[i++]];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\||>|\s*([-*+]|\d+[.)])\s)/.test(lines[i])) buf.push(lines[i++]);
    out.push(`<p>${inline(buf.join(' '))}</p>`);
  }
  return front + out.join('\n');
}
