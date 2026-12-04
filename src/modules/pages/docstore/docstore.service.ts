/**
 * modules/pages/docstore/docstore.service.ts
 * Deep Module Service orchestrating document store persistence, SHA-256 hashing,
 * cold-tier S3 archive/unarchive, and Optimistic Concurrency Control (OCC) writes.
 */

import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import { mapWithConcurrency } from '@/core';
import { computeDocSha256 } from './domain/doc-hasher';
import { DocModifiedError, DocNotFoundError } from './domain/doc.errors';
import { DocstoreMetrics, IDocPersistor } from './domain/doc.ports';
import { LineArray } from './domain/line-array';
import { NoopDiffChecker, TextDoc } from './domain/text-doc.entity';
import {
  CreateDocDto,
  DocResponseDto,
  PatchDocDto,
  UpdateDocDto,
} from './dto/doc.dto';
import { DocstoreRepository } from './repositories/docstore.repository';
import {
  COLD_HYDRATION_CONCURRENCY,
  type ColdArchiveContext,
  archiveAllProjectDocsHelper,
  archiveSingleDocHelper,
  buildArchiveStorageKeyHelper,
  encodeArchivePayloadHelper,
  hydrateColdTierDocHelper,
  peekArchivedDocHelper,
} from './services/doc-cold-archive.helper';

export interface PeekDocResult {
  doc: TextDoc;
  status: 'active' | 'archived';
}

export interface UpdateDocResult {
  doc: TextDoc;
  modified: boolean;
  rev: number;
}

@Injectable()
export class DocstoreService {
  private readonly logger = new Logger(DocstoreService.name);
  private readonly docPersistor: IDocPersistor;
  private readonly inflightUnarchives = new Map<string, Promise<TextDoc>>();

  constructor(
    private readonly docRepository: DocstoreRepository,
    @Optional()
    @Inject(IDocPersistor)
    docPersistor?: IDocPersistor,
  ) {
    this.docPersistor = docPersistor ?? this.resolvePersistor(docRepository);
  }

  private get coldContext(): ColdArchiveContext {
    return {
      logger: this.logger,
      docRepository: this.docRepository,
      docPersistor: this.docPersistor,
      inflightUnarchives: this.inflightUnarchives,
    };
  }

  private isDocPersistor(repo: unknown): repo is IDocPersistor {
    return (
      typeof repo === 'object' &&
      repo !== null &&
      'sendStream' in repo &&
      typeof (repo as IDocPersistor).sendStream === 'function'
    );
  }

  private resolvePersistor(repo: unknown): IDocPersistor {
    if (this.isDocPersistor(repo)) return repo;
    throw new Error('DocstoreService requires an IDocPersistor implementation');
  }

  public buildArchiveStorageKey(
    projectId: string,
    docId: string,
    rev: number,
  ): string {
    return buildArchiveStorageKeyHelper(projectId, docId, rev);
  }

  public encodeArchivePayload(payloadJson: string): Promise<{
    buffer: Buffer;
    sourceMd5: string;
    compressed: boolean;
  }> {
    return encodeArchivePayloadHelper(payloadJson);
  }

  public mapToDto(doc: TextDoc): DocResponseDto {
    return {
      _id: doc.id,
      id: doc.id,
      spaceId: doc.projectId,
      projectId: doc.projectId,
      pageId: doc.pageId,
      path: doc.path,
      lines: doc.lines,
      rev: doc.rev,
      version: doc.version,
      ranges: doc.ranges,
      hash: doc.hash,
      sizeBytes: doc.sizeBytes,
      inStorage: doc.inStorage,
      deleted: doc.deleted,
    };
  }

  private async getDocEntity(
    projectId: string,
    docId: string,
    options?: { includeDeleted?: boolean },
  ): Promise<TextDoc> {
    const doc = await this.docRepository.getDoc(projectId, docId);
    if (!doc) {
      throw new DocNotFoundError(
        `Document ${docId} not found in project ${projectId}`,
      );
    }
    if (doc.deleted && !options?.includeDeleted) {
      throw new DocNotFoundError(`Document ${docId} has been deleted`);
    }
    if (doc.inStorage && doc.storageKey) {
      return hydrateColdTierDocHelper(this.coldContext, projectId, doc);
    }
    return doc;
  }

  public async getDocsByIds(projectId: string, docIds: string[]): Promise<DocResponseDto[]> {
    const docs = await this.docRepository.getDocsByIds(projectId, docIds);
    const hydrated = await Promise.all(
      docs.map((doc) =>
        doc.inStorage && doc.storageKey
          ? hydrateColdTierDocHelper(this.coldContext, projectId, doc)
          : Promise.resolve(doc),
      ),
    );
    return hydrated.map((doc) => this.mapToDto(doc));
  }

  private async getAllDocEntities(
    projectId: string,
    pageId?: string,
  ): Promise<TextDoc[]> {
    const docs = await this.docRepository.getAllDocs(projectId, pageId);
    return mapWithConcurrency<TextDoc, TextDoc>(
      docs,
      COLD_HYDRATION_CONCURRENCY,
      async (doc: TextDoc) =>
        doc.inStorage && doc.storageKey
          ? hydrateColdTierDocHelper(this.coldContext, projectId, doc)
          : doc,
    );
  }

  public async getDoc(
    projectId: string,
    docId: string,
    options?: { includeDeleted?: boolean },
  ): Promise<DocResponseDto> {
    const doc = await this.getDocEntity(projectId, docId, options);
    return this.mapToDto(doc);
  }

  public async getDocById(docId: string): Promise<DocResponseDto | null> {
    const doc = await this.docRepository.getDocById(docId);
    return doc ? this.mapToDto(doc) : null;
  }

  public async peekDoc(
    projectId: string,
    docId: string,
  ): Promise<PeekDocResult> {
    const doc = await this.docRepository.getDoc(projectId, docId);
    if (!doc) {
      throw new DocNotFoundError(
        `Document ${docId} not found in project ${projectId}`,
      );
    }
    return peekArchivedDocHelper(this.docPersistor, doc);
  }

  public async getAllDocs(
    projectId: string,
    pageId?: string,
  ): Promise<DocResponseDto[]> {
    const docs = await this.getAllDocEntities(projectId, pageId);
    return docs.map((d) => this.mapToDto(d));
  }

  public async getAllDeletedDocs(
    projectId: string,
    pageId?: string,
  ): Promise<DocResponseDto[]> {
    const docs = await this.docRepository.getAllDeletedDocs(projectId, pageId);
    return docs.map((d) => this.mapToDto(d));
  }

  public async createDoc(
    projectId: string,
    dto: CreateDocDto,
  ): Promise<DocResponseDto> {
    const lines =
      dto.lines || (dto.text ? LineArray.textToLines(dto.text) : ['']);
    LineArray.validateLinesSize(lines);

    const hash = computeDocSha256(lines);
    const doc = await this.docRepository.createDoc({
      ...(dto.id ? { id: dto.id } : {}),
      projectId,
      ...(dto.pageId ? { pageId: dto.pageId } : {}),
      path: dto.path,
      lines,
      version: dto.version ?? 0,
      ranges: dto.ranges,
      hash,
      tx: dto.tx,
    });
    return this.mapToDto(doc);
  }

  public async updateDoc(
    projectId: string,
    docId: string,
    dto: UpdateDocDto,
  ): Promise<UpdateDocResult> {
    const { lines, version, ranges } = dto;
    const expectedRev = dto.expectedRev ?? dto.rev;
    LineArray.validateLinesSize(lines);

    let currentDoc = await this.docRepository.getDoc(projectId, docId);
    if (!currentDoc || currentDoc.deleted) {
      throw new DocNotFoundError(
        `Document ${docId} not found in project ${projectId}`,
      );
    }

    if (currentDoc.inStorage && currentDoc.storageKey) {
      currentDoc = await this.getDocEntity(projectId, docId, {
        includeDeleted: true,
      }).catch(() => currentDoc!);
    }

    if (expectedRev !== undefined && currentDoc.rev !== expectedRev) {
      DocstoreMetrics.recordOccConflict();
      throw new DocModifiedError(
        `Optimistic concurrency conflict on doc ${docId}: expected rev ${expectedRev} but current is ${currentDoc.rev}`,
        { docId, rev: expectedRev, currentRev: currentDoc.rev },
      );
    }

    const resolvedVersion =
      version !== undefined ? version : (currentDoc.version ?? 0) + 1;
    const diff = NoopDiffChecker.checkDiff(
      currentDoc,
      lines,
      resolvedVersion,
      ranges,
    );
    if (!diff.shouldUpdate) {
      this.logger.debug(
        `Document ${docId} lines and ranges have not changed - skipping database write`,
      );
      DocstoreMetrics.recordNoopSkip();
      return { doc: currentDoc, modified: false, rev: currentDoc.rev };
    }

    const hash = computeDocSha256(lines);
    const { doc, modified } = await this.docRepository.updateDoc(
      projectId,
      docId,
      {
        lines,
        version: resolvedVersion,
        ranges,
        hash,
        expectedRev,
        currentDoc,
      },
    );
    return { doc, modified, rev: doc.rev };
  }

  public async patchDoc(
    projectId: string,
    docId: string,
    dto: PatchDocDto,
  ): Promise<DocResponseDto> {
    const doc = await this.docRepository.patchDoc(projectId, docId, {
      deleted: dto.deleted,
      name: dto.name ?? dto.path,
      deletedAt: dto.deletedAt ? new Date(dto.deletedAt) : undefined,
      ranges: dto.ranges,
    });
    return this.mapToDto(doc);
  }

  public async deleteDoc(
    projectId: string,
    docId: string,
    options?: { soft?: boolean },
  ): Promise<void> {
    const soft = options?.soft !== false;
    if (soft) {
      await this.docRepository.patchDoc(projectId, docId, {
        deleted: true,
        deletedAt: new Date(),
      });
      return;
    }

    const existing = await this.docRepository
      .getDoc(projectId, docId)
      .catch(() => null);
    await this.docRepository.destroyDoc(projectId, docId);
    if (
      existing?.inStorage &&
      existing.storageKey &&
      this.docPersistor?.deleteObject
    ) {
      await Promise.resolve(
        this.docPersistor.deleteObject(existing.storageKey),
      ).catch(() => undefined);
    }
  }

  public archiveDoc(projectId: string, docId: string): Promise<void> {
    return archiveSingleDocHelper(
      this.coldContext,
      projectId,
      docId,
      (json) => this.encodeArchivePayload(json),
      (pid, did, rev) => this.buildArchiveStorageKey(pid, did, rev),
    );
  }

  public archiveAllDocs(projectId: string): Promise<number> {
    return archiveAllProjectDocsHelper(
      this.coldContext,
      projectId,
      (json) => this.encodeArchivePayload(json),
      (pid, did, rev) => this.buildArchiveStorageKey(pid, did, rev),
    );
  }
}
