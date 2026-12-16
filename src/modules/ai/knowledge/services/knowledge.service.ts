import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { getErrorMessage } from '@/core';
import { FILES_PORT } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { Permission, Role, roleHasPermission } from '@/modules/identity/authz';
import { AI_ENGINE_PORT } from '../../ai.constant';
import { AccessService } from '../../access/services/access.service';
import type { IAiEnginePort } from '../../engine/engine.port';
import {
  canDeleteScopedFile,
  canViewScopedFile,
  isPlainTextDocument,
  isSharedKbMetadata,
} from '../domain/kb-quota.policy';
import {
  mapStorageFileToKnowledgeItem,
  readMetadataRecord,
} from '../domain/knowledge.mapper';
import { KnowledgeRepository } from '../knowledge.repository';
import type {
  KnowledgeDocumentItem,
  KnowledgeQuotaSummary,
} from '../types/knowledge.type';
import { buildSpaceQuotaSummary } from './kb-quota.helper';

@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger(KnowledgeService.name);

  constructor(
    private readonly repo: KnowledgeRepository,
    @Inject(AI_ENGINE_PORT)
    private readonly engine: IAiEnginePort,
    private readonly accessService: AccessService,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
  ) {}

  async getQuotaSummary(
    userId: string,
    rawSpaceId?: string,
  ): Promise<KnowledgeQuotaSummary> {
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    return buildSpaceQuotaSummary({
      spaceId: scope.spaceId,
      isPersonalScope: scope.projectId === null,
      filesPort: this.filesPort,
      repo: this.repo,
    });
  }

  async getDocuments(
    userId: string,
    rawSpaceId?: string,
  ): Promise<KnowledgeDocumentItem[]> {
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    const isPersonalScope = scope.projectId === null;
    const files = await this.repo.listSpaceFiles(scope.spaceId);

    return files
      .filter((file) => {
        const meta = readMetadataRecord(file.metadata);
        const isTracked =
          meta.aiUploaded === true ||
          meta.ragStatus === 'indexed' ||
          meta.ragStatus === 'ephemeral' ||
          meta.ragStatus === 'media' ||
          typeof meta.ragDocId === 'string';
        if (!isTracked) return false;
        return canViewScopedFile({
          isPersonalScope,
          userId,
          fileCreatedById: file.createdById,
          isSharedKb: isSharedKbMetadata(meta),
        });
      })
      .map(mapStorageFileToKnowledgeItem);
  }

  async getDocumentsBulk(
    userId: string,
    ids: string[],
    rawSpaceId?: string,
  ): Promise<KnowledgeDocumentItem[]> {
    if (!ids.length) return [];
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    const isPersonalScope = scope.projectId === null;
    const files = await this.repo.findFilesBulk(ids, scope.spaceId);
    return files
      .filter((file) =>
        canViewScopedFile({
          isPersonalScope,
          userId,
          fileCreatedById: file.createdById,
          isSharedKb: isSharedKbMetadata(readMetadataRecord(file.metadata)),
        }),
      )
      .map(mapStorageFileToKnowledgeItem);
  }

  async getDocumentContent(
    userId: string,
    docId: string,
    rawSpaceId?: string,
  ): Promise<{ id: string; text: string; content: string; title?: string }> {
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    const file = await this.repo.findOwnedFileByDocId(docId, scope.spaceId);
    const meta = readMetadataRecord(file?.metadata);
    if (
      file &&
      !canViewScopedFile({
        isPersonalScope: scope.projectId === null,
        userId,
        fileCreatedById: file.createdById,
        isSharedKb: isSharedKbMetadata(meta),
      })
    ) {
      throw new ForbiddenException(
        'You do not have access to this private document',
      );
    }
    const blobId =
      file?.blobId ||
      (typeof meta.blobId === 'string' && meta.blobId.trim()
        ? meta.blobId.trim()
        : undefined);
    const sourceId =
      (typeof meta.ragDocId === 'string' && meta.ragDocId.trim()) ||
      blobId ||
      docId;
    const queryLabel =
      (typeof meta.title === 'string' && meta.title) ||
      file?.filename ||
      sourceId;

    let hits = await this.engine
      .searchKnowledge({
        space_id: scope.spaceId,
        query: queryLabel,
        limit: 20,
        source_ids: [sourceId],
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `Knowledge content lookup failed for ${docId}: ${getErrorMessage(err)}`,
        );
        return [];
      });

    if (hits.length === 0 && file && blobId && this.filesPort?.readOwnedFile) {
      const owned = await this.filesPort
        .readOwnedFile({ fileId: blobId, userId, spaceId: scope.spaceId })
        .catch(() => null);
      if (owned?.buffer?.length) {
        if (isPlainTextDocument(file.mimeType, file.filename)) {
          const plain = owned.buffer.toString('utf-8').slice(0, 20_000);
          return {
            id: file.id,
            title: queryLabel,
            text: plain,
            content: plain,
          };
        }
        await this.engine
          .ingestDocument({
            spaceId: scope.spaceId,
            sourceType: 'file',
            sourceId: blobId,
            fileBuffer: owned.buffer,
            filename: file.filename,
            mimeType: file.mimeType,
            title: queryLabel,
            metadata: { ephemeral: true, file_node_id: file.id },
          })
          .catch(() => undefined);
        hits = await this.engine
          .searchKnowledge({
            space_id: scope.spaceId,
            query: queryLabel,
            limit: 20,
            source_ids: [blobId],
          })
          .catch(() => []);
      }
    }

    const text =
      hits.map((h) => h.content).join('\n\n') ||
      (typeof meta.abstract === 'string' ? meta.abstract : '');

    return {
      id: file?.id ?? sourceId,
      title: queryLabel,
      text,
      content: text,
    };
  }

  async deleteDocument(
    userId: string,
    docId: string,
    rawSpaceId?: string,
  ): Promise<{ deleted: boolean; id: string }> {
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    const isPersonalScope = scope.projectId === null;
    const file = await this.repo.findOwnedFileByDocId(docId, scope.spaceId);
    const meta = readMetadataRecord(file?.metadata);
    const isSharedKb = file ? isSharedKbMetadata(meta) : true;
    if (file) {
      if (
        !canDeleteScopedFile({
          isPersonalScope,
          projectRole: scope.projectRole,
          userId,
          fileCreatedById: file.createdById,
          isSharedKb,
        })
      ) {
        throw new ForbiddenException(
          'You do not have permission to delete this document',
        );
      }
    } else if (
      !isPersonalScope &&
      (!scope.projectRole ||
        !roleHasPermission(
          scope.projectRole as Role,
          Permission.AI_MANAGE_PROMPTS,
        ))
    ) {
      throw new ForbiddenException(
        'Only project owners or coordinators can delete shared knowledge sources',
      );
    }

    const hasVectors = !file || isSharedKb;

    if (hasVectors) {
      const targetId =
        (typeof meta.ragDocId === 'string' && meta.ragDocId.trim()) ||
        file?.blobId ||
        docId;
      const sourceType = file ? 'file' : 'upload';
      await this.engine
        .deleteKnowledgeSource(scope.spaceId, sourceType, targetId)
        .catch((err: unknown) => {
          this.logger.warn(
            `Vector delete failed for ${docId}: ${getErrorMessage(err)}`,
          );
        });
    }

    if (file) {
      if (meta.aiUploaded === true) {
        await this.repo.softDeleteFileNode(file.id);
        await this.filesPort
          ?.detachBlobRef('ai_file_node', file.id)
          .catch(() => false);
      } else {
        const nextMeta = { ...meta };
        delete nextMeta.ragStatus;
        delete nextMeta.ragDocId;
        delete nextMeta.ragIndexedAt;
        delete nextMeta.ragError;
        await this.repo.updateFileMetadata(file.id, nextMeta).catch(() => {});
      }
    }

    return { deleted: true, id: docId };
  }
}
