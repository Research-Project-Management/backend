const MAX_READER_TABS = 8;
const MAX_VISIBLE_PAGES = 4;
const MAX_PREEXTRACTED_PAGES = 64;
const MAX_HIGHLIGHTS = 10;
const MAX_PAGE_CHARS = 3_500;
const MAX_HIGHLIGHT_CHARS = 600;
const MAX_TOTAL_READER_CHARS = 24_000;

function toPlainObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = entry;
  }
  return out;
}

function readCleanStr(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function readPositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const n = Math.floor(value);
  return n >= 1 ? n : undefined;
}

interface SanitizedPageEntry {
  page?: number;
  section?: string;
  text: string;
}

function sanitizePageList(
  rawList: unknown,
  maxItems: number,
  budget: { remaining: number },
): SanitizedPageEntry[] {
  if (!Array.isArray(rawList) || budget.remaining <= 0) return [];
  const out: SanitizedPageEntry[] = [];
  for (const rawItem of rawList) {
    if (out.length >= maxItems || budget.remaining <= 0) break;
    const item = toPlainObject(rawItem);
    if (!item) continue;
    const cap = Math.min(MAX_PAGE_CHARS, budget.remaining);
    const text = readCleanStr(item.text, cap);
    if (!text) continue;
    budget.remaining -= text.length;
    const page = readPositiveInt(item.page ?? item.pageNumber);
    const section = readCleanStr(item.section, 160);
    out.push({
      ...(page !== undefined ? { page } : {}),
      ...(section ? { section } : {}),
      text,
    });
  }
  return out;
}

function sanitizeHighlights(
  rawList: unknown,
  budget: { remaining: number },
): Array<Record<string, unknown>> {
  if (!Array.isArray(rawList) || budget.remaining <= 0) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const rawItem of rawList) {
    if (out.length >= MAX_HIGHLIGHTS || budget.remaining <= 0) break;
    const item = toPlainObject(rawItem);
    if (!item) continue;
    const text = readCleanStr(
      item.text ?? item.quote,
      Math.min(MAX_HIGHLIGHT_CHARS, budget.remaining),
    );
    if (text) budget.remaining -= text.length;
    const note =
      budget.remaining > 0
        ? readCleanStr(
            item.note ?? item.comment,
            Math.min(MAX_HIGHLIGHT_CHARS, budget.remaining),
          )
        : undefined;
    if (note) budget.remaining -= note.length;
    if (!text && !note) continue;
    const page = readPositiveInt(item.page ?? item.pageNumber);
    const colorLabel = readCleanStr(item.color_label ?? item.label, 80);
    out.push({
      ...(page !== undefined ? { page } : {}),
      ...(colorLabel ? { color_label: colorLabel } : {}),
      ...(text ? { text } : {}),
      ...(note ? { note } : {}),
    });
  }
  return out;
}

export function sanitizeReaderContext(
  raw: unknown,
): Record<string, unknown> | undefined {
  const root = toPlainObject(raw);
  if (!root || !Array.isArray(root.tabs)) return undefined;

  const budget = { remaining: MAX_TOTAL_READER_CHARS };
  const sanitizedTabs: Array<Record<string, unknown>> = [];

  for (const rawTab of root.tabs) {
    if (sanitizedTabs.length >= MAX_READER_TABS || budget.remaining <= 0) break;
    const tab = toPlainObject(rawTab);
    if (!tab) continue;

    const itemId = readCleanStr(tab.item_id ?? tab.paper_id, 128);
    const sourceId = readCleanStr(tab.source_id, 128);
    const fileId = readCleanStr(tab.file_id, 128);
    if (!itemId && !sourceId && !fileId) continue;

    const title = readCleanStr(tab.title, 240);
    const currentPage = readPositiveInt(tab.current_page);
    const totalPages = readPositiveInt(tab.total_pages);
    const ephemeral = tab.ephemeral === true;
    const indexed = tab.indexed === true;

    const visiblePages = sanitizePageList(
      tab.visible_pages,
      MAX_VISIBLE_PAGES,
      budget,
    );
    const highlights = sanitizeHighlights(tab.highlights, budget);
    const includePreExtracted = (ephemeral || !indexed) && budget.remaining > 0;
    const pages = includePreExtracted
      ? sanitizePageList(tab.pages, MAX_PREEXTRACTED_PAGES, budget)
      : [];

    sanitizedTabs.push({
      ...(itemId ? { item_id: itemId } : {}),
      ...(sourceId ? { source_id: sourceId } : {}),
      ...(fileId ? { file_id: fileId } : {}),
      ...(title ? { title } : {}),
      ...(currentPage !== undefined ? { current_page: currentPage } : {}),
      ...(totalPages !== undefined ? { total_pages: totalPages } : {}),
      ...(ephemeral ? { ephemeral: true } : {}),
      ...(visiblePages.length > 0 ? { visible_pages: visiblePages } : {}),
      ...(highlights.length > 0 ? { highlights } : {}),
      ...(pages.length > 0 ? { pages } : {}),
    });
  }

  if (sanitizedTabs.length === 0) return undefined;

  const activePaperId = readCleanStr(root.active_paper_id, 128);
  const activePage = readPositiveInt(root.active_page);
  return {
    ...(activePaperId ? { active_paper_id: activePaperId } : {}),
    ...(activePage !== undefined ? { active_page: activePage } : {}),
    tabs: sanitizedTabs,
  };
}
