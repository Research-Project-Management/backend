import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AttachmentsService } from '@/modules/library/extraction/services/attachments.service';
import { PdfProvider } from '@/modules/library/extraction/providers/pdf.provider';
import { WebSnapshotService } from '@/modules/library/extraction/services/web-snapshot.service';
import { AnnotationsService } from '@/modules/library/extraction/services/annotations.service';
import { PdfMetadataExtractor } from '@/modules/library/extraction/providers/pdf-metadata.extractor';
import {
  ExtractedPdfDocument,
  ExtractedPdfMetadata,
  PdfMetadataExtractionResult,
  AttachmentEntity,
  CreateAttachmentInput,
  AnnotationEntity,
  CreateAnnotationData,
  UpdateAnnotationData,
  BatchAnnotationsData,
  BatchAnnotationsResult,
  AnnotationType,
} from '@/modules/library/core/types/extraction.types';
import { EXTRACTION_FACADE, IExtractionFacade } from '@/modules/library/core';

export { EXTRACTION_FACADE };
export type { IExtractionFacade };

@Injectable()
export class ExtractionFacade implements IExtractionFacade {
  constructor(
    private readonly attachmentsService: AttachmentsService,
    private readonly pdfProvider: PdfProvider,
    private readonly webSnapshotService: WebSnapshotService,
    private readonly annotationsService: AnnotationsService,
    private readonly trustedExtractor: PdfMetadataExtractor,
  ) {}

  async getItemAttachments(
    userId: string,
    itemId: string,
    spaceId?: string,
  ): Promise<AttachmentEntity[]> {
    const res = await this.attachmentsService.getItemAttachments(
      userId,
      itemId,
      spaceId,
    );
    return res.attachments || [];
  }

  async getItemAttachment(
    userId: string,
    attachmentId: string,
    itemId?: string,
    spaceId?: string,
  ): Promise<AttachmentEntity | null> {
    const res = await this.attachmentsService.getItemAttachment(
      userId,
      itemId,
      attachmentId,
      spaceId,
    );
    return res?.attachment || null;
  }

  async createAttachment(
    data: CreateAttachmentInput,
    spaceId?: string,
  ): Promise<AttachmentEntity> {
    return await this.attachmentsService.createAttachment(data, spaceId);
  }

  async extractDocumentFromBuffer(
    buffer: Buffer,
    options?: {
      maxPages?: number;
      headerOnly?: boolean;
      skipTrustedExtraction?: boolean;
    },
  ): Promise<ExtractedPdfDocument> {
    return this.pdfProvider.extractDocumentFromBuffer(buffer, options);
  }

  extractMetadataFromBuffer(buffer: Buffer): ExtractedPdfMetadata {
    return this.pdfProvider.extractMetadataFromBuffer(buffer);
  }

  async extractTrustedMetadata(
    buffer: Buffer,
    preferredFilename?: string,
  ): Promise<PdfMetadataExtractionResult> {
    return this.trustedExtractor.extract(buffer, preferredFilename);
  }

  async captureWebSnapshot(
    url: string,
    itemId: string,
    userId: string,
    spaceId?: string,
  ): Promise<AttachmentEntity> {
    const res = await this.webSnapshotService.captureAndAttach(
      url,
      itemId,
      userId,
      spaceId ? { spaceId } : undefined,
    );
    return res.attachment;
  }

  async reassignContentToItem(
    duplicateItemIds: string[],
    primaryItemId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string[]> {
    return await this.attachmentsService.reassignToItem(
      duplicateItemIds,
      primaryItemId,
      tx,
    );
  }

  async cleanupOrphanedFiles(
    fileIds: string[],
    target?: { spaceId?: string },
  ): Promise<void> {
    await this.attachmentsService.cleanupOrphanedFiles(fileIds, target);
  }

  async getAnnotationsByAttachment(
    userId: string,
    attachmentId: string,
    pageIndex?: number,
    type?: AnnotationType,
    spaceId?: string,
  ): Promise<AnnotationEntity[]> {
    return this.annotationsService.getAnnotationsByAttachment(
      userId,
      attachmentId,
      pageIndex,
      type,
      spaceId,
    );
  }

  async getAnnotation(
    userId: string,
    annotationId: string,
    spaceId?: string,
  ): Promise<AnnotationEntity | null> {
    return this.annotationsService.getAnnotation(userId, annotationId, spaceId);
  }

  async createAnnotation(
    userId: string,
    data: CreateAnnotationData,
    spaceId?: string,
  ): Promise<AnnotationEntity> {
    return this.annotationsService.createAnnotation(userId, data, spaceId);
  }

  async updateAnnotation(
    userId: string,
    annotationId: string,
    expectedVersion: number,
    data: UpdateAnnotationData,
    spaceId?: string,
  ): Promise<AnnotationEntity> {
    return this.annotationsService.updateAnnotation(
      userId,
      annotationId,
      expectedVersion,
      data,
      spaceId,
    );
  }

  async deleteAnnotation(
    userId: string,
    annotationId: string,
    expectedVersion?: number,
    spaceId?: string,
  ): Promise<boolean> {
    return this.annotationsService.deleteAnnotation(
      userId,
      annotationId,
      expectedVersion,
      spaceId,
    );
  }

  async batchUpsertAnnotations(
    userId: string,
    attachmentId: string,
    data: BatchAnnotationsData,
    spaceId?: string,
  ): Promise<BatchAnnotationsResult> {
    return this.annotationsService.batchUpsertAnnotations(
      userId,
      attachmentId,
      data,
      spaceId,
    );
  }
}
