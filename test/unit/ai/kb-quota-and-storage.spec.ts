import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService, RedisCacheService } from '@/core';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { AccessRepository } from '@/modules/ai/access/access.repository';
import { AccessService } from '@/modules/ai/access/services/access.service';
import { DocumentAccessService } from '@/modules/ai/access/services/document.service';
import { SpaceAccessService } from '@/modules/ai/access/services/space.service';
import { ChatRepository } from '@/modules/ai/chat/chat.repository';
import { sanitizePersistedAttachments } from '@/modules/ai/chat/mappers/session.mapper';
import { SessionService } from '@/modules/ai/chat/services/session.service';
import type { IAiEnginePort } from '@/modules/ai/engine/engine.port';
import {
  DENSE_VECTOR_BYTES,
  HNSW_GRAPH_BYTES,
  MEAN_CHUNKS_PER_DOCUMENT,
  NET_TEXT_BYTES_PER_CHUNK,
  POINT_PAYLOAD_INDEX_RAM_BYTES,
  QDRANT_RAM_BYTES_PER_CHUNK,
  SPARSE_BM25_BYTES,
  computeSpaceKnowledgeQuota,
  estimateDocumentChunks,
} from '@/modules/ai/knowledge/domain/kb-quota.policy';
import { KnowledgeRepository } from '@/modules/ai/knowledge/knowledge.repository';
import { KnowledgeIngestService } from '@/modules/ai/knowledge/services/ingest.service';
import { KnowledgeService } from '@/modules/ai/knowledge/services/knowledge.service';

describe('Dual-Scope File Storage Vault vs Knowledge Base Vector Quota', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const spaceId = '11111111-1111-4111-8111-111111111111';
  const chatId = '22222222-2222-4222-8222-222222222222';
  const blobId = '33333333-3333-4333-8333-333333333333';

  it('derives Qdrant per-chunk RAM and proportional Space KB quotas from storage ceiling', () => {
    expect(DENSE_VECTOR_BYTES).toBe(4096);
    expect(HNSW_GRAPH_BYTES).toBe(160);
    expect(SPARSE_BM25_BYTES).toBe(1536);
    expect(POINT_PAYLOAD_INDEX_RAM_BYTES).toBe(352);
    expect(QDRANT_RAM_BYTES_PER_CHUNK).toBe(6144);
    expect(NET_TEXT_BYTES_PER_CHUNK).toBe(1344);
    expect(MEAN_CHUNKS_PER_DOCUMENT).toBe(32);

    const freeTier = computeSpaceKnowledgeQuota(500 * 1024 * 1024);
    expect(freeTier.maxVectorRamBytes).toBe(24 * 1024 * 1024);
    expect(freeTier.maxKbChunks).toBe(4096);
    expect(freeTier.maxKbDocuments).toBe(128);

    const defaultSpace = computeSpaceKnowledgeQuota(5 * 1024 * 1024 * 1024);
    expect(defaultSpace.maxKbChunks).toBe(26214);
    expect(defaultSpace.maxKbDocuments).toBe(819);

    const largeLab = computeSpaceKnowledgeQuota(50 * 1024 * 1024 * 1024);
    expect(largeLab.maxVectorRamBytes).toBe(768 * 1024 * 1024);
    expect(largeLab.maxKbChunks).toBe(131072);
    expect(largeLab.maxKbDocuments).toBe(4096);

    // Pre-admission estimator detects plain-text chunk bombs accurately
    expect(estimateDocumentChunks(1_344_000, 'text/plain', 'giant.txt')).toBe(
      1000,
    );
    expect(
      estimateDocumentChunks(2_688_000, 'application/pdf', 'paper.pdf'),
    ).toBe(100);
  });

  it('routes chat uploads and images through FilesPort (SpaceQuota) defaulting to ephemeral RAM-only and supporting promote/demote KB', async () => {
    const fileRows = new Map<
      string,
      {
        id: string;
        spaceId: string;
        createdById: string;
        filename: string;
        mimeType: string;
        size: bigint;
        blobId: string | null;
        metadata: unknown;
        createdAt: Date;
      }
    >();

    const mockRepo = fromPartial<KnowledgeRepository>({
      countChatFiles: jest.fn().mockResolvedValue(0),
      createAiFileNode: jest.fn(async (input) => {
        const rec = {
          ...input,
          createdAt: new Date(),
        };
        fileRows.set(input.id, rec);
        return rec;
      }),
      updateFileMetadata: jest.fn(async (id, metadata) => {
        const existing = fileRows.get(id);
        if (existing) existing.metadata = metadata;
      }),
      listSpaceFiles: jest.fn(async () => Array.from(fileRows.values())),
      findOwnedFileByDocId: jest.fn(
        async (docId) => fileRows.get(docId) ?? null,
      ),
      softDeleteFileNode: jest.fn(async (id) => {
        fileRows.delete(id);
      }),
    });

    const mockEngine = fromPartial<IAiEnginePort>({
      ingestDocument: jest.fn(async (req) => ({
        space_id: req.spaceId,
        source_type: req.sourceType,
        source_id: req.sourceId,
        title: req.title ?? req.filename,
        pages_parsed: 3,
        chunks_indexed: 12,
      })),
      deleteKnowledgeSource: jest.fn().mockResolvedValue({ deleted: true }),
      searchKnowledge: jest.fn().mockResolvedValue([]),
    });

    const mockFilesPort = fromPartial<IFilesPort>({
      getQuota: jest.fn().mockResolvedValue({
        spaceId,
        usedBytes: 1024n,
        maxBytes: 500n * 1024n * 1024n,
        updatedAt: new Date(),
      }),
      uploadFile: jest.fn(async (input) => ({
        fileId: blobId,
        blobId,
        url: `/api/v1/files/${blobId}/content`,
        path: `blobs/${blobId}`,
        filename: input.filename,
        size: input.buffer.length,
        mimeType: input.mimeType,
        isDeduplicated: false,
      })),
      readOwnedFile: jest.fn(async () => ({
        fileId: blobId,
        filename: 'notes.pdf',
        mimeType: 'application/pdf',
        size: 128,
        storageKey: `blobs/${blobId}`,
        contentUrl: `/api/v1/files/${blobId}/content`,
        buffer: Buffer.from('%PDF-1.4 sample content'),
      })),
      detachBlobRef: jest.fn().mockResolvedValue(true),
    });

    const mockAccess = fromPartial<AccessService>({
      resolveSpace: jest.fn().mockResolvedValue({
        spaceId,
        projectId: null,
        isPersonalScope: true,
      }),
      verifyChatOwnership: jest.fn().mockResolvedValue(undefined),
    });

    const ingestService = new KnowledgeIngestService(
      mockRepo,
      mockEngine,
      mockAccess,
      undefined,
      undefined,
      mockFilesPort,
    );
    const knowledgeService = new KnowledgeService(
      mockRepo,
      mockEngine,
      mockAccess,
      mockFilesPort,
    );

    // 1. Upload document into chat -> saved in FilesPort + marked ephemeral=true
    const docUpload = await ingestService.ingestUploadedBuffer(
      userId,
      Buffer.from('%PDF-1.4 test doc'),
      'application/pdf',
      'paper.pdf',
      { spaceId, chatId },
    );
    expect(docUpload.status).toBe('ephemeral');
    expect(docUpload.kb_indexed).toBe(false);
    expect(docUpload.file_id).toBe(blobId);
    expect(mockFilesPort.uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerType: 'ai_file_node',
        ownerId: docUpload.id,
      }),
    );
    expect(mockEngine.ingestDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'file',
        sourceId: blobId,
        metadata: expect.objectContaining({ ephemeral: true }),
      }),
    );

    // 2. Upload image -> consumes SpaceQuota but skips vector ingest
    const imgUpload = await ingestService.ingestUploadedBuffer(
      userId,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      'image/png',
      'figure.png',
      { spaceId, chatId },
    );
    expect(imgUpload.status).toBe('media');
    expect(imgUpload.kind).toBe('image');
    expect(mockEngine.ingestDocument).toHaveBeenCalledTimes(1);

    // 3. Quota summary reflects 0 KB docs/chunks while Storage holds files
    const quotaBefore = await knowledgeService.getQuotaSummary(userId, spaceId);
    expect(quotaBefore.kbDocsUsed).toBe(0);
    expect(quotaBefore.kbChunksUsed).toBe(0);
    expect(quotaBefore.kbDocsMax).toBe(128);
    expect(quotaBefore.kbChunksMax).toBe(4096);

    // 4. Promote document to KB -> indexes vectors without ephemeral flag
    const promoted = await ingestService.promoteToKnowledgeBase(
      userId,
      docUpload.id,
      spaceId,
    );
    expect(promoted.kb_indexed).toBe(true);
    expect(promoted.status).toBe('indexed');
    const quotaAfter = await knowledgeService.getQuotaSummary(userId, spaceId);
    expect(quotaAfter.kbDocsUsed).toBe(1);
    expect(quotaAfter.kbChunksUsed).toBe(12);

    // 5. Demote from KB -> removes Qdrant vectors but keeps FileNode & Blob
    const demoted = await ingestService.removeFromKnowledgeBase(
      userId,
      docUpload.id,
      spaceId,
    );
    expect(demoted.kb_indexed).toBe(false);
    expect(demoted.status).toBe('ephemeral');
    expect(mockEngine.deleteKnowledgeSource).toHaveBeenCalledWith(
      spaceId,
      'file',
      blobId,
    );

    // 6. Delete ephemeral upload -> skips Qdrant delete and refunds SpaceQuota via detachBlobRef
    await knowledgeService.deleteDocument(userId, docUpload.id, spaceId);
    expect(mockFilesPort.detachBlobRef).toHaveBeenCalledWith(
      'ai_file_node',
      docUpload.id,
    );
  });

  it('rejects KB promotion exceeding remaining chunk quota and rolls back Qdrant vectors', async () => {
    const existingKbRows = Array.from({ length: 1 }, () => ({
      id: 'existing-1',
      spaceId,
      createdById: userId,
      filename: 'big.pdf',
      mimeType: 'application/pdf',
      size: 1000n,
      blobId: '44444444-4444-4444-8444-444444444444',
      metadata: {
        aiUploaded: true,
        ragStatus: 'indexed',
        ragDocId: '44444444-4444-4444-8444-444444444444',
        chunkCount: 4090,
      },
      createdAt: new Date(),
    }));
    const targetRow = {
      id: 'doc-over',
      spaceId,
      createdById: userId,
      filename: 'small-binary.pdf',
      mimeType: 'application/pdf',
      size: 5000n,
      blobId,
      metadata: {
        aiUploaded: true,
        blobId,
        ragStatus: 'ephemeral',
      },
      createdAt: new Date(),
    };

    const mockRepo = fromPartial<KnowledgeRepository>({
      listSpaceFiles: jest
        .fn()
        .mockResolvedValue([...existingKbRows, targetRow]),
      findOwnedFileByDocId: jest.fn().mockResolvedValue(targetRow),
    });
    const mockEngine = fromPartial<IAiEnginePort>({
      ingestDocument: jest.fn().mockResolvedValue({
        space_id: spaceId,
        source_type: 'file',
        source_id: blobId,
        title: 'small-binary.pdf',
        pages_parsed: 2,
        chunks_indexed: 20, // pushes total to 4110 > 4096
      }),
      deleteKnowledgeSource: jest.fn().mockResolvedValue({ deleted: true }),
    });
    const mockFilesPort = fromPartial<IFilesPort>({
      getQuota: jest.fn().mockResolvedValue({
        spaceId,
        usedBytes: 0n,
        maxBytes: 500n * 1024n * 1024n,
        updatedAt: new Date(),
      }),
      readOwnedFile: jest.fn().mockResolvedValue({
        fileId: blobId,
        filename: 'small-binary.pdf',
        mimeType: 'application/pdf',
        size: 5000,
        storageKey: 'blobs/x',
        contentUrl: '/x',
        buffer: Buffer.from('%PDF-1.4'),
      }),
    });
    const mockAccess = fromPartial<AccessService>({
      resolveSpace: jest.fn().mockResolvedValue({
        spaceId,
        projectId: null,
        isPersonalScope: true,
      }),
    });

    const ingestService = new KnowledgeIngestService(
      mockRepo,
      mockEngine,
      mockAccess,
      undefined,
      undefined,
      mockFilesPort,
    );

    await expect(
      ingestService.promoteToKnowledgeBase(userId, 'doc-over', spaceId),
    ).rejects.toThrow(BadRequestException);
    expect(mockEngine.deleteKnowledgeSource).toHaveBeenCalledWith(
      spaceId,
      'file',
      blobId,
    );
  });

  it('strips base64 images when fileId exists, refunds quota on chat delete while sparing KB docs, and resolves ephemeral swap-in blobs', async () => {
    const sanitized = sanitizePersistedAttachments([
      {
        id: 'img-node-1',
        fileId: blobId,
        sourceType: 'image',
        name: 'plot.png',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAA',
      },
    ]) as Array<{ imageDataUrl?: string }>;
    expect(sanitized[0]?.imageDataUrl).toBe(`/api/v1/files/${blobId}/content`);

    const updateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const mockPrisma = fromPartial<PrismaService>({
      aiChat: {
        findFirst: jest.fn().mockResolvedValue({
          id: chatId,
          createdById: userId,
          spaceId,
          title: 'Test',
          messages: [],
        }),
        delete: jest.fn().mockResolvedValue({ id: chatId }),
      },
      fileNode: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'eph-node-1', metadata: { ragStatus: 'ephemeral' } },
          { id: 'kb-node-1', metadata: { ragStatus: 'indexed' } },
        ]),
        updateMany: updateManyMock,
      },
    });
    const chatRepo = new ChatRepository(mockPrisma);
    const mockFilesPort = fromPartial<IFilesPort>({
      detachBlobRef: jest.fn().mockResolvedValue(true),
    });
    const mockSpace = fromPartial<SpaceAccessService>({
      resolveSpace: jest.fn().mockResolvedValue({ spaceId, projectId: null }),
    });
    const sessionService = new SessionService(
      chatRepo,
      mockSpace,
      fromPartial<RedisCacheService>({ del: jest.fn().mockResolvedValue(1) }),
      undefined,
      mockFilesPort,
    );

    await sessionService.deleteChat(chatId, userId);
    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['eph-node-1'] } },
      }),
    );
    expect(mockFilesPort.detachBlobRef).toHaveBeenCalledTimes(1);
    expect(mockFilesPort.detachBlobRef).toHaveBeenCalledWith(
      'ai_file_node',
      'eph-node-1',
    );

    // Resolving chat message after app restart turns ephemeral FileNode into lazy swap-in file source
    const accessRepo = fromPartial<AccessRepository>({
      findStorageFilesMetadata: jest.fn().mockResolvedValue([
        {
          id: 'eph-node-1',
          blobId,
          filename: 'saved-upload.pdf',
          metadata: { ragStatus: 'ephemeral', blobId },
        },
      ]),
      findLibraryItemsWithAttachments: jest.fn().mockResolvedValue([]),
    });
    const docAccess = new DocumentAccessService(accessRepo, mockSpace);
    const resolved = await docAccess.resolveChatDocuments(
      ['eph-node-1'],
      [{ kind: 'upload', title: 'saved-upload.pdf', source_id: 'eph-node-1' }],
      { userId, spaceId, isPersonalScope: true },
    );
    expect(resolved.resolvedDocumentIds).toEqual([blobId]);
    expect(resolved.enrichedSources[0]).toEqual(
      expect.objectContaining({
        kind: 'upload',
        source_id: blobId,
        source_type: 'file',
        file_id: blobId,
        indexed: false,
        ephemeral: true,
      }),
    );
  });

  it('enforces shared Project KB vs private chat upload visibility and 4-role project RBAC', async () => {
    const projectId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const projSpaceId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const coordId = '22222222-2222-4222-8222-222222222222';
    const contribId = '33333333-3333-4333-8333-333333333333';
    const reviewerId = '44444444-4444-4444-8444-444444444444';

    const contribPrivateId = 'node-contrib-priv';
    const contribKbId = 'node-contrib-kb';
    const ownerKbId = 'node-owner-kb';
    const reviewerPrivId = 'node-rev-priv';

    const rows = new Map([
      [
        contribPrivateId,
        {
          id: contribPrivateId,
          spaceId: projSpaceId,
          createdById: contribId,
          filename: 'draft.pdf',
          mimeType: 'application/pdf',
          size: 512n,
          blobId: 'blob-contrib-priv',
          metadata: {
            aiUploaded: true,
            ragStatus: 'ephemeral',
            blobId: 'blob-contrib-priv',
          },
          createdAt: new Date(),
        },
      ],
      [
        contribKbId,
        {
          id: contribKbId,
          spaceId: projSpaceId,
          createdById: contribId,
          filename: 'shared-spec.pdf',
          mimeType: 'application/pdf',
          size: 1024n,
          blobId: 'blob-contrib-kb',
          metadata: {
            aiUploaded: true,
            ragStatus: 'indexed',
            ragDocId: 'blob-contrib-kb',
            blobId: 'blob-contrib-kb',
          },
          createdAt: new Date(),
        },
      ],
      [
        ownerKbId,
        {
          id: ownerKbId,
          spaceId: projSpaceId,
          createdById: ownerId,
          filename: 'project-charter.pdf',
          mimeType: 'application/pdf',
          size: 2048n,
          blobId: 'blob-owner-kb',
          metadata: {
            aiUploaded: true,
            ragStatus: 'indexed',
            ragDocId: 'blob-owner-kb',
            blobId: 'blob-owner-kb',
          },
          createdAt: new Date(),
        },
      ],
      [
        reviewerPrivId,
        {
          id: reviewerPrivId,
          spaceId: projSpaceId,
          createdById: reviewerId,
          filename: 'review-notes.pdf',
          mimeType: 'application/pdf',
          size: 256n,
          blobId: 'blob-rev-priv',
          metadata: {
            aiUploaded: true,
            ragStatus: 'ephemeral',
            blobId: 'blob-rev-priv',
          },
          createdAt: new Date(),
        },
      ],
    ]);

    const roleByUser: Record<string, string> = {
      [ownerId]: 'owner',
      [coordId]: 'coordinator',
      [contribId]: 'contributor',
      [reviewerId]: 'reviewer',
    };
    const mockPrisma = fromPartial<PrismaService>({
      space: {
        findFirst: jest.fn().mockResolvedValue({
          id: projSpaceId,
          type: 'project',
          ownerUserId: null,
          projectId,
        }),
      },
      project: {
        findFirst: jest.fn(async (args) => {
          const clauses = (
            args as {
              where?: {
                AND?: Array<{
                  OR?: Array<{ members?: { some?: { userId?: string } } }>;
                }>;
              };
            }
          )?.where?.AND;
          const uid = clauses?.[0]?.OR?.[1]?.members?.some?.userId ?? '';
          return {
            id: projectId,
            createdById: ownerId,
            space: { id: projSpaceId },
            members: uid === ownerId ? [] : [{ role: roleByUser[uid] }],
          };
        }),
      },
      fileNode: {
        findMany: jest.fn(async () => Array.from(rows.values())),
      },
      libraryItem: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    });
    const accessRepo = new AccessRepository(mockPrisma);
    const spaceAccess = new SpaceAccessService(accessRepo);
    const docAccess = new DocumentAccessService(accessRepo, spaceAccess);

    const mockRepo = fromPartial<KnowledgeRepository>({
      listSpaceFiles: jest.fn(async () => Array.from(rows.values())),
      findOwnedFileByDocId: jest.fn(async (docId) => rows.get(docId) ?? null),
      updateFileMetadata: jest.fn(async (id, meta) => {
        const rec = rows.get(id);
        if (rec) rec.metadata = meta;
      }),
      softDeleteFileNode: jest.fn(async (id) => {
        rows.delete(id);
      }),
    });
    const mockEngine = fromPartial<IAiEnginePort>({
      ingestDocument: jest.fn(async (req) => ({
        space_id: req.spaceId,
        source_type: req.sourceType,
        source_id: req.sourceId,
        title: req.filename,
        pages_parsed: 1,
        chunks_indexed: 4,
      })),
      deleteKnowledgeSource: jest.fn().mockResolvedValue({ deleted: true }),
      searchKnowledge: jest.fn().mockResolvedValue([]),
    });
    const mockFilesPort = fromPartial<IFilesPort>({
      getQuota: jest.fn().mockResolvedValue({
        spaceId: projSpaceId,
        usedBytes: 0n,
        maxBytes: 500n * 1024n * 1024n,
        updatedAt: new Date(),
      }),
      uploadFile: jest.fn(async (input) => ({
        fileId: 'blob-new',
        blobId: 'blob-new',
        url: '/api/v1/files/blob-new/content',
        path: 'blobs/new',
        filename: input.filename,
        size: input.buffer.length,
        mimeType: input.mimeType,
        isDeduplicated: false,
      })),
      readOwnedFile: jest.fn(async () => ({
        fileId: 'blob-rev-priv',
        filename: 'file.pdf',
        mimeType: 'application/pdf',
        size: 128,
        storageKey: 'blobs/x',
        contentUrl: '/x',
        buffer: Buffer.from('%PDF-1.4'),
      })),
      detachBlobRef: jest.fn().mockResolvedValue(true),
    });
    const accessService = new AccessService(spaceAccess, docAccess, accessRepo);
    const ingestService = new KnowledgeIngestService(
      mockRepo,
      mockEngine,
      accessService,
      undefined,
      undefined,
      mockFilesPort,
    );
    const knowledgeService = new KnowledgeService(
      mockRepo,
      mockEngine,
      accessService,
      mockFilesPort,
    );

    // Owner sees both KB docs, does NOT see Contributor/Reviewer private chat uploads
    const ownerDocs = await knowledgeService.getDocuments(ownerId, projSpaceId);
    expect(ownerDocs.map((d) => d.id).sort()).toEqual(
      [contribKbId, ownerKbId].sort(),
    );
    await expect(
      knowledgeService.getDocumentContent(
        ownerId,
        contribPrivateId,
        projSpaceId,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      knowledgeService.deleteDocument(ownerId, contribPrivateId, projSpaceId),
    ).rejects.toThrow(ForbiddenException);

    // Owner cannot attach Contributor's private ephemeral file via forged ID, while Contributor can
    const forged = await docAccess.resolveChatDocuments(
      [contribPrivateId],
      undefined,
      { userId: ownerId, spaceId: projSpaceId, isPersonalScope: false },
    );
    expect(forged.resolvedDocumentIds).toEqual([]);
    const ownResolved = await docAccess.resolveChatDocuments(
      [contribPrivateId],
      undefined,
      { userId: contribId, spaceId: projSpaceId, isPersonalScope: false },
    );
    expect(ownResolved.resolvedDocumentIds).toEqual(['blob-contrib-priv']);

    // Reviewer can upload private Session RAM file, but blocked on promoteToKb/demote/delete KB
    await expect(
      ingestService.ingestUploadedBuffer(
        reviewerId,
        Buffer.from('%PDF-1.4'),
        'application/pdf',
        'r.pdf',
        { spaceId: projSpaceId, promoteToKb: true },
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      ingestService.promoteToKnowledgeBase(
        reviewerId,
        reviewerPrivId,
        projSpaceId,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      ingestService.removeFromKnowledgeBase(
        reviewerId,
        contribKbId,
        projSpaceId,
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      knowledgeService.deleteDocument(reviewerId, ownerKbId, projSpaceId),
    ).rejects.toThrow(ForbiddenException);

    // Contributor can demote/promote own doc, blocked from modifying Owner's KB doc
    await expect(
      ingestService.removeFromKnowledgeBase(contribId, ownerKbId, projSpaceId),
    ).rejects.toThrow(ForbiddenException);
    const contribDemoted = await ingestService.removeFromKnowledgeBase(
      contribId,
      contribKbId,
      projSpaceId,
    );
    expect(contribDemoted.kb_indexed).toBe(false);
    const contribPromoted = await ingestService.promoteToKnowledgeBase(
      contribId,
      contribKbId,
      projSpaceId,
    );
    expect(contribPromoted.kb_indexed).toBe(true);

    // Coordinator can manage any shared Project KB doc
    const coordDemoted = await ingestService.removeFromKnowledgeBase(
      coordId,
      contribKbId,
      projSpaceId,
    );
    expect(coordDemoted.kb_indexed).toBe(false);
  });
});
