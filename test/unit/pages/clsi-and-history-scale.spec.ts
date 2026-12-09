import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigService } from '@nestjs/config';
import { fromPartial } from '@total-typescript/shoehorn';
import { PrismaService } from '@/core';
import type { DocstoreService } from '@/modules/pages/docstore';
import type { FilestoreService } from '@/modules/pages/filestore';
import {
  PageNodeEntity,
  type StructureService,
} from '@/modules/pages/structure';
import type { RealtimeFacade } from '@/modules/realtime/realtime.facade';
import {
  ClsiService as ContainerClsiService,
  DEFAULT_CONTAINER_SCRATCH_GC_INTERVAL_MS,
} from '@/clsi.module';
import { ClsiService } from '@/modules/pages/clsi/clsi.service';
import { ClsiRepository } from '@/modules/pages/clsi/clsi.repository';
import { CompileTargetKey } from '@/modules/pages/clsi/domain/compile-target.vo';
import type { ISandboxRunner } from '@/modules/pages/clsi/domain/ports';
import { ClsiHealthCheck } from '@/modules/pages/clsi/adapters/health.adapter';
import { LatexmkEngine } from '@/modules/pages/clsi/adapters/latexmk.adapter';
import { ClsiMetrics } from '@/modules/pages/clsi/adapters/metrics.adapter';
import { RemoteClsiClientAdapter } from '@/modules/pages/clsi/adapters/remote-clsi.adapter';
import { ClsiRuntimeAdapter } from '@/modules/pages/clsi/adapters/clsi-runtime.adapter';
import {
  DiskUsageCleaner,
  ScratchLockAdapter,
} from '@/modules/pages/clsi/adapters/scratch-disk.adapter';
import { CompileLogParser } from '@/modules/pages/clsi/domain/log-parser/tex-log.parser';
import {
  CompileLockService,
  hasRemoteClsiConfig,
} from '@/modules/pages/clsi/services/compile-lock.service';
import { CompileSourceService } from '@/modules/pages/clsi/services/compile-source.service';
import { CompileService } from '@/modules/pages/clsi/services/compile.service';
import { OutputService } from '@/modules/pages/clsi/services/output.service';
import { SynctexService } from '@/modules/pages/clsi/services/synctex.service';
import { WordCountService } from '@/modules/pages/clsi/services/wordcount.service';
import { SnapshotService } from '@/modules/pages/history/services/snapshot.service';
import {
  SnapshotCollectorAdapter,
  COLLECT_CONCURRENCY,
} from '@/modules/pages/history/adapters/collector.adapter';
import {
  SnapshotRestorerAdapter,
  RESTORE_CONCURRENCY,
} from '@/modules/pages/history/adapters/restorer.adapter';
import {
  DEDUP_SPACE_BATCH_SIZE,
  HistoryRepository,
} from '@/modules/pages/history/history.repository';
import { DiffEngine } from '@/modules/pages/history/domain/diff';
import {
  FileSnapshotVo,
  Snapshot,
} from '@/modules/pages/history/domain/snapshot';

const SCALE_ROOT = path.resolve(
  __dirname,
  '../../../../datasets/pages-scale/16-enterprise-scale-and-chaos',
);
const MONOGRAPH_DIR = path.join(SCALE_ROOT, 'scale-01-500file-monograph');
const CHAOS_JSON_PATH = path.join(
  SCALE_ROOT,
  'scale-02-pathological-inputs/redos-and-corrupt-aux-cases.json',
);

interface ChaosCasesFixture {
  corruptAuxScenario: { poisonedAuxContent: string };
}

function loadDirectoryTree(rootDir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (cur: string, rel: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const nextFull = path.join(cur, entry.name);
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(nextFull, nextRel);
      else if (entry.isFile()) out[nextRel] = fs.readFileSync(nextFull, 'utf8');
    }
  };
  if (fs.existsSync(rootDir)) walk(rootDir, '');
  return out;
}

function buildMinimalSynctex(
  files: Array<{
    tag: number;
    file: string;
    line: number;
    page: number;
    ySp: number;
  }>,
): string {
  const inputs = files
    .map((f) => `Input:${f.tag}:/compile/${f.file}`)
    .join('\n');
  const sheets = files
    .map(
      (f) =>
        `{${f.page}\n[1,1:4736286,${f.ySp}:20000000,655360,0\n(${f.tag},${f.line}:4736286,${f.ySp}:15000000,655360,0\nx${f.tag},${f.line}:9000000,${f.ySp}\n)\n]\n}`,
    )
    .join('\n');
  return [
    'SyncTeX Version:1',
    inputs,
    'Magnification:1000',
    'Unit:1',
    'X Offset:0',
    'Y Offset:0',
    'Content:',
    sheets,
  ].join('\n');
}

describe('CLSI Multi-Target Isolation, Aux Recovery & 500-File History Scale', () => {
  let tmpBaseDir: string;
  const originalFetch = global.fetch;

  beforeEach(async () => {
    tmpBaseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flux-clsi-scale-'));
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await fsp
      .rm(tmpBaseDir, { recursive: true, force: true })
      .catch(() => undefined);
  });

  it('[CLSI-1] marks build state inProgress before spawn, purges recursive .aux on timeout/abort, and prevents Pass-1 PDF cache hits', async () => {
    const chaos: ChaosCasesFixture = fs.existsSync(CHAOS_JSON_PATH)
      ? (JSON.parse(
          fs.readFileSync(CHAOS_JSON_PATH, 'utf8'),
        ) as ChaosCasesFixture)
      : {
          corruptAuxScenario: {
            poisonedAuxContent:
              '\\relax \n\\@writefile{toc}{\\contentsline {section}{\\numberline {1}Intro}{1}\n',
          },
        };

    const workspace = new ClsiRepository(tmpBaseDir);
    const spaceId = 'space-timeout-aux';
    let attempt = 0;
    let observedInProgressDuringSpawn = false;

    const runner: ISandboxRunner = {
      name: 'mock-tex-runner',
      run: jest.fn(async (_cmd, args, opts) => {
        if (args.includes('-v'))
          return { exitCode: 0, stdout: 'Latexmk 4.85', stderr: '' };
        attempt++;
        const stateMidRun = await workspace.readBuildState(spaceId);
        if (stateMidRun?.inProgress === true && stateMidRun.success === false) {
          observedInProgressDuringSpawn = true;
        }

        if (attempt === 1) {
          // Simulate Pass-1 partial PDF + poisoned root & nested chapter .aux before timeout in Pass 2
          await fsp.mkdir(path.join(opts.cwd, 'chapters'), { recursive: true });
          await fsp.writeFile(
            path.join(opts.cwd, 'output.pdf'),
            '%PDF-1.4 BROKEN-PASS-1',
          );
          await fsp.writeFile(
            path.join(opts.cwd, 'output.aux'),
            chaos.corruptAuxScenario.poisonedAuxContent,
          );
          await fsp.writeFile(
            path.join(opts.cwd, 'chapters/ch1.aux'),
            chaos.corruptAuxScenario.poisonedAuxContent,
          );
          await fsp.writeFile(
            path.join(opts.cwd, 'output.bcf'),
            '<bcf-corrupt',
          );
          await fsp.writeFile(
            path.join(opts.cwd, 'output.run.xml'),
            '<xml-corrupt',
          );
          await fsp.writeFile(
            path.join(opts.cwd, 'output.synctex(busy)'),
            'busy',
          );
          return {
            exitCode: 137,
            stdout: '',
            stderr: 'Compilation timed out.',
            timedOut: true,
            killed: true,
          };
        }

        if (attempt === 2) {
          // Simulate user cancellation mid-build leaving nested .aux
          await fsp.mkdir(path.join(opts.cwd, 'chapters'), { recursive: true });
          await fsp.writeFile(
            path.join(opts.cwd, 'chapters/ch1.aux'),
            chaos.corruptAuxScenario.poisonedAuxContent,
          );
          await fsp.writeFile(
            path.join(opts.cwd, 'output.fdb_latexmk'),
            'partial-fdb',
          );
          return {
            exitCode: 137,
            stdout: '',
            stderr: 'Cancelled',
            timedOut: false,
            killed: true,
          };
        }

        // Attempt 3: clean recovery build MUST NOT see poisoned .aux files
        const rootAuxExists = await fsp
          .access(path.join(opts.cwd, 'output.aux'))
          .then(
            () => true,
            () => false,
          );
        const nestedAuxExists = await fsp
          .access(path.join(opts.cwd, 'chapters/ch1.aux'))
          .then(
            () => true,
            () => false,
          );
        if (rootAuxExists || nestedAuxExists) {
          return {
            exitCode: 1,
            stdout: '! File ended while scanning use of \\@writefile.',
            stderr: '',
          };
        }
        await fsp.writeFile(
          path.join(opts.cwd, 'output.pdf'),
          '%PDF-1.4 CLEAN-RECOVERED-PDF',
        );
        await fsp.writeFile(
          path.join(opts.cwd, 'chapters/ch1.aux'),
          '\\relax\n',
        );
        return {
          exitCode: 0,
          stdout: 'Output written on output.pdf (1 page).',
          stderr: '',
        };
      }),
    };

    const service = new CompileService(workspace, new LatexmkEngine(runner));
    const files = {
      'main.tex':
        '\\documentclass{book}\\begin{document}\\include{chapters/ch1}\\end{document}',
      'chapters/ch1.tex': '\\chapter{Intro}Hello.',
    };

    // 1) Timed-out compile purges root + nested .aux and Pass-1 output.pdf
    const timedOutRes = await service.execute({
      spaceId,
      mainFile: 'main.tex',
      files,
    });
    expect(observedInProgressDuringSpawn).toBe(true);
    expect(timedOutRes.success).toBe(false);
    expect(timedOutRes.outcome).toBe('timedout');
    const scratchDir = workspace.getScratchDir(spaceId);
    for (const purged of [
      'output.pdf',
      'output.aux',
      'chapters/ch1.aux',
      'output.bcf',
      'output.run.xml',
      'output.synctex(busy)',
    ]) {
      await expect(fsp.access(path.join(scratchDir, purged))).rejects.toThrow();
    }

    // 2) Terminated/cancelled compile also purges nested .aux + .fdb_latexmk
    const abortedRes = await service.execute({
      spaceId,
      mainFile: 'main.tex',
      files,
    });
    expect(abortedRes.outcome).toBe('terminated');
    await expect(
      fsp.access(path.join(scratchDir, 'chapters/ch1.aux')),
    ).rejects.toThrow();
    await expect(
      fsp.access(path.join(scratchDir, 'output.fdb_latexmk')),
    ).rejects.toThrow();

    // 3) Next incremental compile with 0 modified source files does NOT serve stale Pass-1 cache — runs cleanly!
    const cleanRes = await service.execute({
      spaceId,
      mainFile: 'main.tex',
      files,
    });
    expect(cleanRes.success).toBe(true);
    if (cleanRes.success) {
      expect(Buffer.from(cleanRes.pdf, 'base64').toString('utf8')).toBe(
        '%PDF-1.4 CLEAN-RECOVERED-PDF',
      );
    }

    // 4) Switching engine (pdflatex -> xelatex) recursively purges chapters/ch1.aux via cleanAuxBuildCache
    await workspace.cleanAuxBuildCache(spaceId, Object.keys(files));
    await expect(
      fsp.access(path.join(scratchDir, 'chapters/ch1.aux')),
    ).rejects.toThrow();
  });

  it('[CLSI-2] isolates main.tex, rebuttal.tex & supplement.tex across the 500-file monograph without draft mutation or cache contamination', async () => {
    const monographFiles = fs.existsSync(MONOGRAPH_DIR)
      ? loadDirectoryTree(MONOGRAPH_DIR)
      : {
          'main.tex':
            '\\documentclass{book}\\begin{document}Main\\end{document}',
          'rebuttal.tex':
            '\\documentclass{article}\\begin{document}Rebuttal\\end{document}',
          'supplement.tex':
            '\\documentclass{article}\\begin{document}\\input{chapters/part_08/sec_421}\\end{document}',
          'chapters/part_08/sec_421.tex': '\\section{Supp}Proof.',
        };
    expect(Object.keys(monographFiles).length).toBeGreaterThanOrEqual(4);

    const scratchLock = new ScratchLockAdapter();
    const workspace = new ClsiRepository(tmpBaseDir, scratchLock);
    const seenArgsByJob = new Map<string, string[]>();

    const runner: ISandboxRunner = {
      name: 'mock-multi-target-runner',
      run: jest.fn(async (_cmd, args, opts) => {
        if (args.includes('-v'))
          return { exitCode: 0, stdout: 'Latexmk 4.85', stderr: '' };
        const jobArg =
          args.find((a) => a.startsWith('-jobname=')) ?? '-jobname=output';
        const jobname = jobArg.slice('-jobname='.length);
        seenArgsByJob.set(jobname, args);

        const mainFile = args[args.length - 1];
        await fsp.writeFile(
          path.join(opts.cwd, `${jobname}.pdf`),
          `PDF-FOR:${mainFile}:${jobname}`,
        );
        await fsp.writeFile(
          path.join(opts.cwd, `${jobname}.log`),
          `This is TeX, compiling ${mainFile}\nOutput written on ${jobname}.pdf.`,
        );
        const synctexEntries =
          mainFile === 'supplement.tex'
            ? [
                {
                  tag: 1,
                  file: 'supplement.tex',
                  line: 5,
                  page: 1,
                  ySp: 12000000,
                },
                {
                  tag: 2,
                  file: 'chapters/part_08/sec_421.tex',
                  line: 1,
                  page: 2,
                  ySp: 18000000,
                },
              ]
            : [
                {
                  tag: 1,
                  file: mainFile,
                  line: 5,
                  page: mainFile === 'main.tex' ? 1 : 3,
                  ySp: mainFile === 'main.tex' ? 6000000 : 24000000,
                },
              ];
        await fsp.writeFile(
          path.join(opts.cwd, `${jobname}.synctex`),
          buildMinimalSynctex(synctexEntries),
          'utf8',
        );
        return { exitCode: 0, stdout: 'Done', stderr: '' };
      }),
    };

    const compileSvc = new CompileService(
      workspace,
      new LatexmkEngine(runner),
      new CompileLogParser(),
      scratchLock,
    );
    const remoteClient = new RemoteClsiClientAdapter();
    const runtime = new ClsiRuntimeAdapter(
      workspace,
      compileSvc,
      new ClsiHealthCheck(runner, tmpBaseDir),
      remoteClient,
    );
    const compileSource = new CompileSourceService(
      undefined,
      undefined,
      undefined,
      workspace,
    );
    // Byte-bounded SyncTeX cache (2 KB cap to verify automatic byte eviction)
    const synctexSvc = new SynctexService(
      workspace,
      runtime,
      compileSource,
      2048,
    );
    const outputSvc = new OutputService(workspace, runtime);
    const lockSvc = new CompileLockService({
      maxConcurrentCompiles: 6,
      minIntervalBetweenCompilesMs: 0,
    });
    const progressEvents: Array<{ spaceId: string; payload: unknown }> = [];
    const realtime = fromPartial<RealtimeFacade>({
      broadcastCompileProgress: (sid: string, payload: unknown) => {
        progressEvents.push({ spaceId: sid, payload });
      },
    });
    const clsiService = new ClsiService(
      runtime,
      compileSource,
      new DiskUsageCleaner(tmpBaseDir, 0),
      lockSvc,
      new ClsiMetrics(),
      synctexSvc,
      new WordCountService(compileSource),
      outputSvc,
      undefined,
      realtime,
    );

    const spaceId = '0195f000-0000-7000-8000-000000000500';
    const [resMain, resRebuttal, resSupp] = await Promise.all([
      clsiService.compile(
        {
          spaceId,
          mainFile: 'main.tex',
          engine: 'xelatex',
          draft: false,
          files: monographFiles,
        },
        'usr-pi-tan',
        spaceId,
      ),
      clsiService.compile(
        {
          spaceId,
          mainFile: 'rebuttal.tex',
          engine: 'pdflatex',
          draft: false,
          files: monographFiles,
        },
        'usr-lead-linh',
        spaceId,
      ),
      clsiService.compile(
        {
          spaceId,
          mainFile: 'supplement.tex',
          engine: 'pdflatex',
          draft: true,
          files: monographFiles,
        },
        'usr-phd-elena',
        spaceId,
      ),
    ]);

    expect(
      resMain.success && Buffer.from(resMain.pdf, 'base64').toString('utf8'),
    ).toBe('PDF-FOR:main.tex:output');
    expect(
      resRebuttal.success &&
        Buffer.from(resRebuttal.pdf, 'base64').toString('utf8'),
    ).toBe('PDF-FOR:rebuttal.tex:output-rebuttal');
    expect(
      resSupp.success && Buffer.from(resSupp.pdf, 'base64').toString('utf8'),
    ).toBe('PDF-FOR:supplement.tex:output-supplement-draft');

    // Draft mode NEVER mutates supplement.tex on disk; passes -usepretex to latexmk instead
    const diskSupplement = await fsp.readFile(
      path.join(workspace.getScratchDir(spaceId), 'supplement.tex'),
      'utf8',
    );
    expect(diskSupplement).toBe(monographFiles['supplement.tex']);
    expect(diskSupplement).not.toContain(
      '\\PassOptionsToPackage{draft}{graphicx}',
    );
    expect(seenArgsByJob.get('output-supplement-draft')).toContain(
      '-usepretex=\\PassOptionsToPackage{draft}{graphicx}',
    );

    // Re-compiling main.tex with 0 edits hits disk cache for main.tex (never returns rebuttal.pdf!)
    const cachedMain = await compileSvc.execute({
      spaceId,
      mainFile: 'main.tex',
      engine: 'xelatex',
      draft: false,
      files: monographFiles,
    });
    expect(
      cachedMain.success &&
        Buffer.from(cachedMain.pdf, 'base64').toString('utf8'),
    ).toBe('PDF-FOR:main.tex:output');

    // SyncTeX isolates coordinates across main.tex, rebuttal.tex, and supplement.tex chapters
    const syncMain = await clsiService.forwardSync(
      { spaceId, file: 'main.tex', line: 5 },
      spaceId,
    );
    const syncRebuttal = await clsiService.forwardSync(
      { spaceId, file: 'rebuttal.tex', line: 5 },
      spaceId,
    );
    const syncSuppChapter = await clsiService.forwardSync(
      { spaceId, file: 'chapters/part_08/sec_421.tex', line: 1 },
      spaceId,
    );
    expect(syncMain.result?.page).toBe(1);
    expect(syncRebuttal.result?.page).toBe(3);
    expect(syncSuppChapter.result?.page).toBe(2);

    // Byte budget on SynctexService evicts oversized/older entries without exceeding 2048 bytes
    synctexSvc.synctexDiskCache.set('big-1', {
      mtimeMs: 1,
      size: 1500,
      content: 'x'.repeat(1500),
    });
    synctexSvc.synctexDiskCache.set('big-2', {
      mtimeMs: 2,
      size: 1500,
      content: 'y'.repeat(1500),
    });
    expect(synctexSvc.synctexDiskCache.currentBytes).toBeLessThanOrEqual(2048);
    expect(synctexSvc.synctexDiskCache.get('big-1')).toBeUndefined();

    // Realtime compile:progress events carry mainFile and triggeredByUserId
    expect(progressEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          spaceId,
          payload: expect.objectContaining({
            mainFile: 'rebuttal.tex',
            triggeredByUserId: 'usr-lead-linh',
          }),
        }),
      ]),
    );

    // writeCachedArtifacts waits for ScratchLockAdapter and writes atomically
    const order: string[] = [];
    const unlock = await scratchLock.acquire(
      spaceId,
      workspace.getScratchDir(spaceId),
    );
    const writePromise = workspace
      .writeCachedArtifacts(
        spaceId,
        { pdf: Buffer.from('LOCKED-CACHE').toString('base64') },
        CompileTargetKey.from({ mainFile: 'rebuttal.tex' }),
      )
      .then(() => order.push('hydrated'));
    await new Promise((r) => setTimeout(r, 70));
    order.push('releasing-lock');
    await unlock();
    await writePromise;
    expect(order).toEqual(['releasing-lock', 'hydrated']);

    // Container GC interval & remote cancel forwarding over CLSI_URLS
    expect(
      hasRemoteClsiConfig(undefined, 'http://clsi-a:3013,http://clsi-b:3013'),
    ).toBe(true);
    const containerSvc = new ContainerClsiService();
    expect(containerSvc.diskUsageCleaner.gcIntervalMs).toBe(
      DEFAULT_CONTAINER_SCRATCH_GC_INTERVAL_MS,
    );
    containerSvc.onModuleDestroy();

    const cancelCalls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      cancelCalls.push(String(input));
      return fromPartial<Response>({
        ok: true,
        json: async () => ({ success: true, cancelled: true }),
      });
    });
    const remoteCfg = fromPartial<ConfigService>({
      get: (k: string) =>
        k === 'CLSI_URLS' ? 'http://clsi-1:3013,http://clsi-2:3013' : undefined,
    });
    const remoteClsiSvc = new ClsiService(
      new ClsiRuntimeAdapter(
        workspace,
        compileSvc,
        new ClsiHealthCheck(runner, tmpBaseDir),
        new RemoteClsiClientAdapter(remoteCfg),
      ),
      compileSource,
      new DiskUsageCleaner(tmpBaseDir, 0),
      lockSvc,
      new ClsiMetrics(),
      synctexSvc,
      new WordCountService(compileSource),
      outputSvc,
    );
    expect(
      await remoteClsiSvc.cancelCompile(
        spaceId,
        'usr-pi-tan',
        spaceId,
        'rebuttal.tex',
      ),
    ).toBe(true);
    expect(cancelCalls[0]).toContain(`/cancel/${spaceId}`);
    lockSvc.onModuleDestroy();
  });

  it('[HIST-1] scales 500-file History snapshot/restore, O(F) diff + >10k-line prefix/suffix strip, and 100-space paginated dedup', async () => {
    const monographEntries = Object.entries(
      fs.existsSync(MONOGRAPH_DIR)
        ? loadDirectoryTree(MONOGRAPH_DIR)
        : Object.fromEntries(
            Array.from({ length: 500 }, (_, i) => [
              `chapters/sec_${i}.tex`,
              `\\section{S${i}}\nBody ${i}`,
            ]),
          ),
    );
    expect(monographEntries.length).toBeGreaterThanOrEqual(480);

    const spaceId = '0195f000-0000-7000-8000-000000000900';
    const pageId = '0195f000-0000-7000-8000-000000000901';
    const nodes = monographEntries.map(
      ([rel, content], idx) =>
        new PageNodeEntity({
          id: `node-${idx}`,
          projectId: spaceId,
          pageId,
          name: path.posix.basename(rel),
          path: `/${rel}`,
          type: 'DOC',
          docId: `doc-${idx}`,
          isRootDoc: rel === 'main.tex',
          sizeBytes: content.length,
        }),
    );

    // 1) Batch prefetch in SnapshotCollectorAdapter: 1 getAllDocs call, 0 N+1 getDoc calls
    const getAllDocs = jest.fn(async () =>
      monographEntries.map(([rel, content], idx) =>
        fromPartial({
          id: `doc-${idx}`,
          _id: `doc-${idx}`,
          path: `/${rel}`,
          lines: content.split(/\r?\n/),
          hash: `h-${idx}`,
        }),
      ),
    );
    const getDocShouldNotRun = jest.fn();
    const batchCollector = new SnapshotCollectorAdapter(
      fromPartial<StructureService>({ getAllNodes: async () => nodes }),
      fromPartial<DocstoreService>({ getAllDocs, getDoc: getDocShouldNotRun }),
      fromPartial<FilestoreService>({ listFiles: async () => [] }),
    );

    const collectSpy = jest.spyOn(batchCollector, 'collectCurrentState');
    const historyRepoMock = fromPartial<HistoryRepository>({
      getLatestVersion: jest.fn().mockResolvedValue(0),
      saveSnapshot: jest.fn(async (snap: Snapshot) => snap),
    });
    const snapshotSvc = new SnapshotService(historyRepoMock, batchCollector);

    // flushHistory MUST invoke collectCurrentState ONCE (not twice!)
    const flushed = await snapshotSvc.flushHistory(spaceId, 'usr-1', pageId);
    expect(flushed.flushed).toBe(true);
    expect(collectSpy).toHaveBeenCalledTimes(1);
    expect(getAllDocs).toHaveBeenCalledTimes(1);
    expect(getDocShouldNotRun).not.toHaveBeenCalled();
    expect(flushed.snapshot?.fileCount).toBe(monographEntries.length);

    // Graceful fallback when mock only implements getDoc: concurrency stays <= COLLECT_CONCURRENCY (12)
    let activeGetDocs = 0;
    let peakGetDocs = 0;
    const fallbackCollector = new SnapshotCollectorAdapter(
      fromPartial<StructureService>({
        getAllNodes: async () => nodes.slice(0, 60),
      }),
      fromPartial<DocstoreService>({
        getDoc: async (_sid: string, id: string) => {
          activeGetDocs++;
          peakGetDocs = Math.max(peakGetDocs, activeGetDocs);
          await new Promise((r) => setTimeout(r, 2));
          activeGetDocs--;
          return fromPartial({ id, lines: ['ok'], hash: `h-${id}` });
        },
      }),
    );
    const fallbackMap = await fallbackCollector.collectCurrentState(
      spaceId,
      pageId,
    );
    expect(fallbackMap.size).toBe(60);
    expect(peakGetDocs).toBeLessThanOrEqual(COLLECT_CONCURRENCY);

    // 2) SnapshotRestorerAdapter bounds 500-file restore & post-snapshot deletions to <= RESTORE_CONCURRENCY
    let activeOps = 0;
    let peakOps = 0;
    const trackOp = async <T>(val: T): Promise<T> => {
      activeOps++;
      peakOps = Math.max(peakOps, activeOps);
      await new Promise((r) => setTimeout(r, 1));
      activeOps--;
      return val;
    };
    const extraNodes = Array.from(
      { length: 40 },
      (_, i) =>
        new PageNodeEntity({
          id: `extra-${i}`,
          projectId: spaceId,
          name: `e${i}.tex`,
          path: `/extra/e${i}.tex`,
          type: 'DOC',
          docId: `ed-${i}`,
        }),
    );
    const restorer = new SnapshotRestorerAdapter(
      fromPartial<StructureService>({
        getAllNodes: async () => [...nodes, ...extraNodes],
        deleteNode: async () => trackOp(undefined),
        mkdirp: async () => undefined,
      }),
      fromPartial<DocstoreService>({
        updateDoc: async () => trackOp(fromPartial({ rev: 2, modified: true })),
      }),
    );
    const snapV1 = Snapshot.create({
      projectId: spaceId,
      spaceId,
      pageId,
      version: 1,
      files: await batchCollector.collectCurrentState(spaceId, pageId),
    });
    const restoreRes = await restorer.restoreToState(spaceId, snapV1, pageId);
    expect(restoreRes.restoredFilesCount).toBe(monographEntries.length);
    expect(peakOps).toBeLessThanOrEqual(RESTORE_CONCURRENCY);

    // 3) DiffEngine: O(F) rename matching on 500 files + >10k-line prefix/suffix strip + >2k-char word-diff guard
    const renamedMap = new Map<string, FileSnapshotVo>();
    for (const [p, vo] of snapV1.files.entries()) {
      const targetPath = p.startsWith('/chapters/')
        ? p.replace('/chapters/', '/archived_chapters/')
        : p;
      renamedMap.set(
        targetPath,
        FileSnapshotVo.createDoc(
          targetPath,
          vo.docId ?? 'd',
          vo.lines ?? [''],
          vo.hash,
          vo.isRootDoc,
        ),
      );
    }
    const snapV2 = Snapshot.create({
      projectId: spaceId,
      spaceId,
      pageId,
      version: 2,
      files: renamedMap,
    });
    const diffEngine = new DiffEngine();
    const t0 = performance.now();
    const snapshotDiffs = diffEngine.compareSnapshots(snapV1, snapV2);
    expect(performance.now() - t0).toBeLessThan(250);
    expect(snapshotDiffs.every((d) => d.status === 'renamed')).toBe(true);

    const prefix = Array.from({ length: 6_000 }, (_, i) => `prefix line ${i}`);
    const suffix = Array.from({ length: 6_000 }, (_, i) => `suffix line ${i}`);
    const longOldLine = `telemetry_${'a'.repeat(1_200)}_v1`;
    const longNewLine = `telemetry_${'b'.repeat(1_200)}_v2`;
    const hugeDiff = diffEngine.diffText(
      [...prefix, 'short old line', longOldLine, ...suffix],
      [...prefix, 'short new line', longNewLine, ...suffix],
    );
    expect(hugeDiff.deletions).toBe(2);
    expect(hugeDiff.additions).toBe(2);
    expect(hugeDiff.hunks).toHaveLength(1);
    const deletedLines = hugeDiff.hunks[0].lines.filter(
      (l) => l.type === 'deleted',
    );
    expect(deletedLines[0].words).toBeDefined();
    expect(deletedLines[1].words).toBeUndefined(); // >2,000 combined chars skipped diffWordsWithSpace

    // 4) Paginated global deduplicateIdenticalAutoSnapshots processes 250 spaces in batches of 100
    const allSpaces = Array.from(
      { length: 250 },
      (_, i) => `space-${String(i + 1).padStart(4, '0')}`,
    );
    const distinctBatchSizes: number[] = [];
    const deletedIds: string[] = [];
    const pagedPrisma = fromPartial<PrismaService>({
      pageSnapshot: fromPartial({
        findMany: jest.fn(
          async (args: {
            where?: { spaceId?: { gt?: string; in?: string[] } };
            distinct?: string[];
            take?: number;
          }) => {
            if (args.distinct?.includes('spaceId')) {
              const gt = args.where?.spaceId?.gt;
              const filtered = gt ? allSpaces.filter((s) => s > gt) : allSpaces;
              const slice = filtered.slice(
                0,
                args.take ?? DEDUP_SPACE_BATCH_SIZE,
              );
              distinctBatchSizes.push(slice.length);
              return slice.map((s) => ({ spaceId: s }));
            }
            const inSpaces = args.where?.spaceId?.in ?? [];
            return inSpaces.flatMap((s) => [
              {
                id: `${s}-v1`,
                spaceId: s,
                pageId: 'p1',
                isAutomatic: true,
                labels: [],
                files: [
                  { pathname: '/main.tex', kind: 'doc', contentHash: 'h1' },
                ],
              },
              {
                id: `${s}-v2-dup`,
                spaceId: s,
                pageId: 'p1',
                isAutomatic: true,
                labels: [],
                files: [
                  { pathname: '/main.tex', kind: 'doc', contentHash: 'h1' },
                ],
              },
            ]);
          },
        ),
        deleteMany: jest.fn(
          async ({ where }: { where: { id: { in: string[] } } }) => {
            deletedIds.push(...where.id.in);
            return { count: where.id.in.length };
          },
        ),
      }),
    });
    const pagedRepo = new HistoryRepository(pagedPrisma);
    const removedCount = await pagedRepo.deduplicateIdenticalAutoSnapshots();
    expect(distinctBatchSizes).toEqual([100, 100, 50]);
    expect(removedCount).toBe(250);
    expect(deletedIds).toHaveLength(250);
  });
});
