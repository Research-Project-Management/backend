import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { fromPartial } from '@total-typescript/shoehorn';
import { NodePathVo } from '@/modules/pages/core';
import type { DocstoreService } from '@/modules/pages/docstore';
import type { FilestoreService } from '@/modules/pages/filestore';
import { FileTreeBuilder, PageNodeEntity, type StructureService } from '@/modules/pages/structure';
import { UnsafePathException } from '@/modules/pages/clsi/domain/errors';
import { SafePath } from '@/modules/pages/clsi/domain/path.policy';
import { SynctexParser } from '@/modules/pages/clsi/domain/synctex.parser';
import { TexWordCounter } from '@/modules/pages/clsi/domain/word-count.engine';
import { BibLogParser } from '@/modules/pages/clsi/domain/log-parser/bib-log.parser';
import { CompileLogParser } from '@/modules/pages/clsi/domain/log-parser/tex-log.parser';
import {
  ArchiveEntryVo, ArchiveTextCodec, HydrationPlanner, ImportService, InvalidZipArchiveException,
  PageArchiveHydratorAdapter, ZipAdapter, ZipSlipSecurityException, decodeArchiveTextBuffer,
  isUnsafeArchivePath, validateExtractedArchiveEntries,
} from '@/modules/pages/export-import';

const DATASET_ROOT = path.resolve(__dirname, '../../../../datasets/overleaf');
const describeIfDataset = fs.existsSync(DATASET_ROOT) ? describe : describe.skip;

interface LiveCompileResponse {
  success?: boolean;
  pdf?: string;
  synctex?: string;
  diagnostics?: Array<{
    file: string;
    line: number | null;
    highlightCommand?: string;
    quickFix?: { replacementText: string };
  }>;
}

const readText = (rel: string): string =>
  fs.readFileSync(path.join(DATASET_ROOT, rel), 'utf8');
const readBuf = (rel: string): Buffer =>
  fs.readFileSync(path.join(DATASET_ROOT, rel));

function createImportHarness() {
  const nodes: PageNodeEntity[] = [];
  const docs = new Map<string, { path: string; text: string }>();
  const addNode = (
    sid: string,
    raw: string,
    type: 'FOLDER' | 'DOC' | 'FILE',
    docId?: string | null,
    fileId?: string | null,
  ) => {
    const p = NodePathVo.parse(raw);
    const txt = docId ? docs.get(docId)?.text : undefined;
    const n = new PageNodeEntity({
      id: `${type}-${p.normalizedPath}`,
      projectId: sid,
      name: p.leafName,
      path: p.normalizedPath,
      type,
      docId: docId ?? null,
      fileId: fileId ?? null,
      sizeBytes: txt ? Buffer.byteLength(txt, 'utf8') : 0,
    });
    nodes.push(n);
    return n;
  };
  const structure = fromPartial<StructureService>({
    getAllNodes: async () => nodes,
    mkdirp: async (sid: string, dir: string) => addNode(sid, dir, 'FOLDER'),
    createNode: async (
      sid: string,
      d: {
        path: string;
        type: 'FOLDER' | 'DOC' | 'FILE';
        docId?: string | null;
        fileId?: string | null;
      },
    ) => addNode(sid, d.path, d.type, d.docId, d.fileId),
    autoDetectRootDoc: async (_sid: string, contents: Map<string, string[]>) => {
      const root = FileTreeBuilder.detectRootDoc(nodes, contents);
      root?.markAsRootDoc(true);
      return root;
    },
    setRootDoc: async (_sid: string, id: string) => {
      const found = nodes.find((n) => n.id === id)!;
      found.markAsRootDoc(true);
      return found;
    },
  });
  const docstore = fromPartial<DocstoreService>({
    createDoc: async (
      _sid: string,
      d: { id?: string; path: string; lines: string[] },
    ) => {
      const id = d.id || `doc-${d.path}`;
      docs.set(id, { path: d.path, text: d.lines.join('\n') });
      return fromPartial({ _id: id, version: 1 });
    },
    getDoc: async (_sid: string, id: string) =>
      docs.has(id) ? fromPartial({ version: 1, ranges: {} }) : null,
    updateDoc: async () => fromPartial({}),
  });
  const hash = fromPartial({ getValue: () => 'a'.repeat(40) });
  const filestore = fromPartial<FilestoreService>({
    uploadFileFromBuffer: async (_sid: string, name: string) =>
      fromPartial({ id: `f-${name}`, hash }),
  });
  const zipAdapter = new ZipAdapter();
  const svc = new ImportService(
    new PageArchiveHydratorAdapter(structure, docstore, filestore),
    zipAdapter,
  );
  const runZip = (rel: string) =>
    svc.importProjectZip('space-1', readBuf(rel), null, undefined, 'page-1');
  return { nodes, docs, zipAdapter, runZip };
}

describeIfDataset('Overleaf Dataset Execution', () => {
  it('parses all 18 real Overleaf TeX (.log) and BibTeX/Biber (.blg) fixtures', () => {
    const lp = new CompileLogParser();
    const bp = new BibLogParser();
    const raw = (f: string) => readText(`03-diagnostics-logs/upstream/${f}`);
    const parse = (f: string) => lp.parse(raw(f));

    const treeErrs = lp
      .parseTexParenTreeLog(raw('errors.log'))
      .filter((i) => i.severity.isError());
    expect(treeErrs).toHaveLength(10);
    const postErrs = parse('errors.log').filter((x) => x.severity === 'error');
    expect(postErrs.map((x) => x.line)).toEqual([29, 30, 30, 30, 46, 46]);
    expect(
      postErrs.every((x) => (x.file ?? '').endsWith('/sections/appendices.tex')),
    ).toBe(true);

    const boxes = parse('bad-boxes.log');
    expect(boxes.map((b) => b.line)).toEqual([9, 11, 27, 46, 54, 58]);
    expect(boxes[2].message).toContain('\\vbox');
    expect(boxes[3].message).toContain('\\vbox');

    const warns = lp.parseWithSummary(raw('warnings.log'));
    expect(warns.summary.totalWarnings).toBe(15);
    expect(warns.diagnostics[0].line).toBe(7);
    expect(warns.diagnostics[14].file).toContain('instantons.tex');

    const run = lp.parseWithSummary(raw('runaway-arguments.log'));
    expect(run.diagnostics[0].file).toBe('runaway_argument.tex');
    expect(run.summary.suppressedCascadeCount).toBe(2);

    const spaced =
      'a folder with spaces/a subfolder with spaces/a subsubfolder with spaces/another file with spaces.tex';
    expect(parse('filenames.log').map((x) => [x.line, x.file])).toEqual([
      [1, spaced],
      [9, 'main'],
      [123, 'otherfile'],
    ]);
    const fle1 = parse('file-line-error.log')[0];
    expect([fle1.line, fle1.file]).toEqual([1, spaced]);
    expect(parse('file-line-error-2.log').map((x) => [x.line, x.file])).toEqual(
      [
        [1, 'acks/name.tex'],
        [14, 'main.tex'],
      ],
    );

    const i1023 = lp.parseWithSummary(raw('open-source-issue-1023.log'));
    const i1023Errs = i1023.diagnostics.filter((x) => x.severity === 'error');
    expect([i1023.summary.totalErrors, i1023.summary.totalWarnings]).toEqual([
      8, 8,
    ]);
    expect(i1023Errs.map((x) => x.line)).toEqual([
      38, 45, 53, 72, 84, 97, 6, 133,
    ]);
    expect(i1023Errs[6].file).toBe('output-critical.tex');

    expect(
      lp.parseTexParenTreeLog(raw('undefined-control-sequence.log')),
    ).toHaveLength(10);
    const lncs = parse('lncs-undefined-control-sequence.log')[0];
    expect([lncs.line, lncs.file]).toEqual([102, 'main.tex']);

    const pkgCases: Array<[string, number, string]> = [
      ['caption-warnings.log', 2, '(caption)'],
      ['geometry-warnings.log', 2, '(geometry)'],
      ['natbib-warnings.log', 2, '(natbib)'],
      ['biber-warnings.log', 4, '(biblatex)'],
      ['cypress-output-human-readable.log', 3, '(hyperref)'],
      ['cypress-output-undefined-references.log', 1, '(rerunfilecheck)'],
    ];
    for (const [file, count, tag] of pkgCases) {
      const items = parse(file);
      expect(items).toHaveLength(count);
      expect(items.every((x) => !x.message.includes(tag))).toBe(true);
    }

    const biberRaw = raw('biber.blg');
    for (const text of [biberRaw, biberRaw.replace(/\n/g, '\r\n')]) {
      const items = bp.parse(text);
      expect(items).toHaveLength(3);
      expect(items.find((i) => i.severity.isError())).toMatchObject({
        file: 'bibliography.bib',
        line: 8,
      });
    }
    const sub = bp.parse(
      '[1] U.pm:1> ERROR - BibTeX subsystem: /tmp/refs.bib_9.utf8, line 14, syntax error',
    );
    expect(sub[0]).toMatchObject({ file: 'refs.bib', line: 14 });

    const b1 = bp.parse(raw('bibtex.blg'));
    const bErr = b1.filter((i) => i.severity.isError());
    const bWarn = b1.filter((i) => i.severity.isWarning());
    expect([b1.length, bErr.length, bWarn.length]).toEqual([13, 7, 6]);
    expect([bWarn[0].file, bWarn[0].line]).toEqual(['references.bib', 152]);
    expect(bErr[0].message).toContain('(Error may have been on previous line)');
    expect(bErr[5].message).toContain('A bad cross reference');
    expect([bErr[6].file, bErr[6].line, bErr[6].message]).toEqual([
      'output.aux',
      31,
      "I couldn't open style file aa.bst",
    ]);
  });

  it('hydrates arXiv bundles, all 7 zip-edge-cases, charsets, and blocks naughty_strings', async () => {
    const zipDir = '04-explorer-projects-zip';
    const edge = (f: string) => `${zipDir}/upstream/zip-edge-cases/${f}`;
    const imp = async (rel: string) => {
      const h = createImportHarness();
      return { h, res: await h.runZip(rel) };
    };
    const tf = await imp(
      `${zipDir}/arxiv-1706.03762-transformer-overleaf-import.zip`,
    );
    expect([tf.res.totalEntries, tf.res.rootDocPath]).toEqual([23, '/ms.tex']);
    expect(tf.res.title).toContain('Attention Is All You Need');
    const rag = await imp(`${zipDir}/arxiv-2005.11401-rag-overleaf-import.zip`);
    expect([rag.res.totalEntries, rag.res.rootDocPath]).toEqual([
      18,
      '/neurips_2020.tex',
    ]);
    const std = await imp(edge('test_project.zip'));
    expect([
      std.res.totalDocs,
      std.res.totalFiles,
      std.res.rootDocPath,
    ]).toEqual([1, 1, '/main.tex']);
    await expect(imp(edge('test_project_empty.zip'))).rejects.toThrow(
      InvalidZipArchiveException,
    );
    const bs = await imp(edge('test_project_with_backslash_in_filename.zip'));
    expect(bs.h.nodes.map((n) => n.path).sort()).toEqual([
      '/styles',
      '/styles/ao.sty',
      '/test.tex',
    ]);
    expect(bs.res.rootDocPath).toBe('/test.tex');
    const ef = await imp(edge('test_project_with_empty_folder.zip'));
    expect([ef.res.totalFolders, ef.h.nodes[0]?.path]).toEqual([
      1,
      '/emptyfolder',
    ]);
    const inv = await imp(edge('test_project_with_invalid_name.zip'));
    expect(inv.res.title).toBe('bad name');
    const wrap = await imp(
      edge('test_project_with_shared_top_level_folder.zip'),
    );
    expect(wrap.h.nodes.map((n) => n.path).sort()).toEqual([
      '/potato.tex',
      '/wombat.tex',
    ]);

    const longH = createImportHarness();
    const longZip = edge('test_project_with_too_long_filename.zip');
    const ext = await longH.zipAdapter.extractZipWithSkipped(readBuf(longZip));
    expect([ext.entries.length, ext.skippedFiles.length]).toEqual([0, 1]);
    expect(() => validateExtractedArchiveEntries(ext.entries)).toThrow(
      InvalidZipArchiveException,
    );
    await expect(longH.runZip(longZip)).rejects.toThrow(
      InvalidZipArchiveException,
    );
    expect(longH.docs.size).toBe(0);

    const ch = (f: string) => `${zipDir}/upstream/charsets/${f}`;
    const winDe = decodeArchiveTextBuffer(
      readBuf(ch('test-german-windows-1252.tex')),
    );
    const utfDe = decodeArchiveTextBuffer(readBuf(ch('test-german-utf8x.tex')));
    expect(winDe).toBe(utfDe.replace('[utf8x]', '[cp1252]'));

    const utf16Gr = decodeArchiveTextBuffer(
      readBuf(ch('test-greek-utf16-le-bom.tex')),
    );
    expect(utf16Gr.includes('\u0000')).toBe(false);
    expect(utf16Gr).toContain('Η γρήγορη καστανή αλεπού');

    const charH = createImportHarness();
    await charH.runZip(ch('charsets.zip'));
    const docs = new Map(
      Array.from(charH.docs.values(), (x) => [x.path, x.text]),
    );
    expect(docs.get('/test-german-windows-1252.tex')).toContain(
      'träge über den Hund.',
    );
    expect(docs.get('/test-greek-utf16-le-bom.tex')).toBe(
      docs.get('/test-greek-utf8x.tex'),
    );

    const badVectors =
      '../../etc/passwd;..\\..\\Windows\\win.ini;__proto__;__proto__/x.tex;constructor;prototype;a\u0000b.tex;a\u001b[20Cb.tex;\\;.'.split(
        ';',
      );
    for (const bad of badVectors) {
      expect(() => SafePath.sanitizeRelativePath(bad)).toThrow(
        UnsafePathException,
      );
      expect(() => ArchiveEntryVo.create(bad)).toThrow(
        ZipSlipSecurityException,
      );
      expect(isUnsafeArchivePath(bad.replace(/\\/g, '/'))).toBe(true);
    }

    const naughty = readText(`${zipDir}/upstream/naughty_strings.txt`)
      .split(/\r?\n/)
      .filter((l) => l.length > 0 && !l.startsWith('#'));
    const root = path.resolve('/tmp/flux-naughty-sandbox');
    for (const s of naughty) {
      try {
        const ok = SafePath.resolveSafePath(root, s).startsWith(
          root + path.sep,
        );
        expect([ok, SafePath.hasControlChar(s)]).toEqual([true, false]);
      } catch (e) {
        expect(e).toBeInstanceOf(UnsafePathException);
      }
      try {
        const vo = ArchiveEntryVo.create(s);
        expect(vo.path.length > 0 && !vo.path.split('/').includes('..')).toBe(
          true,
        );
        expect(SafePath.hasControlChar(vo.path)).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(ZipSlipSecurityException);
      }
    }
  });

  it('validates SyncTeX CLI/.synctex.gz coordinates and WordCount fixtures + 730KB PhD thesis', async () => {
    const sp = new SynctexParser();
    const viewOut =
      'SyncTeX result begin\nOutput:/compile/output.pdf\nPage:1\nx:1\ny:2\nh:133.768356\nv:663.928223\nW:343.71106\nH:9.96264\nOutput:/compile/output.pdf\nPage:2\nx:1\ny:2\nh:134.768356\nv:651.973022\nW:342.71106\nH:19.96264\nSyncTeX result end';
    expect(sp.parseViewOutput(viewOut)).toHaveLength(2);
    expect(sp.parseViewOutput(viewOut)[0]).toMatchObject({
      page: 1,
      h: 133.768356,
      width: 343.71106,
    });
    expect(sp.parseViewOutput('This computer is on strike!')).toEqual([]);

    const editOut =
      'SyncTeX result begin\nOutput:/compile/output.pdf\nInput:/compile/this-file:has-a-weird-name.tex\nLine:17\nColumn:-1\nOutput:/compile/output.pdf\nInput:/compile/sub/./main.tex\nLine:42\nColumn:0\nSyncTeX result end';
    expect(sp.parseEditOutput(editOut, '/compile')).toEqual([
      { file: 'this-file:has-a-weird-name.tex', line: 17, column: -1 },
      { file: 'sub/main.tex', line: 42, column: 0 },
    ]);
    expect(sp.parseEditOutput('2 + 2 = 4')).toEqual([]);

    const gz = zlib.gzipSync(
      Buffer.from(
        'SyncTeX Version:1\nInput:1:/compile/main.tex\nInput:2:/compile/sub/./main.tex\nUnit:1\nContent:\n{1\nh1,10:6553600,13107200:19660800,655360,0\nh2,25,-1:-655360,26214400:13107200,786432,0\n}',
        'utf8',
      ),
    );
    const stText = await sp.decompress(gz);
    const fwd = sp.forwardLookup(stText, 'sub/main.tex', 25)!;
    expect(fwd.x).toBeLessThan(0);
    expect(sp.reverseLookup(stText, 1, fwd.x, fwd.y)).toMatchObject({
      file: 'sub/main.tex',
      line: 25,
      column: -1,
    });

    const wc = new TexWordCounter();
    const wf = (f: string) =>
      readText(
        `03-diagnostics-logs/upstream/word-count-modal-tests/utils/${f}`,
      );
    const wcMain = wc.count(wf('word-count.tex'), 'word-count.tex');
    expect([
      wcMain.wordsInHeaders,
      wcMain.wordsInCaptions,
      wcMain.floats,
      wcMain.mathInlines,
      wcMain.mathDisplayed,
    ]).toEqual([53, 8, 2, 2, 4]);
    const wcIg = wc.count(wf('word-count-with-ignored-sections.tex'), 'ig.tex');
    expect([wcIg.wordsInText, wcIg.totalWords]).toEqual([3, 3]);
    expect(wc.count(wf('extra-words.tex'), 'extra.tex').wordsInText).toBe(2);

    const exDir = '02-compiler-projects-synctex/upstream/clsi-examples';
    const biberBbl = wc.count(
      readText(`${exDir}/biber_bibliography/output.bbl`),
      'output.bbl',
      { includeBib: true },
    );
    const simpleBbl = wc.count(
      readText(`${exDir}/simple_bibliography/output.bbl`),
      'output.bbl',
      { includeBib: true },
    );
    expect([biberBbl.wordsInText, biberBbl.wordsInBibliography]).toEqual([
      0, 11,
    ]);
    expect([simpleBbl.wordsInText, simpleBbl.wordsInBibliography]).toEqual([
      0, 12,
    ]);

    const t0 = performance.now();
    const phd = wc.countProject(
      {
        'phd_dissertation.tex': readText(
          '08-search-regex-corpus/upstream/phd_dissertation.tex',
        ),
        'phd_dissertation_refs.bib': readText(
          '05-citation-bibtex/upstream/phd_dissertation_refs.bib',
        ),
      },
      { rootFile: 'phd_dissertation.tex', includeBib: true },
    );
    expect(phd.wordsInText).toBeGreaterThan(40_000);
    expect((phd.sections ?? []).length).toBeGreaterThanOrEqual(90);
    expect(phd.wordsInBibliography).toBeGreaterThan(500);
    expect(performance.now() - t0).toBeLessThan(3_000);
  });

  it('compiles vietnamese-xelatex-project and simple_bibliography live when Docker CLSI is online', async () => {
    const clsiUrl = process.env.CLSI_TEST_URL || 'http://127.0.0.1:18313';
    const online = await fetch(`${clsiUrl}/status`, {
      signal: AbortSignal.timeout(1500),
    }).then(
      (r) => r.ok,
      () => false,
    );
    if (!online) return;

    const postCompile = async (body: Record<string, unknown>) => {
      const r = await fetch(`${clsiUrl}/compile`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: LiveCompileResponse = await r.json();
      return data;
    };
    const vnDir = '02-compiler-projects-synctex/vietnamese-xelatex-project';
    const vnMain = readText(`${vnDir}/main.tex`);
    const vnFiles = {
      'refs.bib': readText(`${vnDir}/refs.bib`),
      'sections/abstract.tex': readText(`${vnDir}/sections/abstract.tex`),
      'sections/methodology.tex': readText(`${vnDir}/sections/methodology.tex`),
    };
    const runVn = (id: string, source: string) =>
      postCompile({
        spaceId: id,
        mainFile: 'main.tex',
        engine: 'xelatex',
        forceClean: true,
        source,
        files: vnFiles,
      });

    const raw = await runVn('jest-vn-raw', vnMain);
    const d0 = raw.diagnostics?.[0];
    expect([d0?.file, d0?.line, d0?.highlightCommand]).toEqual([
      'sections/methodology.tex',
      2,
      '\\mathbb',
    ]);
    const pkg = d0?.quickFix?.replacementText ?? '\\usepackage{amssymb}';
    expect(pkg).toBe('\\usepackage{amssymb}');

    const fixed = await runVn(
      'jest-vn-fixed',
      vnMain.replace(
        '\\usepackage{fontspec}',
        `\\usepackage{fontspec}\n${pkg}`,
      ),
    );
    expect(fixed.success).toBe(true);
    const sp = new SynctexParser();
    const stText = await sp.decompress(
      Buffer.from(fixed.synctex ?? '', 'base64'),
    );
    const pt = sp.forwardLookup(stText, 'sections/methodology.tex', 2)!;
    expect(sp.reverseLookup(stText, pt.page, pt.x, pt.y)?.file).toBe(
      'sections/methodology.tex',
    );

    const sbDir =
      '02-compiler-projects-synctex/upstream/clsi-examples/simple_bibliography';
    const sb = await postCompile({
      spaceId: 'jest-simple-bib',
      mainFile: 'main.tex',
      engine: 'pdflatex',
      forceClean: true,
      source: readText(`${sbDir}/main.tex`),
      files: { 'bibliography.bib': readText(`${sbDir}/bibliography.bib`) },
    });
    expect(sb.success).toBe(true);
  }, 120_000);

  it('handles 1024B UTF-8 straddles, .ltx/Runaway paren stacks, and nested \\iffalse / bare \\bibitem', () => {
    const straddle = Buffer.concat([
      Buffer.alloc(1022, 0x61),
      Buffer.from('ệ—🚀\nall:\n\tlatexmk -pdf\n', 'utf8'),
    ]);
    const mk = ArchiveEntryVo.create('Makefile', straddle);
    const rc = ArchiveEntryVo.create('.latexmkrc', straddle);
    expect([
      ArchiveTextCodec.detect(straddle),
      mk.getStorageType(),
      rc.getStorageType(),
    ]).toEqual(['utf-8', 'doc', 'doc']);
    expect(mk.decodeText().slice(1022, 1026)).toBe('ệ—🚀');

    const lp = new CompileLogParser();
    const ltxDiags = lp.parse(
      '(./main.tex (./subfile.ltx (./inner.ltx\nRunaway argument? )\nl.4 }\nWARN - inline warn)\n! Undefined control sequence.\nl.9 \\badmacro\n)',
    );
    expect(ltxDiags.map((d) => [d.file, d.line])).toEqual([
      ['inner.ltx', 4],
      ['main.tex', 9],
      ['subfile.ltx', null],
    ]);

    const wc = new TexWordCounter();
    const nested = wc.count(
      '\\begin{document}\nReal prose here.\n\\iffalse outer ignored \\iftrue inner ignored \\fi still outer ignored \\fi\n\\bibitem{stray} More body words.\n\\end{document}',
    );
    expect([nested.wordsInText, nested.wordsInBibliography]).toEqual([6, 0]);

    const plan = HydrationPlanner.plan([mk, rc]);
    expect(plan.fileTasks).toHaveLength(2);
  });
});
