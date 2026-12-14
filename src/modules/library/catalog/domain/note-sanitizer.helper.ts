const SAFE_WEB_URL_RE = /^https?:\/\/[^\s<>"']+$/i;
const SAFE_MD_LINK_RE =
  /^(?:https?:\/\/|mailto:|flux:\/\/|zotero:\/\/|\/(?!\/)|#)/i;
const DANGEROUS_TAG_RE =
  /\b(?:script|iframe|object|embed|svg|style|link|meta|img|video|audio|form|input|base|textarea|select|button)\b|on[a-z]+\s*=|javascript:|vbscript:|data:/i;

export function isSafeHttpBaseUrl(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  return SAFE_WEB_URL_RE.test(raw.trim());
}

/**
 * Protects valid Markdown syntax (fenced code, inline code, autolinks, non-HTML `<`
 * comparisons, and generic type syntax like `Array<number>`) from HTML DOMParser
 * stripping, runs the HTML purifier on any remaining HTML markup, and restores tokens.
 */
export function sanitizeMarkdownNoteWithPurifier(
  content: string,
  purifyFn: (raw: string) => string,
): string {
  const tokens: string[] = [];
  const stash = (raw: string): string => {
    const idx = tokens.length;
    tokens.push(raw);
    return `\uE000MDTOK${idx}\uE001`;
  };

  let working = content.replace(/[\uE000\uE001]/g, '');

  // 1. Protect fenced code blocks (``` or ~~~)
  working = working.replace(
    /(^|\n)([ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?\n[ \t]*(?:```|~~~)[ \t]*)(?=\n|$)/g,
    (_m, lead: string, block: string) => `${lead}${stash(block)}`,
  );

  // 2. Protect inline code spans
  working = working.replace(/`[^`\n]+`/g, (span) => stash(span));

  // 3. Protect Markdown autolinks (<https://...>, <http://...>, <mailto:...>)
  working = working.replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, (full) =>
    stash(full),
  );

  // 4. Strip unsafe URI schemes from Markdown links `[text](javascript:...)`
  working = working.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (full, label: string, href: string) =>
      SAFE_MD_LINK_RE.test(href.trim()) ? full : label,
  );

  // 5. Protect non-HTML generic brackets like `Array<number>` or `Map<string, number>`
  working = working.replace(
    /([A-Za-z0-9_])<([A-Za-z0-9_,\s[\]|&?]+)>/g,
    (full, prefix: string, inner: string) =>
      DANGEROUS_TAG_RE.test(inner) ? full : `${prefix}${stash(`<${inner}>`)}`,
  );

  // 6. Protect standalone `<` comparisons (followed by space, digit, `=`, etc.)
  working = working.replace(/<(?=[\s0-9=<>])/g, () => stash('<'));

  // 7. Protect literal ampersands not starting an HTML character entity
  working = working.replace(/&(?![a-zA-Z0-9#]{2,10};)/g, () => stash('&'));

  let sanitized = purifyFn(working);

  // Restore blockquotes (`> `) and any stashed Markdown tokens
  sanitized = sanitized
    .replace(/^(\s*)(?:&gt;)+/gm, (match, ws: string) => {
      const count = (match.match(/&gt;/g) || []).length;
      return `${ws}${'>'.repeat(count)}`;
    })
    .replace(/\uE000MDTOK(\d+)\uE001/g, (_m, idxStr: string) => {
      return tokens[Number(idxStr)] ?? '';
    });

  // Restore literal `>` after comparisons or non-HTML contexts if stashed `<` was present
  if (tokens.some((t) => t === '<' || t.startsWith('<'))) {
    sanitized = sanitized.replace(/&gt;/g, '>');
  }

  return sanitized.trim();
}
