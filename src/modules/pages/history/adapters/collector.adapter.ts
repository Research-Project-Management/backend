/**
 * history/adapters/collector.adapter.ts
 * Driven Cross-Context Adapter collecting current page trees (with batch prefetch +
 * bounded-concurrency fallback) and streaming snapshot ZIPs.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Readable } from 'node:stream';
import { mapWithConcurrency } from '@/core';
import { FILES_PORT } from '@/modules/files/files.constant';
import { type IFilesPort } from '@/modules/files/types/files.type';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  NOOP_LIVE_COLLABORATION,
  createZipStream,
  type ZipEntry,
} from '@/modules/pages/core';
import { DocstoreService, type DocResponseDto } from '@/modules/pages/docstore';
import {
  FilestoreService,
  IBinaryStoragePort,
  type PageBinaryAsset,
} from '@/modules/pages/filestore';
import {
  StructureService,
  type PageNodeEntity,
} from '@/modules/pages/structure';
import { FileSnapshotVo, Snapshot } from '../domain/snapshot';

export const COLLECT_CONCURRENCY = 12;
const DEFAULT_MANUSCRIPT_BUCKET = 'manuscript-files';

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function toFileSnapshotVoFromAsset(
  node: PageNodeEntity,
  fileId: string,
  fileMeta: PageBinaryAsset,
): FileSnapshotVo {
  const hashString = fileMeta.hash
    ? typeof fileMeta.hash.getValue === 'function'
      ? fileMeta.hash.getValue()
      : String(fileMeta.hash)
    : node.hash || '';
  const storageKey = fileMeta.storageKey
    ? typeof fileMeta.storageKey.getValue === 'function'
      ? fileMeta.storageKey.getValue()
      : String(fileMeta.storageKey)
    : null;
  return FileSnapshotVo.createFile(
    node.path,
    fileId,
    hashString,
    fileMeta.sizeBytes || node.sizeBytes || 0,
    storageKey,
    fileMeta.blobId ?? null,
  );
}

@Injectable()
export class SnapshotCollectorAdapter {
  private readonly logger = new Logger(SnapshotCollectorAdapter.name);
  private readonly liveCollab: LiveCollaborationPort;

  constructor(
    private readonly structureService: StructureService,
    private readonly docstoreService: DocstoreService,
    @Optional() private readonly filestoreService?: FilestoreService,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    liveCollab?: LiveCollaborationPort,
    @Optional()
    @Inject(IBinaryStoragePort)
    private readonly binaryStorage?: IBinaryStoragePort,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
  ) {
    this.liveCollab = liveCollab ?? NOOP_LIVE_COLLABORATION;
  }

  public async collectCurrentState(
    projectId: string,
    pageId?: string,
  ): Promise<Map<string, FileSnapshotVo>> {
    const nodes = await this.structureService.getAllNodes(
      projectId,
      undefined,
      pageId,
    );

    const nonFolderNodes = nodes.filter((n) => !n.isFolder());
    const docIds = nonFolderNodes
      .filter((n) => n.isDoc() && Boolean(n.docId))
      .map((n) => n.docId as string);
    const hasFileNodes = nonFolderNodes.some(
      (n) => n.type === 'FILE' && Boolean(n.fileId),
    );

    await this.liveCollab.flushDocs(projectId, docIds).catch(() => []);

    const prefetchedDocs = new Map<string, DocResponseDto>();
    const prefetchedFiles = new Map<string, PageBinaryAsset>();

    await Promise.all([
      docIds.length > 0 && typeof this.docstoreService?.getAllDocs === 'function'
        ? this.docstoreService
            .getAllDocs(projectId, pageId)
            .then((docs) => {
              for (const doc of docs ?? []) {
                const key = doc.id || doc._id;
                if (key) prefetchedDocs.set(key, doc);
              }
            })
            .catch(() => undefined)
        : Promise.resolve(),
      hasFileNodes && typeof this.filestoreService?.listFiles === 'function'
        ? this.filestoreService
            .listFiles(projectId, false, pageId)
            .then((files) => {
              for (const f of files ?? []) {
                if (f.id) prefetchedFiles.set(f.id, f);
              }
            })
            .catch(() => undefined)
        : Promise.resolve(),
    ]);

    const collected = await mapWithConcurrency<
      PageNodeEntity,
      FileSnapshotVo | null
    >(
      nonFolderNodes,
      COLLECT_CONCURRENCY,
      async (node: PageNodeEntity): Promise<FileSnapshotVo | null> => {
        if (node.isDoc() && node.docId) {
          try {
            const doc =
              prefetchedDocs.get(node.docId) ??
              (await this.docstoreService.getDoc(projectId, node.docId));
            return FileSnapshotVo.createDoc(
              node.path,
              node.docId,
              doc.lines || [''],
              doc.hash || '',
              node.isRootDoc,
            );
          } catch (error) {
            this.logger.error(
              `Error collecting doc ${node.docId} at path ${node.path}: ${error}`,
            );
          }
        } else if (node.type === 'FILE' && node.fileId) {
          try {
            const fileMeta =
              prefetchedFiles.get(node.fileId) ??
              (this.filestoreService
                ? await this.filestoreService.getFileMetadata(
                    projectId,
                    node.fileId,
                  )
                : null);
            if (!fileMeta) return null;
            return toFileSnapshotVoFromAsset(node, node.fileId, fileMeta);
          } catch (error) {
            this.logger.error(
              `Error collecting file ${node.fileId} at path ${node.path}: ${error}`,
            );
          }
        }
        return null;
      },
    );

    const filesMap = new Map<string, FileSnapshotVo>();
    for (const vo of collected) {
      if (vo) filesMap.set(vo.path, vo);
    }
    return filesMap;
  }

  public createSnapshotZipStream(
    projectId: string,
    snapshot: Snapshot,
  ): { zipStream: Readable; fileCount: number } {
    const entries: ZipEntry[] = [];
    const snapshotFiles = snapshot.files;

    for (const [filePath, fileVo] of snapshotFiles.entries()) {
      const relPath = filePath.replace(/^\/+/, '');
      if (!relPath) continue;

      if (fileVo.type === 'doc') {
        const textContent = (fileVo.lines || ['']).join('\n');
        entries.push({
          path: relPath,
          data: Buffer.from(textContent, 'utf8'),
          date: snapshot.createdAt,
        });
      } else if (
        fileVo.type === 'file' &&
        (fileVo.storageKey || fileVo.fileId)
      ) {
        const pinnedStorageKey = fileVo.storageKey?.trim() || null;
        const fileId = fileVo.fileId ?? null;
        entries.push({
          path: relPath,
          date: snapshot.createdAt,
          getData: async () => {
            try {
              if (pinnedStorageKey) {
                if (this.binaryStorage) {
                  const stream = await this.binaryStorage.getObjectStream(
                    DEFAULT_MANUSCRIPT_BUCKET,
                    pinnedStorageKey,
                  );
                  return await streamToBuffer(stream);
                }
                if (typeof this.filesPort?.getObjectStream === 'function') {
                  const obj = await this.filesPort.getObjectStream(
                    pinnedStorageKey,
                  );
                  return await streamToBuffer(obj.stream);
                }
              }

              if (fileId && this.filestoreService) {
                const streamResult = await this.filestoreService.openReadStream(
                  projectId,
                  fileId,
                );
                return await streamToBuffer(streamResult.stream);
              }
              return null;
            } catch (err) {
              this.logger.warn(
                `Failed to read historical file ${pinnedStorageKey ?? fileId ?? ''} (${relPath}) for snapshot ZIP: ${err}`,
              );
              return null;
            }
          },
        });
      }
    }

    if (entries.length === 0) {
      entries.push({
        path: 'main.tex',
        data: Buffer.from(
          '\\documentclass{article}\n\\begin{document}\n\\end{document}',
          'utf8',
        ),
        date: snapshot.createdAt,
      });
    }

    return {
      zipStream: createZipStream(entries),
      fileCount: entries.length,
    };
  }
}
