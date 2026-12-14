import { fromPartial } from '@total-typescript/shoehorn';
import type { Prisma } from '@prisma/client';
import { PDFDocument, PDFName } from 'pdf-lib';
import type { HttpClient } from '@/modules/library/core';
import { LIBRARY_EVENT_TYPES } from '@/modules/library/core';
import { SearchQueryEngine } from '@/modules/library/core/domain/search-query.domain';
import { SsrfGuardService } from '@/modules/library/core/services/ssrf-guard.service';
import { PdfBakerService } from '@/modules/library/citation/services/pdf-baker.service';
import type { AnnotationsRepository } from '@/modules/library/extraction/repositories/annotations.repository';
import type { AttachmentsRepository } from '@/modules/library/extraction/repositories/attachments.repository';
import { ItemLifecycleSubscriber } from '@/modules/library/extraction/services/item-lifecycle.subscriber';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { OpenAlexProvider } from '@/modules/library/ingestion/providers/openalex.provider';
import { DuplicateMergeRepository } from '@/modules/library/ingestion/repositories/duplicate-merge.repository';
import type { RetractionRepository } from '@/modules/library/ingestion/repositories/retraction.repository';
import { RetractionDatabaseService } from '@/modules/library/ingestion/services/retraction-database.service';
import { ProviderFetchError } from '@/modules/library/ingestion/types/metadata.types';

describe('Library Audit Regressions — Security, Concurrency, Ingestion & Export', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('blocks IPv4-mapped, NAT64, 6to4, ULA, and link-local IPv6 SSRF bypass addresses', () => {
    const guard = new SsrfGuardService();
    const disallowed = [
      '0::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '64:ff9b::7f00:1',
      '64:ff9b:1::7f00:1',
      '2002:7f00:1::',
      'fc00::1',
      'fe80::1',
      '127.0.0.1',
    ];
    for (const ip of disallowed) {
      expect(guard.isPrivateOrReservedIp(ip)).toBe(true);
    }

    expect(guard.isPrivateOrReservedIp('1.1.1.1')).toBe(false);
    expect(guard.isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('rejects ReDoS nested quantifiers and overlapping alternations while parsing safe search regexes', () => {
    expect(SearchQueryEngine.isSafeRegex('(a+)+b')).toBe(false);
    expect(SearchQueryEngine.isSafeRegex('(.*)*x')).toBe(false);
    expect(SearchQueryEngine.isSafeRegex('(ab|ac)+$')).toBe(false);
    expect(SearchQueryEngine.parseSafeRegex('/(a+)+b/i')).toBeNull();

    const safe = SearchQueryEngine.parseSafeRegex(
      '/transformer\\s+attention/i',
    );
    expect(safe).toBeInstanceOf(RegExp);
    expect(safe?.test('Transformer attention mechanisms')).toBe(true);
  });

  it('strips donor contributor primary keys during merge so createMany never hits P2002', async () => {
    const repo = new DuplicateMergeRepository();
    const createdRows: Array<Record<string, unknown>> = [];
    const tx = fromPartial<Prisma.TransactionClient>({
      contributor: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn(async (args: { data: unknown }) => {
          const rows = Array.isArray(args.data) ? args.data : [args.data];
          for (const row of rows) {
            if (row && typeof row === 'object') {
              createdRows.push(row as Record<string, unknown>);
            }
          }
          return { count: rows.length };
        }),
      },
    });

    await repo.syncMergedContributors(
      tx,
      'primary-1',
      [
        {
          id: 'donor-pk-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          creatorType: 'author',
        },
      ],
      [],
    );

    expect(createdRows).toHaveLength(1);
    expect(createdRows[0].id).toBeUndefined();
    expect(createdRows[0].itemId).toBe('primary-1');
    expect(createdRows[0].firstName).toBe('Ada');
  });

  it('throws ProviderFetchError and cancels response stream when OpenAlex batch DOI lookup hits 429 or 503', async () => {
    for (const status of [429, 503]) {
      const cancelSpy = jest.fn().mockResolvedValue(undefined);
      const httpClient = fromPartial<HttpClient>({
        request: jest.fn().mockResolvedValue({
          response: fromPartial<Response>({
            ok: false,
            status,
            headers: new Headers(status === 429 ? { 'Retry-After': '15' } : {}),
            body: fromPartial<ReadableStream<Uint8Array>>({
              cancel: cancelSpy,
            }),
          }),
        }),
      });

      const provider = new OpenAlexProvider(httpClient);
      await expect(
        provider.resolveDoiBatch(['10.1038/test-batch']),
      ).rejects.toThrow(ProviderFetchError);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    }
  });

  it('updates active Bloom filter on saveRetraction so evicted DOIs are not falsely marked clean', async () => {
    const savedRecords = new Map<
      string,
      {
        doi: string;
        isRetracted: boolean;
        noticeType: string;
        reason: string;
        noticeUrl: string | null;
        retractionDate: Date | null;
        source: string;
      }
    >();

    const repo = fromPartial<RetractionRepository>({
      findRetractionRecordsForMemoryIndex: jest.fn().mockResolvedValue([]),
      findAllRetractionIdentifiersForBloom: jest.fn().mockResolvedValue([]),
      upsertRetractionRecord: jest.fn(async (args) => {
        const doi = args.where.doi;
        savedRecords.set(doi, {
          doi,
          isRetracted: true,
          noticeType: args.create.noticeType ?? 'retraction',
          reason: args.create.reason ?? '',
          noticeUrl: args.create.noticeUrl ?? null,
          retractionDate: args.create.retractionDate ?? null,
          source: args.create.source ?? 'crossref',
        });
        return {};
      }),
      findRetractionRecordByDoi: jest.fn(
        async (doi: string) => savedRecords.get(doi) ?? null,
      ),
    });

    const service = new RetractionDatabaseService(repo);
    service.onModuleInit();

    await service.saveRetraction('10.1000/zero-day-retraction', {
      nature: 'retraction',
      reason: 'Data fabrication',
      source: 'crossref',
    });

    const paddingBatch = Array.from(
      { length: RetractionDatabaseService.MAX_MEMORY_INDEX_ENTRIES + 5 },
      (_, idx) => ({
        doi: `10.1000/bulk-${idx}`,
        nature: 'retraction' as const,
        reason: 'Bulk seed',
        source: 'retraction_watch' as const,
      }),
    );
    await service.importRecords(paddingBatch);

    const lookup = await service.checkRetraction('10.1000/zero-day-retraction');
    expect(lookup).not.toBe(false);
    expect(lookup).toMatchObject({
      nature: 'retraction',
      reason: 'Data fabrication',
    });
  });

  it('burns annotations using 0-based pageIndex by default and supports oneBasedPageIndex mapping', async () => {
    const baker = new PdfBakerService();
    const pdf = await PDFDocument.create();
    pdf.addPage([400, 600]);
    pdf.addPage([400, 600]);
    const inputBytes = await pdf.save();

    const zeroBasedBytes = await baker.burnAnnotationsToPdf(inputBytes, [
      {
        type: 'highlight',
        color: '#ffff00',
        pageIndex: 0,
        rectCoords: [[0.1, 0.1, 0.4, 0.2]],
      },
    ]);
    const zeroDoc = await PDFDocument.load(zeroBasedBytes);
    expect(zeroDoc.getPages()[0].node.get(PDFName.of('Annots'))).toBeDefined();
    expect(
      zeroDoc.getPages()[1].node.get(PDFName.of('Annots')),
    ).toBeUndefined();

    const oneBasedBytes = await baker.burnAnnotationsToPdf(
      inputBytes,
      [
        {
          type: 'highlight',
          color: '#00ff00',
          pageIndex: 2,
          rectCoords: [[0.1, 0.1, 0.4, 0.2]],
        },
      ],
      { oneBasedPageIndex: true },
    );
    const oneDoc = await PDFDocument.load(oneBasedBytes);
    expect(oneDoc.getPages()[0].node.get(PDFName.of('Annots'))).toBeUndefined();
    expect(oneDoc.getPages()[1].node.get(PDFName.of('Annots'))).toBeDefined();
  });

  it('deletes storage in handleItemPurged only when storageDeletedInTx is false', async () => {
    const deleteFile = jest.fn().mockResolvedValue(undefined);
    const subscriber = new ItemLifecycleSubscriber(
      fromPartial<AttachmentsRepository>({
        findMany: jest.fn().mockResolvedValue([]),
        deleteManyByItemId: jest.fn().mockResolvedValue({ count: 0 }),
      }),
      fromPartial<AnnotationsRepository>({
        deleteManyByItemId: jest.fn().mockResolvedValue({ count: 0 }),
      }),
      fromPartial<IFilesPort>({ deleteFile }),
    );

    await subscriber.handleItemPurged({
      eventType: LIBRARY_EVENT_TYPES.ITEM_PURGED,
      id: 'item-1',
      spaceId: 'user-1',
      cascadedInTx: false,
      storageDeletedInTx: false,
      filePaths: ['file-uncleaned'],
    });
    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith('file-uncleaned', {
      spaceId: 'user-1',
    });

    deleteFile.mockClear();
    await subscriber.handleItemPurged({
      eventType: LIBRARY_EVENT_TYPES.ITEM_PURGED,
      id: 'item-2',
      spaceId: 'user-1',
      cascadedInTx: true,
      storageDeletedInTx: true,
      filePaths: ['file-already-deleted'],
    });
    expect(deleteFile).not.toHaveBeenCalled();
  });
});
