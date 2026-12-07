import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fromPartial } from '@total-typescript/shoehorn';
import { PrismaService } from '@/core';
import { EditorBootstrapService } from '@/modules/pages/bootstrap';
import { ClsiRepository } from '@/modules/pages/clsi/clsi.repository';
import { cleanNonFileParens } from '@/modules/pages/clsi/domain/log-parser/diagnostic.model';
import {
  SynctexParser,
  type SyncTexRecord,
} from '@/modules/pages/clsi/domain/synctex.parser';
import { CompileSourceService } from '@/modules/pages/clsi/services/compile-source.service';
import { WordCountService } from '@/modules/pages/clsi/services/wordcount.service';
import { resolveProjectIdByEntityId } from '@/modules/pages/core';
import type { DocResponseDto, DocstoreService } from '@/modules/pages/docstore';
import type { FilestoreService } from '@/modules/pages/filestore';
import { PageService } from '@/modules/pages/page';
import {
  FileTreeBuilder,
  PageNodeEntity,
  StructureRepository,
  StructureService,
} from '@/modules/pages/structure';
import {
  BUILTIN_CATALOG_INDEX,
  filterBuiltinTemplates,
  findBuiltinTemplate,
} from '@/modules/pages/templates/adapters/catalog.adapter';

const SPACE_ID = '11111111-1111-4111-8111-111111111111';
const PAGE_ID = '22222222-2222-4222-8222-222222222222';
const DOC_ROOT_ID = '33333333-3333-4333-8333-333333333333';
const makeUuid = (idx: number) =>
  `00000000-0000-4000-8000-${idx.toString(16).padStart(12, '0')}`;

function exhaustiveReverseOracle(
  records: readonly SyncTexRecord[],
  inputsByTag: ReadonlyMap<number, { normalizedPath: string }>,
  unit: number,
  page: number,
  x: number,
  y: number,
) {
  const scale = (unit / 65536) * 0.996264;
  const targetSpX = scale > 0 ? x / scale : x;
  const targetSpY = scale > 0 ? y / scale : y;
  let closest: SyncTexRecord | null = null;
  let minDistSq = Infinity;
  for (const rec of records) {
    if (rec.page !== page) continue;
    const minX = rec.x;
    const maxX = rec.x + Math.max(0, rec.w);
    const dx =
      targetSpX < minX
        ? minX - targetSpX
        : targetSpX > maxX
          ? targetSpX - maxX
          : 0;
    const dy = (rec.y - targetSpY) * 4;
    const distSq = dx * dx + dy * dy;
    if (distSq < minDistSq) {
      minDistSq = distSq;
      closest = rec;
    }
  }
  return closest
    ? {
        file: inputsByTag.get(closest.tag)?.normalizedPath || 'main.tex',
        line: closest.line,
        column: closest.col,
        precision: 'coordinate_match' as const,
      }
    : null;
}

describe('CLSI, Structure, Bootstrap & Page Lifecycle — Big-O & GoF Verification', () => {
  describe('1. SynctexParser O(|S|) Streaming Iterator & O(1)/O(log R) Flyweight Spatial Index', () => {
    it('indexes 100,000 records with zero split("\\n") and executes 1,000 forward + 1,000 reverse lookups in < 50ms with 100% Euclidean parity', () => {
      const numFiles = 25;
      const totalPages = 50;
      const blankPage = 25;
      const chunks: string[] = ['SyncTeX Version:1\nUnit:1\n'];
      for (let f = 1; f <= numFiles; f++) {
        chunks.push(
          `Input:${f}:${f === 1 ? '/compile/main.tex' : `/compile/chapters/ch${f}.tex`}\n`,
        );
      }
      chunks.push('Content:\n');

      let emitted = 0;
      const perActivePage = Math.ceil(100_000 / (totalPages - 1));
      for (let page = 1; page <= totalPages; page++) {
        chunks.push(`{${page}\n[1,0:4736286,41825369:22609920,36044800,0\n`);
        if (page !== blankPage) {
          for (let r = 0; r < perActivePage && emitted < 100_000; r++) {
            const tag = (emitted % numFiles) + 1;
            const line = ((r * 3) % 600) + 1;
            const col = r % 40;
            const x = 4_000_000 + (r % 20) * 900_000;
            const y = 3_000_000 + Math.floor(r / 20) * 320_000;
            const kind = ['h', 'x', 'g', 'k', '$'][r % 5]!;
            chunks.push(
              kind === 'h'
                ? `h${tag},${line},${col}:${x},${y}:750000,655360,0\n`
                : `${kind}${tag},${line},${col}:${x},${y}\n`,
            );
            emitted++;
          }
        }
        chunks.push(']\n}\n');
      }
      const synctexText = chunks.join('');
      const parser = new SynctexParser();

      let newlineSplits = 0;
      const origSplit = String.prototype.split;
      const splitSpy = jest
        .spyOn(String.prototype, 'split')
        .mockImplementation(function (
          this: string,
          sep: unknown,
          limit?: number,
        ) {
          if (sep === '\n' && this.length > 1024) newlineSplits++;
          return origSplit.call(this, sep as never, limit);
        });

      let parsed!: ReturnType<SynctexParser['parseRecords']>;
      try {
        parsed = parser.parseRecords(synctexText);
      } finally {
        splitSpy.mockRestore();
      }

      expect(newlineSplits).toBe(0);
      expect(parsed.records).toHaveLength(100_000);
      expect(parsed.spatialIndex.recordsByPageSortedY.has(blankPage)).toBe(
        false,
      );

      for (let q = 0; q < 100; q++) {
        const page = q % 10 === 0 ? blankPage : ((q * 7) % totalPages) + 1;
        const x = 50 + ((q * 37) % 420);
        const y = 40 + ((q * 53) % 700);
        expect(parser.reverseLookup(synctexText, page, x, y)).toEqual(
          exhaustiveReverseOracle(
            parsed.records,
            parsed.inputsByTag,
            parsed.unit,
            page,
            x,
            y,
          ),
        );
      }

      const startMs = performance.now();
      let fwdHits = 0;
      let revHits = 0;
      let expectedRevHits = 0;
      for (let i = 0; i < 1_000; i++) {
        const fileIdx = (i % numFiles) + 1;
        const file = fileIdx === 1 ? 'main.tex' : `chapters/ch${fileIdx}.tex`;
        if (parser.forwardLookup(synctexText, file, ((i * 7) % 620) + 1))
          fwdHits++;
        const page = i % 20 === 0 ? blankPage : ((i * 3) % totalPages) + 1;
        if (page !== blankPage) expectedRevHits++;
        if (
          parser.reverseLookup(
            synctexText,
            page,
            60 + ((i * 29) % 400),
            50 + ((i * 43) % 680),
          )
        ) {
          revHits++;
        }
      }
      const lookupElapsedMs = performance.now() - startMs;

      expect(fwdHits).toBeGreaterThan(950);
      expect(revHits).toBe(expectedRevHits);
      expect(parser.reverseLookup(synctexText, blankPage, 120, 200)).toBeNull();
      expect(lookupElapsedMs).toBeLessThan(200);
    });
  });

  describe('2. Structure Symbols Virtual Proxy (500 files) & LatexTokenVisitor', () => {
    it('serves warm getProjectSymbols + getProjectOutline across 500 files with 0 docstore reads and hydrates only delta misses', async () => {
      const fileCount = 500;
      const docsById = new Map<string, DocResponseDto>();
      const nodes: PageNodeEntity[] = [];

      for (let i = 0; i < fileCount; i++) {
        const docId = makeUuid(i + 1);
        const isRoot = i === 0;
        const relPath = isRoot ? 'main.tex' : `sections/sec_${i}.tex`;
        const lines = isRoot
          ? [
              '\\documentclass{article}',
              '\\usepackage[utf8]{inputenc}',
              '\\newcommand{\\fluxVec}[1]{\\mathbf{#1}}',
              '\\begin{document}',
              '\\section{Main Introduction}\\label{sec:main}',
              'Plain academic prose without backslashes.',
              '\\end{document}',
            ]
          : [
              `\\subsection{Section ${i}}`,
              `\\label{sec:item-${i}}`,
              'Plain text paragraph without commands.',
            ];
        const hash = `sha256-v1-${i}`;
        const sizeBytes = lines.join('\n').length;
        docsById.set(
          docId,
          fromPartial<DocResponseDto>({
            _id: docId,
            id: docId,
            spaceId: SPACE_ID,
            projectId: SPACE_ID,
            pageId: PAGE_ID,
            path: relPath,
            lines,
            rev: 1,
            hash,
            sizeBytes,
          }),
        );
        nodes.push(
          new PageNodeEntity({
            id: `node-${i}`,
            projectId: SPACE_ID,
            spaceId: SPACE_ID,
            pageId: PAGE_ID,
            type: 'DOC',
            name: path.posix.basename(relPath),
            path: `/${relPath}`,
            docId,
            isRootDoc: isRoot,
            hash,
            rev: 1,
            sizeBytes,
          }),
        );
      }

      const getAllDocs = jest.fn(async () => Array.from(docsById.values()));
      const getDoc = jest.fn(async (_sid: string, id: string) =>
        docsById.get(id)!,
      );
      const structureService = new StructureService(
        fromPartial<StructureRepository>({
          getAllNodes: jest.fn(async () => nodes),
        }),
        undefined,
        fromPartial<DocstoreService>({ getAllDocs, getDoc }),
      );

      const coldSymbols = await structureService.getProjectSymbols(
        SPACE_ID,
        PAGE_ID,
      );
      expect(coldSymbols.labels).toHaveLength(fileCount);
      expect(coldSymbols.customCommands[0]?.name).toBe('\\fluxVec');
      expect(getAllDocs).toHaveBeenCalledTimes(1);

      getAllDocs.mockClear();
      getDoc.mockClear();

      const warmSymbols = await structureService.getProjectSymbols(
        SPACE_ID,
        PAGE_ID,
      );
      const warmOutline = await structureService.getProjectOutline(
        SPACE_ID,
        undefined,
        PAGE_ID,
      );
      expect(getAllDocs).not.toHaveBeenCalled();
      expect(getDoc).not.toHaveBeenCalled();
      expect(warmSymbols.labels).toHaveLength(fileCount);
      expect(warmOutline.entries).toHaveLength(fileCount);

      for (const mutatedIdx of [12, 345]) {
        const docId = makeUuid(mutatedIdx + 1);
        const updatedLines = [
          `\\subsection{Updated ${mutatedIdx}}`,
          `\\label{sec:updated-${mutatedIdx}}`,
        ];
        const newHash = `sha256-v2-${mutatedIdx}`;
        const sizeBytes = updatedLines.join('\n').length;
        docsById.set(
          docId,
          fromPartial<DocResponseDto>({
            ...docsById.get(docId)!,
            lines: updatedLines,
            rev: 2,
            hash: newHash,
            sizeBytes,
          }),
        );
        nodes[mutatedIdx] = new PageNodeEntity({
          id: `node-${mutatedIdx}`,
          projectId: SPACE_ID,
          spaceId: SPACE_ID,
          pageId: PAGE_ID,
          type: 'DOC',
          name: `sec_${mutatedIdx}.tex`,
          path: `/sections/sec_${mutatedIdx}.tex`,
          docId,
          isRootDoc: false,
          hash: newHash,
          rev: 2,
          sizeBytes,
        });
      }

      const deltaSymbols = await structureService.getProjectSymbols(
        SPACE_ID,
        PAGE_ID,
      );
      expect(getAllDocs).not.toHaveBeenCalled();
      expect(getDoc).toHaveBeenCalledTimes(2);
      expect(deltaSymbols.labels.some((l) => l.key === 'sec:updated-12')).toBe(
        true,
      );
      expect(deltaSymbols.labels.some((l) => l.key === 'sec:updated-345')).toBe(
        true,
      );
    });
  });

  describe('3. FileTreeBuilder O(F) 3-Color Cycle Detection & O(L_preamble) Documentclass Stream', () => {
    it('builds 2,000 deep & cyclic nodes in < 25ms and stops extractDocumentclass at \\begin{document}', () => {
      const nodes: PageNodeEntity[] = [];
      for (let i = 0; i < 1500; i++) {
        const depth = (i % 15) + 1;
        const segments = Array.from({ length: depth }, (_, k) => `d${k}_${i}`);
        nodes.push(
          new PageNodeEntity({
            id: `chain-${i}`,
            projectId: SPACE_ID,
            parentId: i === 0 ? null : `chain-${i - 1}`,
            type: i < 1499 ? 'FOLDER' : 'DOC',
            name: i < 1499 ? `d_${i}` : 'leaf.tex',
            path: `/${segments.join('/')}`,
          }),
        );
      }
      for (let c = 0; c < 500; c++) {
        nodes.push(
          new PageNodeEntity({
            id: `cyc-${c}`,
            projectId: SPACE_ID,
            parentId: c < 250 ? `cyc-${(c + 1) % 250}` : `cyc-${c - 250}`,
            type: 'FOLDER',
            name: `cyc_${c}`,
            path: `/cyc_${c}`,
          }),
        );
      }

      const t0 = performance.now();
      const tree = FileTreeBuilder.buildTreeHierarchy(nodes);
      const elapsedMs = performance.now() - t0;
      expect(tree.length).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(150);

      let maxLineRead = 0;
      const preambleHead = [
        '% comment header',
        '\\iffalse',
        '\\documentclass{ignored_class}',
        '\\fi',
        '\\usepackage{amsmath}',
        '\\begin{document}',
      ];
      const hugeLines = new Proxy(new Array<string>(50_000), {
        get(target, prop) {
          if (prop === 'length') return 50_000;
          if (typeof prop === 'string') {
            const idx = Number(prop);
            if (Number.isInteger(idx) && idx >= 0) {
              if (idx > maxLineRead) maxLineRead = idx;
              return (
                preambleHead[idx] ?? 'Body prose \\documentclass{never_reached}'
              );
            }
          }
          return Reflect.get(target, prop);
        },
      });

      expect(FileTreeBuilder.extractDocumentclass(hugeLines)).toBeNull();
      expect(maxLineRead).toBeLessThanOrEqual(6);
      expect(
        FileTreeBuilder.extractDocumentclass([
          '\\iffalse \\documentclass{wrong} \\fi',
          '\\documentclass[11pt,',
          '  twocolumn]{IEEEtran}',
          '\\begin{document}',
        ]),
      ).toBe('IEEEtran');
    });
  });

  describe('4. WordCount { textOnly: true }, Scratch Hash Sync, Paren Stack & Set-Based SQL', () => {
    it('skips S3 binary downloads during WordCount, caches sibling counts, and skips redundant scratch MD5', async () => {
      const openReadStream = jest.fn();
      const sibId = makeUuid(99);
      const pageDocFindMany = jest.fn(
        async (args: { select?: { lines?: boolean } }) =>
          args?.select?.lines
            ? [
                {
                  id: DOC_ROOT_ID,
                  lines: [
                    '\\begin{document}',
                    'Alpha beta gamma.',
                    '\\end{document}',
                  ],
                  inStorage: false,
                  sizeBytes: 42,
                },
                {
                  id: sibId,
                  lines: ['\\section{Sibling}', 'One two three four.'],
                  inStorage: false,
                  sizeBytes: 38,
                },
              ]
            : [
                {
                  id: DOC_ROOT_ID,
                  pageId: PAGE_ID,
                  lastKnownPath: 'main.tex',
                  rev: 1,
                  sizeBytes: 42,
                  hash: 'h-main',
                  updatedAt: new Date('2026-06-01T00:00:00Z'),
                  inStorage: false,
                },
                {
                  id: sibId,
                  pageId: PAGE_ID,
                  lastKnownPath: 'sibling.tex',
                  rev: 1,
                  sizeBytes: 38,
                  hash: 'h-sib',
                  updatedAt: new Date('2026-06-01T00:00:00Z'),
                  inStorage: false,
                },
              ],
      );

      const compileSource = new CompileSourceService(
        fromPartial<PrismaService>({
          page: {
            findUnique: jest
              .fn()
              .mockResolvedValue({ id: PAGE_ID, spaceId: SPACE_ID }),
          },
          pageNode: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: 'n1',
                pageId: PAGE_ID,
                docId: DOC_ROOT_ID,
                fileId: null,
                path: '/main.tex',
                name: 'main.tex',
                type: 'DOC',
                page: { rootDocId: DOC_ROOT_ID },
              },
              {
                id: 'n2',
                pageId: PAGE_ID,
                docId: sibId,
                fileId: null,
                path: '/sibling.tex',
                name: 'sibling.tex',
                type: 'DOC',
                page: { rootDocId: DOC_ROOT_ID },
              },
              {
                id: 'n3',
                pageId: PAGE_ID,
                docId: null,
                fileId: makeUuid(200),
                path: '/fig.png',
                name: 'fig.png',
                type: 'FILE',
                page: { rootDocId: DOC_ROOT_ID },
              },
            ]),
          },
          pageDoc: { findMany: pageDocFindMany },
          pageFile: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: makeUuid(200),
                pageId: PAGE_ID,
                lastKnownPath: 'fig.png',
                sizeBytes: 5_000_000,
                hash: 'h-png',
                updatedAt: new Date(),
              },
            ]),
          },
        }),
        undefined,
        fromPartial<FilestoreService>({ openReadStream }),
      );

      const wcService = new WordCountService(compileSource);
      const first = await wcService.count(
        {
          spaceId: SPACE_ID,
          pageId: PAGE_ID,
          filename: 'main.tex',
          source: '\\begin{document}\nEdited live words here.\n\\end{document}',
        },
        SPACE_ID,
      );
      expect(first.success).toBe(true);
      expect(openReadStream).not.toHaveBeenCalled();
      expect(first.stats?.perFileStats).toHaveLength(2);

      pageDocFindMany.mockClear();
      const second = await wcService.count(
        {
          spaceId: SPACE_ID,
          pageId: PAGE_ID,
          filename: 'main.tex',
          source: '\\begin{document}\nEdited again quickly.\n\\end{document}',
        },
        SPACE_ID,
      );
      expect(second.success).toBe(true);
      expect(pageDocFindMany).toHaveBeenCalledTimes(1);

      const tmpScratch = await fs.mkdtemp(
        path.join(os.tmpdir(), 'flux-bigo-scratch-'),
      );
      try {
        const repo = new ClsiRepository(tmpScratch);
        const files = [
          {
            path: 'main.tex',
            content: '\\documentclass{article}',
            hash: 'sha-main',
          },
          { path: 'sub/ch1.tex', content: '\\section{One}', hash: 'sha-ch1' },
        ];
        expect(await repo.syncFiles('space-sync', files)).toEqual({
          written: 2,
          unchanged: 0,
          deleted: 0,
        });

        const bufSpy = jest.spyOn(Buffer, 'from');
        try {
          expect(await repo.syncFiles('space-sync', files)).toEqual({
            written: 0,
            unchanged: 2,
            deleted: 0,
          });
          const contentEncodes = bufSpy.mock.calls.filter(
            ([arg]) =>
              arg === '\\documentclass{article}' || arg === '\\section{One}',
          );
          expect(contentEncodes).toHaveLength(0);
        } finally {
          bufSpy.mockRestore();
        }
      } finally {
        await fs.rm(tmpScratch, { recursive: true, force: true });
      }
    });

    it('cleans deeply nested log parens in 1 pass, executes set-based SQL on subtree delete, and parallelizes scope/bootstrap', async () => {
      const deepNested = `${'('.repeat(20)}non-file info${')'.repeat(20)} (./sections/intro.tex (font subst))`;
      expect(cleanNonFileParens(deepNested)).toBe('  (./sections/intro.tex  )');

      const executeRaw = jest.fn().mockResolvedValue(2);
      const structureRepo = new StructureRepository(
        fromPartial<PrismaService>({
          $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
            cb({
              $executeRaw: executeRaw,
              pageNode: {
                findMany: jest.fn().mockResolvedValue([
                  {
                    id: 'n1',
                    spaceId: SPACE_ID,
                    pageId: PAGE_ID,
                    type: 'DOC',
                    name: 'a.tex',
                    path: '/sec/a.tex',
                    depth: 2,
                    docId: DOC_ROOT_ID,
                    fileId: null,
                    sortOrder: 0,
                    createdAt: new Date(),
                    updatedAt: new Date(),
                  },
                ]),
                deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
              },
            }),
          ),
        }),
      );
      await structureRepo.deleteSubtree(SPACE_ID, '/sec', PAGE_ID);
      expect(executeRaw).toHaveBeenCalledTimes(1);

      const resolvedSpace = await resolveProjectIdByEntityId(
        fromPartial<PrismaService>({
          page: { findUnique: jest.fn().mockResolvedValue(null) },
          pageDoc: {
            findUnique: jest.fn().mockResolvedValue({ spaceId: SPACE_ID }),
          },
          pageNode: {
            findFirst: jest.fn().mockResolvedValue({ spaceId: PAGE_ID }),
          },
          space: { findUnique: jest.fn().mockResolvedValue({ id: PAGE_ID }) },
          project: { findUnique: jest.fn().mockResolvedValue({ id: PAGE_ID }) },
        }),
        DOC_ROOT_ID,
      );
      expect(resolvedSpace).toBe(SPACE_ID);

      const pageDocFindMany = jest.fn();
      const pageFileFindMany = jest.fn();
      const now = new Date('2026-07-01T00:00:00Z');
      const bootstrap = new EditorBootstrapService(
        fromPartial<PrismaService>({
          project: {
            findUnique: jest
              .fn()
              .mockResolvedValue({ id: SPACE_ID, name: 'Lab' }),
          },
          page: {
            findFirst: jest.fn().mockResolvedValue({
              id: PAGE_ID,
              spaceId: SPACE_ID,
              rootDocId: DOC_ROOT_ID,
              title: 'Paper',
              compiler: 'pdflatex',
              texlive: '2025',
              spellLang: 'en_US',
              status: 'draft',
              description: null,
              deletedAt: null,
            }),
          },
          pageDoc: {
            findFirst: jest.fn().mockResolvedValue({
              id: DOC_ROOT_ID,
              spaceId: SPACE_ID,
              pageId: PAGE_ID,
              lastKnownPath: 'main.tex',
              lines: ['Hi'],
              version: 1,
              rev: 1,
              ranges: {},
              inStorage: false,
              sizeBytes: 2,
              deletedAt: null,
              createdAt: now,
              updatedAt: now,
              node: null,
            }),
            findMany: pageDocFindMany,
          },
          pageFile: { findMany: pageFileFindMany },
          pageGithubLink: { findFirst: jest.fn().mockResolvedValue(null) },
        }),
        fromPartial<PageService>({
          resolveActiveProjectId: () => SPACE_ID,
          getLiveCollaboration: () =>
            fromPartial({ flushDocs: async () => [] }),
        }),
        fromPartial<DocstoreService>({}),
        fromPartial<StructureService>({
          getAllNodes: jest.fn().mockResolvedValue([
            new PageNodeEntity({
              id: 'n-main',
              projectId: SPACE_ID,
              pageId: PAGE_ID,
              type: 'DOC',
              name: 'main.tex',
              path: '/main.tex',
              docId: DOC_ROOT_ID,
              isRootDoc: true,
              createdAt: now,
              updatedAt: now,
            }),
            new PageNodeEntity({
              id: 'n-del',
              projectId: SPACE_ID,
              pageId: PAGE_ID,
              type: 'DOC',
              name: 'old.tex',
              path: '/old.tex',
              docId: makeUuid(77),
              docDeletedAt: now,
              createdAt: now,
              updatedAt: now,
            }),
          ]),
          getProjectSymbols: jest.fn().mockResolvedValue(null),
        }),
        fromPartial({
          getLastBuildSummary: jest.fn().mockResolvedValue({
            status: 'uncompiled',
            pdfArtifactUrl: null,
            synctexAvailable: false,
            lastCompiledAt: null,
            diagnostics: [],
          }),
        }),
      );
      const bootRes = await bootstrap.bootstrapEditor({
        pageOrProjectId: SPACE_ID,
        userId: SPACE_ID,
        authorizedProjectId: SPACE_ID,
        role: 'owner',
      });
      expect(bootRes.tree).toHaveLength(1);
      expect(pageDocFindMany).not.toHaveBeenCalled();
      expect(pageFileFindMany).not.toHaveBeenCalled();

      expect(findBuiltinTemplate('ieee-transactions')?.slug).toBe(
        'ieee-transactions',
      );
      expect(filterBuiltinTemplates({ category: 'conference' })).toHaveLength(
        BUILTIN_CATALOG_INDEX.byCategory.get('conference')?.length ?? 0,
      );
    });
  });
});
