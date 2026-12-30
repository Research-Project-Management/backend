import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Inject,
  Optional,
} from '@nestjs/common';
import { AnnotationsRepository } from '@/modules/library/extraction/repositories/annotations.repository';
import { AttachmentsRepository } from '@/modules/library/extraction/repositories/attachments.repository';
import { FILES_PORT } from '@/modules/files/files.constant';
import { IFilesPort } from '@/modules/files/types/files.type';
import { AnnotationsService } from './annotations.service';
import { AnnotationType } from '@/modules/library/core/types/extraction.types';
import {
  AnnotationNormalizer,
  extractPdfUnderlyingText,
  extractTopLeftAnchor,
  formatPdfAnnotationColor,
  parseNormalizedPdfRects,
  type PdfTextSpanItem,
} from '@/modules/library/extraction/domain/annotations.domain';
import {
  callOptionalMethod,
  extractFileIdFromUrl,
  getArrayField,
  getBooleanField,
  getNumberField,
  getStringField,
  normalizeSpaceId,
} from '@/modules/library/core';
import { getDocumentProxy } from 'unpdf';
import type { ImportAnnotationsResult } from '../types/pdf-extraction.types';

export type { ImportAnnotationsResult };

@Injectable()
export class PdfAnnotationImporterService {
  private readonly logger = new Logger(PdfAnnotationImporterService.name);

  constructor(
    private readonly annotationsRepo: AnnotationsRepository,
    private readonly attachmentsRepo: AttachmentsRepository,
    @Inject(FILES_PORT) private readonly filesPort: IFilesPort,
    private readonly annotationsService: AnnotationsService,
    @Optional()
    private readonly normalizer: AnnotationNormalizer = new AnnotationNormalizer(),
  ) {}

  private readonly inFlightImports = new Map<
    string,
    Promise<ImportAnnotationsResult>
  >();

  /**
   * Import annotations directly from the PDF file attached to attachmentId.
   * Reads standard PDF /Annots dictionaries (Highlight, Underline, StrikeOut, FreeText, Square)
   * and persists them as non-destructive W3C-compliant annotations in Flux.
   */
  async importFromAttachment(
    userId: string,
    attachmentId: string,
    projectId?: string,
  ): Promise<ImportAnnotationsResult> {
    const flightKey = `${attachmentId}:${userId}`;
    const existingFlight = this.inFlightImports.get(flightKey);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = this.runImportFromAttachment(
      userId,
      attachmentId,
      projectId,
    ).finally(() => {
      this.inFlightImports.delete(flightKey);
    });
    this.inFlightImports.set(flightKey, promise);
    return promise;
  }

  private async runImportFromAttachment(
    userId: string,
    attachmentId: string,
    projectId?: string,
  ): Promise<ImportAnnotationsResult> {
    const attachment = await this.attachmentsRepo.findUnique(attachmentId, {
      item: true,
    });

    if (!attachment || attachment.deletedAt) {
      throw new NotFoundException(`Attachment ${attachmentId} not found`);
    }

    const effectiveProjectId = normalizeSpaceId(projectId);
    const itemRec = attachment.item as
      | {
          spaceId?: string;
          createdById?: string;
          projectId?: string | null;
          userId?: string;
        }
      | null
      | undefined;
    if (itemRec) {
      if (itemRec.spaceId) {
        if (itemRec.spaceId !== (effectiveProjectId || userId)) {
          throw new NotFoundException(`Attachment ${attachmentId} not found`);
        }
      } else if (effectiveProjectId) {
        if (itemRec.projectId !== effectiveProjectId) {
          throw new NotFoundException(`Attachment ${attachmentId} not found`);
        }
      } else if (itemRec.userId && itemRec.userId !== userId) {
        throw new NotFoundException(`Attachment ${attachmentId} not found`);
      } else if (itemRec.projectId && !itemRec.userId) {
        throw new NotFoundException(`Attachment ${attachmentId} not found`);
      }
    }

    const fileId = attachment.fileId || extractFileIdFromUrl(attachment.url);

    if (!fileId) {
      throw new BadRequestException(
        `Cannot locate stored PDF binary for attachment ${attachmentId}`,
      );
    }

    const itemProjectId =
      itemRec?.projectId ??
      (itemRec?.spaceId && itemRec.spaceId !== itemRec.createdById
        ? itemRec.spaceId
        : undefined);
    const resolvedProjectId =
      effectiveProjectId || normalizeSpaceId(itemProjectId ?? undefined);
    const existingAnnotationsPromise =
      this.annotationsRepo.findExistingForImport(attachmentId);
    const storageFile = await this.filesPort.readOwnedFile({
      fileId,
      userId,
      ...(resolvedProjectId ? { spaceId: resolvedProjectId } : {}),
    });
    const buffer = storageFile.buffer;

    if (!buffer || buffer.byteLength === 0) {
      void existingAnnotationsPromise.catch(() => undefined);
      throw new BadRequestException(
        `Empty or corrupted PDF payload for attachment ${attachmentId}`,
      );
    }

    const clonedData = new Uint8Array(buffer.byteLength);
    clonedData.set(buffer);

    let documentProxy: Awaited<ReturnType<typeof getDocumentProxy>>;
    try {
      documentProxy = await this.loadPdfDocument(clonedData);
    } catch (err: unknown) {
      void existingAnnotationsPromise.catch(() => undefined);
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to parse PDF document proxy for attachment ${attachmentId}: ${message}`,
      );
      throw new BadRequestException(
        `Failed to parse PDF structure: ${message || 'Invalid PDF'}`,
      );
    }

    try {
      const numPages = documentProxy.numPages || 0;
      if (numPages === 0) {
        void existingAnnotationsPromise.catch(() => undefined);
        return {
          imported: 0,
          importedCount: 0,
          totalFound: 0,
          pagesScanned: 0,
        };
      }

      const existingAnnotations = await existingAnnotationsPromise;
      const existingAnchorsByPageAndType = new Map<
        string,
        Array<{ x1: number; y1: number }>
      >();
      for (const ea of existingAnnotations) {
        const anchor = extractTopLeftAnchor(ea.rectCoords);
        if (!anchor) continue;
        const key = `${ea.pageIndex}:${ea.type}`;
        const bucket = existingAnchorsByPageAndType.get(key);
        if (bucket) {
          bucket.push(anchor);
        } else {
          existingAnchorsByPageAndType.set(key, [anchor]);
        }
      }

      let totalFound = 0;
      let imported = 0;
      const annotationsToCreate: Array<{
        type: AnnotationType;
        pageIndex: number;
        y: number;
        x: number;
        color: string;
        quoteText?: string;
        comment: string;
        rectCoords: Array<{
          x1: number;
          y1: number;
          x2: number;
          y2: number;
          width: number;
          height: number;
        }>;
        authorId: string;
      }> = [];

      for (let p = 1; p <= numPages; p++) {
        if (p > 1 && (p - 1) % 10 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        let page: Awaited<ReturnType<typeof documentProxy.getPage>> | undefined;
        try {
          page = await documentProxy.getPage(p);
          interface PdfRawAnnotation {
            subtype?: string;
            rect?: number[];
            quadPoints?: number[];
            color?: number[];
            contents?: string;
            contentsObj?: { str?: string } | null;
          }
          interface PdfTextItem {
            str?: string;
            transform?: number[];
            width?: number;
            height?: number;
            hasEOL?: boolean;
          }
          const annots = (await page.getAnnotations()) as
            PdfRawAnnotation[] | null | undefined;
          if (!annots || !Array.isArray(annots) || annots.length === 0) {
            continue;
          }

          let textItems: PdfTextItem[] | undefined;
          const loadTextItems = async (): Promise<PdfTextItem[]> => {
            if (textItems !== undefined) return textItems;
            try {
              if (typeof page?.getTextContent === 'function') {
                const tc = await page.getTextContent();
                const rawTcItems = Array.isArray(tc?.items) ? tc.items : [];
                textItems = rawTcItems.map((it) => {
                  const rawTransform = getArrayField(it, 'transform');
                  const transform = rawTransform
                    ? rawTransform.filter(
                        (v): v is number => typeof v === 'number',
                      )
                    : undefined;
                  return {
                    str: getStringField(it, 'str'),
                    transform,
                    width: getNumberField(it, 'width'),
                    height: getNumberField(it, 'height'),
                    hasEOL: getBooleanField(it, 'hasEOL'),
                  };
                });
              } else {
                textItems = [];
              }
            } catch {
              textItems = [];
            }
            return textItems;
          };

          const viewport =
            typeof page.getViewport === 'function'
              ? page.getViewport({ scale: 1.0 })
              : null;
          const pageWidth =
            viewport?.width ||
            (Array.isArray(page.view) && page.view.length >= 4
              ? Math.abs(page.view[2] - page.view[0])
              : 612);
          const pageHeight =
            viewport?.height ||
            (Array.isArray(page.view) && page.view.length >= 4
              ? Math.abs(page.view[3] - page.view[1])
              : 792);
          const vx1 =
            Array.isArray(page.view) && page.view.length >= 4
              ? (page.view[0] ?? 0)
              : 0;
          const vy2 =
            Array.isArray(page.view) && page.view.length >= 4
              ? (page.view[3] ?? pageHeight)
              : pageHeight;
          const pageIndex = p - 1;

          for (const annot of annots) {
            const mappedType = this.mapSubtype(annot.subtype);
            if (!mappedType) continue;

            totalFound++;

            const normalizedRects = this.parseNormalizedRects(
              annot.quadPoints,
              annot.rect,
              pageWidth,
              pageHeight,
              vx1,
              vy2,
            );
            if (normalizedRects.length === 0) continue;

            const primaryRect = normalizedRects[0];
            const normX1 = primaryRect.x1;
            const normY1 = primaryRect.y1;

            const dedupKey = `${pageIndex}:${mappedType}`;
            const candidateAnchors =
              existingAnchorsByPageAndType.get(dedupKey) ?? [];
            const isDuplicate = candidateAnchors.some(
              (anchor) =>
                Math.max(
                  Math.abs(anchor.x1 - normX1),
                  Math.abs(anchor.y1 - normY1),
                ) < 0.005,
            );

            if (isDuplicate) continue;

            const colorHex = this.formatColor(annot.color, mappedType);
            const contentText = (
              annot.contents ||
              (typeof annot.contentsObj === 'object' && annot.contentsObj
                ? annot.contentsObj.str || ''
                : '') ||
              ''
            ).trim();

            const isTextMarkup =
              mappedType === AnnotationType.highlight ||
              mappedType === AnnotationType.underline ||
              mappedType === AnnotationType.strike;

            let extractedQuote = '';
            if (isTextMarkup) {
              const items = await loadTextItems();
              extractedQuote = this.extractUnderlyingText(
                items,
                normalizedRects,
                pageWidth,
                pageHeight,
              );
            }

            const quoteText = isTextMarkup
              ? extractedQuote ||
                (!contentText && mappedType === AnnotationType.highlight
                  ? 'Imported Highlight'
                  : '')
              : undefined;

            const comment = contentText;

            annotationsToCreate.push({
              type: mappedType,
              pageIndex,
              y: normY1,
              x: normX1,
              color: colorHex,
              quoteText,
              comment,
              rectCoords: normalizedRects,
              authorId: userId,
            });

            const updatedAnchors = existingAnchorsByPageAndType.get(dedupKey);
            if (updatedAnchors) {
              updatedAnchors.push({ x1: normX1, y1: normY1 });
            } else {
              existingAnchorsByPageAndType.set(dedupKey, [
                { x1: normX1, y1: normY1 },
              ]);
            }

            imported++;
          }
        } catch (pageErr: unknown) {
          const message =
            pageErr instanceof Error ? pageErr.message : String(pageErr);
          this.logger.error(
            `Failed extracting annotations from page ${p} of attachment ${attachmentId}: ${message}`,
          );
          throw new BadRequestException(
            `Failed extracting annotations from page ${p}: ${message || 'Invalid PDF page'}`,
          );
        } finally {
          try {
            page?.cleanup?.();
          } catch {
            // Ignore page cleanup errors
          }
        }
      }

      if (annotationsToCreate.length > 0) {
        // Keep the complete import in one batch. `batchUpsertAnnotations` owns
        // the database transaction, so splitting this list into multiple calls
        // would allow an early chunk to commit before a later chunk fails.
        await this.annotationsService.batchUpsertAnnotations(
          userId,
          attachmentId,
          {
            upserts: annotationsToCreate,
            deletes: [],
          },
          projectId,
        );
      }

      this.logger.log(
        `[PdfAnnotationImporter] Attachment ${attachmentId}: Scanned ${numPages} pages, found ${totalFound} external annotations, imported ${imported} new annotations.`,
      );

      return {
        imported,
        importedCount: imported,
        totalFound,
        pagesScanned: numPages,
      };
    } finally {
      await Promise.resolve(callOptionalMethod(documentProxy, 'cleanup')).catch(
        () => undefined,
      );
      await Promise.resolve(callOptionalMethod(documentProxy, 'destroy')).catch(
        () => undefined,
      );
    }
  }

  protected async loadPdfDocument(data: Uint8Array) {
    return getDocumentProxy(data);
  }

  private parseNormalizedRects(
    quadPoints: unknown,
    rect: number[] | undefined,
    pageWidth: number,
    pageHeight: number,
    originX = 0,
    originY = pageHeight,
  ) {
    return parseNormalizedPdfRects(
      quadPoints,
      rect,
      pageWidth,
      pageHeight,
      originX,
      originY,
    );
  }

  private extractUnderlyingText(
    items: PdfTextSpanItem[],
    normalizedRects: Array<{
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      width: number;
      height: number;
    }>,
    pageWidth: number,
    pageHeight: number,
  ): string {
    return extractPdfUnderlyingText(
      items,
      normalizedRects,
      pageWidth,
      pageHeight,
    );
  }

  private mapSubtype(subtype?: string): AnnotationType | null {
    if (subtype && subtype.trim().toLowerCase() === 'text') {
      return AnnotationType.note;
    }
    return this.normalizer.parseType(subtype, null);
  }

  private formatColor(colorArr?: number[], type?: AnnotationType): string {
    return formatPdfAnnotationColor(colorArr, type);
  }
}
