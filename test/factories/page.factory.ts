export type PageStatusMock = 'draft' | 'published' | 'archived';
export type PageNodeTypeMock = 'FOLDER' | 'DOC' | 'FILE';

export interface MockPage {
  id: string;
  spaceId: string;
  rootDocId: string | null;
  title: string;
  description: string | null;
  status: PageStatusMock;
  compiler: string;
  texlive: string;
  spellLang: string;
  deletedAt: Date | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MockPageDoc {
  id: string;
  spaceId: string;
  pageId: string;
  content: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MockPageNode {
  id: string;
  spaceId: string;
  pageId: string;
  parentId: string | null;
  type: PageNodeTypeMock;
  name: string;
  path: string;
  depth: number;
  docId: string | null;
  fileId: string | null;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Builds a valid mock Page aggregate root entity (Object Mother Pattern).
 */
export function buildMockPage(overrides: Partial<MockPage> = {}): MockPage {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: overrides.id ?? '01920b92-6666-7666-8666-666666666666',
    spaceId: overrides.spaceId ?? '01920b92-4444-7444-8444-444444444444',
    rootDocId:
      overrides.rootDocId !== undefined
        ? overrides.rootDocId
        : '01920b92-7777-7777-8777-777777777777',
    title: overrides.title ?? 'Conference Manuscript',
    description: overrides.description ?? null,
    status: overrides.status ?? 'draft',
    compiler: overrides.compiler ?? 'pdflatex',
    texlive: overrides.texlive ?? '2025',
    spellLang: overrides.spellLang ?? 'en_US',
    deletedAt: overrides.deletedAt ?? null,
    createdById:
      overrides.createdById ?? '01920b92-1111-7111-8111-111111111111',
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}

/**
 * Builds a valid mock PageDoc entity (Object Mother Pattern).
 */
export function buildMockPageDoc(
  overrides: Partial<MockPageDoc> = {},
): MockPageDoc {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: overrides.id ?? '01920b92-7777-7777-8777-777777777777',
    spaceId: overrides.spaceId ?? '01920b92-4444-7444-8444-444444444444',
    pageId: overrides.pageId ?? '01920b92-6666-7666-8666-666666666666',
    content:
      overrides.content ??
      '\\documentclass{article}\n\\begin{document}\nHello Flux.\n\\end{document}\n',
    version: overrides.version ?? 1,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}

/**
 * Builds a valid mock PageNode VFS tree node (Object Mother Pattern).
 */
export function buildMockPageNode(
  overrides: Partial<MockPageNode> = {},
): MockPageNode {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: overrides.id ?? '01920b92-8888-7888-8888-888888888888',
    spaceId: overrides.spaceId ?? '01920b92-4444-7444-8444-444444444444',
    pageId: overrides.pageId ?? '01920b92-6666-7666-8666-666666666666',
    parentId: overrides.parentId ?? null,
    type: overrides.type ?? 'DOC',
    name: overrides.name ?? 'main.tex',
    path: overrides.path ?? 'main.tex',
    depth: overrides.depth ?? 1,
    docId:
      overrides.docId !== undefined
        ? overrides.docId
        : '01920b92-7777-7777-8777-777777777777',
    fileId: overrides.fileId ?? null,
    sortOrder: overrides.sortOrder ?? 0,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    ...overrides,
  };
}
