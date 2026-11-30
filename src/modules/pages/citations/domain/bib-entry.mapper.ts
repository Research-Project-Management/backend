import { BibEntry } from './bib-entry.domain';
import {
  formatBibtexName,
  sanitizeCitationKey,
  stripCombiningDiacritics,
} from './bibtex-formatter.domain';
import { InvalidBibtexException } from './citations.errors';
import { AuthorListVo } from './value-objects.domain';
import type { StructuredCitationEntryInput } from '../types/citations.types';

// ─── Structured Input Mapper ──────────────────────────────────────────────────

export type { StructuredCitationEntryInput };

const STANDARD_BIBTEX_TYPES = new Set([
  'article',
  'book',
  'booklet',
  'conference',
  'inbook',
  'incollection',
  'inproceedings',
  'manual',
  'mastersthesis',
  'misc',
  'phdthesis',
  'proceedings',
  'techreport',
  'unpublished',
  'online',
  'software',
  'dataset',
]);

const TITLE_STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'of',
  'in',
  'on',
  'at',
  'to',
  'for',
  'with',
  'from',
  'by',
  'about',
  'into',
  'over',
  'after',
  'under',
  'between',
  'and',
  'or',
  'towards',
  'toward',
]);

function normalizeAlphaNumLower(raw: string): string {
  return stripCombiningDiacritics(
    raw
      .replace(/\\[a-zA-Z]+\b/g, ' ')
      .replace(/[{}\\]/g, '')
      .replace(/[\u0111\u0110]/g, 'd'),
  )
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export function generateCanonicalAcademicCitekey(fields: {
  author?: string;
  year?: string;
  title?: string;
}): string {
  let authorToken = '';
  if (fields.author) {
    const parsedAuthors = AuthorListVo.parseAuthors(fields.author);
    if (parsedAuthors.length > 0) {
      const primary = parsedAuthors[0].lastName || parsedAuthors[0].fullName;
      const firstPart = primary.trim().split(/\s+/)[0] || primary;
      authorToken = normalizeAlphaNumLower(firstPart);
    }
  }

  const yearMatch = fields.year ? /(\d{4})/.exec(fields.year) : null;
  const yearToken = yearMatch ? yearMatch[1] : '';

  let titleToken = '';
  if (fields.title) {
    const cleanTitle = stripCombiningDiacritics(
      fields.title
        .replace(/\\[a-zA-Z]+\b/g, ' ')
        .replace(/[{}]/g, '')
        .replace(/[\u0111\u0110]/g, 'd'),
    );
    const words = cleanTitle
      .split(/[^A-Za-z0-9]+/)
      .map((w) => w.toLowerCase())
      .filter((w) => w.length > 0);
    const significant = words.find(
      (w) => w.length >= 2 && !TITLE_STOPWORDS.has(w),
    );
    titleToken = significant ?? words[0] ?? '';
  }

  return sanitizeCitationKey(`${authorToken}${yearToken}${titleToken}`);
}

function normalizeBibtexEntryType(rawInput: string): string {
  const raw = rawInput.trim().toLowerCase();
  if (!raw) return 'article';
  if (STANDARD_BIBTEX_TYPES.has(raw)) return raw;
  if (raw === 'journalarticle' || raw === 'journal-article') return 'article';
  if (raw === 'booksection' || raw === 'book-chapter' || raw === 'chapter') {
    return 'incollection';
  }
  if (raw.includes('inbook')) return 'inbook';
  if (raw.includes('incollection')) return 'incollection';
  if (
    raw === 'conferencepaper' ||
    raw === 'proceedings-article' ||
    raw.includes('conf') ||
    raw.includes('proc')
  ) {
    return 'inproceedings';
  }
  if (raw.includes('master')) return 'mastersthesis';
  if (raw.includes('thesis') || raw.includes('dissertation')) {
    return 'phdthesis';
  }
  if (raw.includes('report')) return 'techreport';
  if (raw.includes('book') || raw === 'monograph') return 'book';
  if (
    raw === 'webpage' ||
    raw === 'website' ||
    raw === 'preprint' ||
    raw === 'blogpost'
  ) {
    return 'misc';
  }
  return 'misc';
}

/**
 * Converts a structured item or BibEntry payload into a domain `BibEntry`,
 * generating canonical `authorLastName + year + firstSignificantTitleWord`
 * academic citekeys (e.g. `vaswani2017attention`) when an explicit key is omitted.
 */
export function buildBibEntryFromInput(
  input: StructuredCitationEntryInput,
): BibEntry {
  const rawBib = (input.rawBibtex || input.raw || '').trim();
  const isRawLatex = rawBib.startsWith('@');

  const rawType = (input.entryType || input.type || input.itemType || 'article')
    .toString()
    .toLowerCase();
  const entryType = normalizeBibtexEntryType(rawType);

  const fields: Record<string, string> = { ...(input.fields || {}) };

  if (input.title && !fields.title) {
    fields.title = String(input.title);
  }

  if (!fields.author) {
    if (Array.isArray(input.authors) && input.authors.length > 0) {
      fields.author = input.authors.filter(Boolean).join(' and ');
    } else if (typeof input.author === 'string' && input.author.trim()) {
      fields.author = input.author.trim();
    } else if (
      Array.isArray(input.contributors) &&
      input.contributors.length > 0
    ) {
      const names = input.contributors
        .map((c) => {
          if (c.literal) return `{${c.literal}}`;
          if (c.name || c.fullName) return (c.name || c.fullName || '').trim();
          return formatBibtexName(
            {
              lastName: c.lastName,
              firstName: c.firstName,
              fieldMode: c.fieldMode,
            },
            { escape: isRawLatex },
          );
        })
        .filter(Boolean);
      if (names.length > 0) {
        fields.author = names.join(' and ');
      }
    }
  }

  const journalVal = input.journal || input.publicationTitle;
  if (journalVal && !fields.journal && !fields.booktitle) {
    if (entryType === 'inproceedings') {
      fields.booktitle = String(journalVal);
    } else {
      fields.journal = String(journalVal);
    }
  }
  if (input.booktitle && !fields.booktitle) {
    fields.booktitle = String(input.booktitle);
  }
  if (input.publisher && !fields.publisher) {
    fields.publisher = String(input.publisher);
  }

  const yearVal =
    input.year ??
    (typeof input.date === 'string' && input.date.length >= 4
      ? input.date.slice(0, 4)
      : undefined);
  if (
    yearVal !== undefined &&
    yearVal !== null &&
    String(yearVal).trim() &&
    !fields.year
  ) {
    fields.year = String(yearVal).trim();
  }

  if (input.volume && !fields.volume) fields.volume = String(input.volume);
  if ((input.number || input.issue) && !fields.number) {
    fields.number = String(input.number || input.issue);
  }
  if (input.pages && !fields.pages) fields.pages = String(input.pages);
  if (input.doi && !fields.doi) fields.doi = String(input.doi);
  if (input.url && !fields.url) fields.url = String(input.url);

  const abstractVal = input.abstract || input.abstractNote;
  if (abstractVal && !fields.abstract) {
    fields.abstract = String(abstractVal).replace(/\s+/g, ' ').trim();
  }

  const explicitKey = input.key || input.citationKey;
  const canonicalGenerated = !explicitKey
    ? generateCanonicalAcademicCitekey({
        author: fields.author,
        year: fields.year,
        title: fields.title,
      })
    : '';

  const rawKey =
    explicitKey || canonicalGenerated || input.id || 'reference';
  const cleanKey = sanitizeCitationKey(String(rawKey)) || 'reference';
  const isGeneratedKey = !explicitKey && Boolean(canonicalGenerated || !input.id);

  if (!cleanKey) {
    throw new InvalidBibtexException('Citation key cannot be empty');
  }

  return new BibEntry({
    id: input.id,
    key: cleanKey,
    entryType,
    fields,
    rawBibtex: isRawLatex ? rawBib : undefined,
    valueFormat: isRawLatex ? 'latex' : 'plain',
    isGeneratedKey,
  });
}
