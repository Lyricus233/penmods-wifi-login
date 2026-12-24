// SPDX-License-Identifier: GPL-3.0-only
function decodeAttribute(text) {
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  return text.replace(/&(amp|quot|apos|lt|gt|#\d{1,7}|#x[\da-f]{1,6});/gi, (original, entity) => {
    const key = entity.toLowerCase();
    if (key[0] !== '#') return entities[key];
    const code = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : original;
  });
}

export function* portalElements(html) {
  const tags = /<!--[\s\S]*?-->|<(form|input|script|img)\b(?:"[^"]*"|'[^']*'|[^"'<>])*>/gi;
  let match;
  while ((match = tags.exec(html))) {
    const [tag, name] = match;
    if (!name) continue;
    const attrs = Object.create(null);
    for (const [, key, doubleQuoted, singleQuoted, raw] of tag.matchAll(/\s+([a-z][\w:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gi)) {
      attrs[key.toLowerCase()] = decodeAttribute(doubleQuoted ?? singleQuoted ?? raw ?? '');
    }
    yield { name: name.toLowerCase(), attrs };
    if (name.toLowerCase() === 'script') {
      const end = /<\/script\s*>/gi;
      end.lastIndex = tags.lastIndex;
      if (!end.test(html)) return;
      tags.lastIndex = end.lastIndex;
    }
  }
}
