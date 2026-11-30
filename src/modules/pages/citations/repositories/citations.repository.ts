/**
 * citations/citations.repository.ts
 * Direct @Injectable() Repository for Pages Citations & Bibliography.
 */

import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import { DistributedLockService, PrismaService } from '@/core';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  NodePathVo,
  PageDomainEventBus,
  ensureCanonicalPageId,
} from '@/modules/pages/core';
import { DocstoreService } from '@/modules/pages/docstore';
import { PageNodeEntity, StructureService } from '@/modules/pages/structure';

import { BibEntry, BibliographyFile } from '../domain/bib-entry.domain';
import { BibtexParser, ConflictPolicy } from '../domain/bibtex.domain';
import { BibConcurrencyConflictException } from '../domain/citations.errors';

const MAX_LOCK_WAIT_MS = 3_000;
const LOCK_TTL_MS = 10_000;
const MAX_OCC_ATTEMPTS = 8;

function formatErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readRecordId(record: unknown): string | undefined {
  if (!record || typeof record !== 'object') return undefined;
  if ('_id' in record && typeof record._id === 'string') return record._id;
  if ('id' in record && typeof record.id === 'string') return record.id;
  return undefined;
}

function readRecordVersion(record: unknown): number {
  if (
    record &&
    typeof record === 'object' &&
    'version' in record &&
    typeof record.version === 'number'
  ) {
    return record.version;
  }
  return 1;
}

@Injectable()
export class CitationsRepository {
  private readonly logger = new Logger(CitationsRepository.name);
  protected bibParser: BibtexParser;

  constructor(
    @Optional()
    private readonly structureService?: StructureService,
    @Optional()
    private readonly docstoreService?: DocstoreService,
    @Optional()
    bibParser?: BibtexParser,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    private readonly liveCollab?: LiveCollaborationPort,
    @Optional()
    private readonly domainEventBus?: PageDomainEventBus,
    @Optional()
    private readonly lockService?: DistributedLockService,
    @Optional()
    private readonly prisma?: PrismaService,
  ) {
    this.bibParser = bibParser ?? new BibtexParser();
  }

  private async notifyDocMutated(
    spaceId: string,
    docId: string,
    lines: string[],
    version: number,
    currentText: string,
  ): Promise<void> {
    const policy = { mode: 'rebase', baseText: currentText } as const;
    if (this.domainEventBus) {
      await this.domainEventBus.publish({
        type: 'manuscript.document.mutated',
        projectId: spaceId,
        docId,
        lines,
        policy,
        version,
        source: 'citations',
        occurredAt: Date.now(),
      });
    } else {
      await this.liveCollab
        ?.applyExternalText(spaceId, docId, lines.join('\n'), policy)
        .catch(() => false);
    }
  }

  private static isDocNode(node: Partial<PageNodeEntity>): boolean {
    return typeof node.isDoc === 'function'
      ? node.isDoc()
      : node.type !== 'FOLDER' && node.type !== 'FILE';
  }

  /**
   * Canonicalizes `pageId` BEFORE building the Redis lock resource key so callers
   * passing `undefined`, `rootDocId`, or `pageId` contend on the exact same mutex.
   */
  private async resolveCanonicalLockPageId(
    spaceId: string,
    candidatePageId?: string,
  ): Promise<{ lockPageId: string; effectivePageId?: string }> {
    const trimmed = candidatePageId?.trim() || undefined;

    if (this.prisma?.page) {
      const resolved = await ensureCanonicalPageId(
        this.prisma,
        spaceId,
        trimmed,
        { autoCreate: false },
      ).catch(() => trimmed);
      if (resolved) {
        return {
          lockPageId: resolved,
          effectivePageId: resolved === spaceId && !trimmed ? undefined : resolved,
        };
      }
    }

    if (this.structureService) {
      const allNodes = await this.structureService
        .getAllNodes(spaceId)
        .catch(() => []);
      if (trimmed) {
        const matched = allNodes.find(
          (n) => n.pageId === trimmed || n.docId === trimmed || n.id === trimmed,
        );
        if (matched?.pageId) {
          return { lockPageId: matched.pageId, effectivePageId: matched.pageId };
        }
        return { lockPageId: trimmed, effectivePageId: trimmed };
      }
      const distinctPageIds = new Set(
        allNodes
          .map((n) => n.pageId)
          .filter((pid): pid is string => typeof pid === 'string' && pid.length > 0),
      );
      if (distinctPageIds.size === 1) {
        const [onlyPageId] = distinctPageIds;
        return { lockPageId: onlyPageId, effectivePageId: onlyPageId };
      }
    }

    return { lockPageId: trimmed ?? 'default', effectivePageId: trimmed };
  }

  public async collectBibFiles(
    spaceId: string,
    pageId?: string,
  ): Promise<BibliographyFile[]> {
    const bibFiles: BibliographyFile[] = [];
    if (!this.structureService || !this.docstoreService) {
      return bibFiles;
    }

    const scopedPageId = pageId?.trim() || undefined;

    try {
      const nodes = await this.structureService.getAllNodes(
        spaceId,
        undefined,
        scopedPageId,
      );
      const bibNodes = nodes.filter(
        (n: PageNodeEntity) =>
          CitationsRepository.isDocNode(n) &&
          n.name.toLowerCase().endsWith('.bib') &&
          (!scopedPageId || !n.pageId || n.pageId === scopedPageId),
      );

      const validBibNodes = bibNodes.filter(
        (node): node is PageNodeEntity & { docId: string } =>
          Boolean(node.docId),
      );

      if (this.liveCollab && validBibNodes.length > 0) {
        const bibDocIds = validBibNodes.map((n) => n.docId);
        await this.liveCollab.flushDocs(spaceId, bibDocIds).catch(() => []);
      }

      const results = await Promise.all(
        validBibNodes.map(async (node) => {
          try {
            const doc = await this.docstoreService!.getDoc(spaceId, node.docId);
            const rawText = (doc.lines || []).join('\n');
            const entries = this.bibParser.parse(rawText);
            return new BibliographyFile({
              path: node.path,
              entries,
            });
          } catch (err: unknown) {
            this.logger.warn(
              `Failed to read doc ${node.docId} for ${node.path}: ${formatErr(err)}`,
            );
            return null;
          }
        }),
      );

      for (const file of results) {
        if (file) bibFiles.push(file);
      }
    } catch (err: unknown) {
      this.logger.error(
        `Error scanning bib nodes for project ${spaceId}: ${formatErr(err)}`,
      );
    }

    return bibFiles;
  }

  public async appendEntriesToBib(
    spaceId: string,
    entries: BibEntry[],
    targetFilename = 'references.bib',
    pageId?: string,
    conflictPolicy: ConflictPolicy = 'overwrite',
  ): Promise<{
    filePath: string;
    docId?: string;
    conflicts: string[];
    resolvedKeys: string[];
  }> {
    const scopedPageId = pageId?.trim() || undefined;
    const cleanFilename = NodePathVo.toRelative(
      targetFilename.replace(/^(\.\/)+/, ''),
    );
    const cleanPath = `/${cleanFilename}`;

    if (
      entries.length === 0 ||
      !this.structureService ||
      !this.docstoreService
    ) {
      return { filePath: cleanPath, conflicts: [], resolvedKeys: [] };
    }

    const { lockPageId, effectivePageId } =
      await this.resolveCanonicalLockPageId(spaceId, scopedPageId);
    const lockResource = `citation:bib:${spaceId}:${lockPageId}:${cleanPath}`;

    const executeWrite = () =>
      this.appendEntriesWithOccRetry(
        spaceId,
        entries,
        cleanFilename,
        cleanPath,
        effectivePageId,
        conflictPolicy,
      );

    if (!this.lockService) {
      return executeWrite();
    }

    const deadline = Date.now() + MAX_LOCK_WAIT_MS;
    let attempt = 0;
    while (Date.now() <= deadline) {
      const lockedResult = await this.lockService.withLock(
        lockResource,
        LOCK_TTL_MS,
        () => executeWrite(),
      );
      if (lockedResult !== null) {
        return lockedResult;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      const backoffMs = Math.min(
        remainingMs,
        Math.min(160, 25 * (attempt + 1)) + Math.floor(Math.random() * 40),
      );
      attempt++;
      await new Promise((r) => setTimeout(r, backoffMs));
    }

    // Never fall through unlocked when a distributed lock is configured
    throw new BibConcurrencyConflictException(cleanPath);
  }

  private isConflictError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const status = 'status' in err ? err.status : undefined;
    const statusCode = 'statusCode' in err ? err.statusCode : undefined;
    if (status === 409 || statusCode === 409) return true;
    const msg = formatErr(err).toLowerCase();
    return (
      msg.includes('conflict') ||
      msg.includes('revision') ||
      msg.includes('expectedrev') ||
      msg.includes('already exists') ||
      msg.includes('unique constraint')
    );
  }

  private async appendEntriesWithOccRetry(
    spaceId: string,
    entries: BibEntry[],
    cleanFilename: string,
    cleanPath: string,
    pageId?: string,
    conflictPolicy: ConflictPolicy = 'overwrite',
  ): Promise<{
    filePath: string;
    docId?: string;
    conflicts: string[];
    resolvedKeys: string[];
  }> {
    let lastError: unknown;

    for (let attempt = 0; attempt < MAX_OCC_ATTEMPTS; attempt++) {
      try {
        return await this.appendEntriesOnce(
          spaceId,
          entries,
          cleanFilename,
          cleanPath,
          pageId,
          conflictPolicy,
        );
      } catch (err: unknown) {
        lastError = err;
        if (this.isConflictError(err) && attempt < MAX_OCC_ATTEMPTS - 1) {
          const backoffMs =
            Math.min(90, 20 * (attempt + 1)) + Math.floor(Math.random() * 35);
          this.logger.warn(
            `OCC/create conflict on ${cleanPath} (attempt ${attempt + 1}/${MAX_OCC_ATTEMPTS}), retrying in ${backoffMs}ms`,
          );
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        throw err;
      }
    }

    throw lastError;
  }

  private async appendEntriesOnce(
    spaceId: string,
    entries: BibEntry[],
    cleanFilename: string,
    cleanPath: string,
    pageId?: string,
    conflictPolicy: ConflictPolicy = 'overwrite',
  ): Promise<{
    filePath: string;
    docId?: string;
    conflicts: string[];
    resolvedKeys: string[];
  }> {
    const conflicts: string[] = [];
    const batchItems = entries.map((entry) => ({
      key: entry.key.value,
      bibString: entry.toBibtexString(),
      doi: entry.doi,
      title: entry.title,
      isGeneratedKey: entry.isGeneratedKey,
    }));

    const nodes = await this.structureService!.getAllNodes(
      spaceId,
      undefined,
      pageId,
    );
    const scopedDocNodes = nodes.filter(
      (n: PageNodeEntity) =>
        CitationsRepository.isDocNode(n) &&
        (!pageId || !n.pageId || n.pageId === pageId),
    );
    const targetNode =
      scopedDocNodes.find((n) => n.path === cleanPath) ??
      (!cleanFilename.includes('/')
        ? scopedDocNodes.find((n) => n.name === cleanFilename)
        : undefined);

    if (targetNode && targetNode.docId) {
      const docId = targetNode.docId;
      await (
        this.liveCollab?.flushDoc?.(spaceId, docId) ??
        this.liveCollab?.flushDocs?.(spaceId, [docId])
      )?.catch((flushErr: unknown) => {
        void flushErr;
      });

      const doc = await this.docstoreService!.getDoc(spaceId, docId);
      const currentLines = doc.lines || [];
      const currentText = currentLines.join('\n');

      const {
        text: updatedText,
        conflicts: batchConflicts,
        resolvedKeys,
      } = BibtexParser.upsertEntriesBatch(currentText, batchItems, conflictPolicy);
      conflicts.push(...batchConflicts);

      if (updatedText === currentText) {
        return { filePath: targetNode.path, docId, conflicts, resolvedKeys };
      }

      const nextLines = updatedText.split('\n');
      const nextVersion = (doc.version ?? 0) + 1;
      await this.docstoreService!.updateDoc(spaceId, docId, {
        lines: nextLines,
        version: nextVersion,
        expectedRev: doc.rev,
      });

      await this.notifyDocMutated(
        spaceId,
        docId,
        nextLines,
        nextVersion,
        currentText,
      );

      return { filePath: targetNode.path, docId, conflicts, resolvedKeys };
    }

    const { text: initialText, resolvedKeys } = BibtexParser.upsertEntriesBatch(
      '',
      batchItems,
      conflictPolicy,
    );
    const entryLines = initialText.replace(/\n$/, '').split('\n');

    const createdDoc = await this.docstoreService!.createDoc(spaceId, {
      path: cleanPath,
      lines: entryLines,
      ...(pageId ? { pageId } : {}),
    });
    const createdDocId = readRecordId(createdDoc);

    let newNode: PageNodeEntity;
    try {
      newNode = await this.structureService!.createNode(
        spaceId,
        {
          path: cleanPath,
          name: NodePathVo.basename(cleanPath) || cleanFilename,
          type: 'DOC',
          docId: createdDocId,
          parentId: null,
          ...(pageId ? { pageId } : {}),
        },
        pageId,
      );
    } catch (err: unknown) {
      if (createdDocId) {
        if (typeof this.docstoreService!.deleteDoc === 'function') {
          await this.docstoreService!.deleteDoc(spaceId, createdDocId).catch(
            () => undefined,
          );
        } else if (typeof this.docstoreService!.patchDoc === 'function') {
          await this.docstoreService!.patchDoc(spaceId, createdDocId, {
            deleted: true,
          }).catch(() => undefined);
        }
      }
      throw err;
    }

    if (createdDocId) {
      await this.notifyDocMutated(
        spaceId,
        createdDocId,
        entryLines,
        readRecordVersion(createdDoc),
        '',
      );
    }

    return {
      filePath: newNode.path,
      docId: createdDocId,
      conflicts,
      resolvedKeys,
    };
  }
}
