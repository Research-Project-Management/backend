import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { StructureRepository } from './repositories/structure.repository';
import { PageNodeEntity } from './domain/node.entity';
import { FileTreeBuilder } from './domain/tree-builder';
import { StructureError, NodeNotFoundError } from './domain/structure.errors';
import { LatexOutlineEntryDto } from './domain/latex-outline.extractor';
import {
  CreateNodeDto,
  MoveNodeDto,
  RenameNodeDto,
  TreeNodeDto,
} from './dto/node.dto';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  PageDomainEventBus,
} from '@/modules/pages/core';
import { DocstoreService } from '@/modules/pages/docstore';
import { RealtimeFacade } from '@/modules/realtime/realtime.facade';
import {
  type NodeMutationContext,
  createNodeHelper,
  deleteNodeHelper,
  mkdirpInternalHelper,
  moveNodeHelper,
  renameNodeHelper,
} from './services/node-mutation';
import {
  type CachedDocSymbols,
  type ProjectSymbolCitationDto,
  type ProjectSymbolCommandDto,
  type ProjectSymbolEnvironmentDto,
  type ProjectSymbolLabelDto,
  type ProjectSymbolOutlineDto,
  type ProjectSymbolPackageDto,
  type ProjectSymbolsContext,
  type ProjectSymbolsResponseDto,
  getProjectOutlineHelper,
  getProjectSymbolsHelper,
} from './services/symbols-extractor';

export type {
  ProjectSymbolLabelDto,
  ProjectSymbolCitationDto,
  ProjectSymbolCommandDto,
  ProjectSymbolEnvironmentDto,
  ProjectSymbolPackageDto,
  ProjectSymbolOutlineDto,
  ProjectSymbolsResponseDto,
};

@Injectable()
export class StructureService {
  private static readonly MAX_DOC_SYMBOL_CACHE_ENTRIES = 2000;
  private readonly logger = new Logger(StructureService.name);
  private readonly domainEventBus: PageDomainEventBus;
  private readonly docSymbolsCache = new Map<string, CachedDocSymbols>();

  constructor(
    private readonly repository: StructureRepository,
    @Optional() private readonly realtimeService?: RealtimeFacade,
    @Optional() private readonly docstoreService?: DocstoreService,
    @Optional()
    @Inject(PageDomainEventBus)
    domainEventBus?: PageDomainEventBus,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    private readonly injectedLiveCollab?: LiveCollaborationPort,
  ) {
    if (!domainEventBus && process.env.NODE_ENV !== 'test') {
      this.logger.warn(
        'StructureService initialized without injected PageDomainEventBus; falling back to local bus.',
      );
    }
    this.domainEventBus =
      domainEventBus ?? new PageDomainEventBus(this.injectedLiveCollab);
  }

  private getMutationContext(): NodeMutationContext {
    return {
      repository: this.repository,
      logger: this.logger,
      domainEventBus: this.domainEventBus,
      realtimeService: this.realtimeService,
      docstoreService: this.docstoreService,
    };
  }

  private getSymbolsContext(): ProjectSymbolsContext {
    return {
      repository: this.repository,
      logger: this.logger,
      docstoreService: this.docstoreService,
      autoDetectRootDoc: (spaceId, docContents, existingNodes, pageId) =>
        this.autoDetectRootDoc(spaceId, docContents, existingNodes, pageId),
    };
  }

  public async getFileTree(
    spaceId: string,
    pageId?: string,
  ): Promise<TreeNodeDto[]> {
    const nodes = await this.repository.getAllNodes(spaceId, pageId);
    return FileTreeBuilder.buildTreeHierarchy(nodes);
  }

  public async getAllNodes(
    spaceId: string,
    parentId?: string,
    pageId?: string,
  ): Promise<PageNodeEntity[]> {
    const nodes = await this.repository.getAllNodes(spaceId, pageId);
    const trimmedParentId = parentId?.trim();
    if (!trimmedParentId) {
      return nodes;
    }
    if (trimmedParentId === 'root' || trimmedParentId === 'null') {
      return nodes.filter((n) => n.parentId === null);
    }
    const isKnownFolder = nodes.some(
      (n) => n.id === trimmedParentId && n.isFolder(),
    );
    if (isKnownFolder) {
      return nodes.filter((n) => n.parentId === trimmedParentId);
    }
    return nodes;
  }

  public async getNodeById(
    spaceId: string,
    nodeId: string,
  ): Promise<PageNodeEntity | null> {
    return await this.repository.findById(spaceId, nodeId);
  }

  public async getNodeByPath(
    spaceId: string,
    path: string,
    pageId?: string,
  ): Promise<PageNodeEntity | null> {
    return await this.repository.findByPath(spaceId, path, pageId);
  }

  public async createNode(
    spaceId: string,
    dto: CreateNodeDto,
    pageId?: string,
  ): Promise<PageNodeEntity> {
    return await createNodeHelper(
      this.getMutationContext(),
      spaceId,
      dto,
      pageId,
    );
  }

  public async mkdirp(
    spaceId: string,
    dirPath: string,
    pageId?: string,
  ): Promise<PageNodeEntity> {
    const node = await mkdirpInternalHelper(
      this.repository,
      spaceId,
      dirPath,
      pageId,
    );
    this.realtimeService?.broadcastFileTreeChange(spaceId, {
      action: 'mkdirp',
      node,
    });
    return node;
  }

  public async moveNode(
    spaceId: string,
    nodeId: string,
    dto: MoveNodeDto,
  ): Promise<PageNodeEntity> {
    return await moveNodeHelper(
      this.getMutationContext(),
      spaceId,
      nodeId,
      dto,
    );
  }

  public async renameNode(
    spaceId: string,
    nodeId: string,
    dto: RenameNodeDto,
  ): Promise<PageNodeEntity> {
    return await renameNodeHelper(
      this.getMutationContext(),
      spaceId,
      nodeId,
      dto,
    );
  }

  public async deleteNode(
    spaceId: string,
    nodeId: string,
  ): Promise<PageNodeEntity[]> {
    return await deleteNodeHelper(
      this.getMutationContext(),
      spaceId,
      nodeId,
      (pId, docContents, existingNodes, pgId) =>
        this.autoDetectRootDoc(pId, docContents, existingNodes, pgId),
    );
  }

  public async getRootDoc(
    spaceId: string,
    pageId?: string,
  ): Promise<PageNodeEntity | null> {
    return await this.repository.getRootDoc(spaceId, pageId);
  }

  public async setRootDoc(
    spaceId: string,
    nodeId: string,
  ): Promise<PageNodeEntity> {
    const found = await this.repository.findById(spaceId, nodeId);
    if (!found) {
      throw new NodeNotFoundError(nodeId);
    }
    found.assertCanBeRootDoc();

    await this.repository.setRootDoc(spaceId, found.id);
    found.markAsRootDoc(true);
    const node = (await this.repository.findById(spaceId, found.id)) ?? found;

    this.realtimeService?.broadcastFileTreeChange(spaceId, {
      action: 'set-root',
      node,
    });
    return node;
  }

  public async autoDetectRootDoc(
    spaceId: string,
    docContents: Map<string, string[]>,
    existingNodes?: PageNodeEntity[],
    pageId?: string | null,
  ): Promise<PageNodeEntity | null> {
    const existing = existingNodes
      ? (existingNodes.find((n) => n.isRootDoc) ?? null)
      : await this.repository.getRootDoc(spaceId, pageId);
    if (existing) {
      return existing;
    }

    const allNodes =
      existingNodes ?? (await this.repository.getAllNodes(spaceId, pageId));
    const detected = FileTreeBuilder.detectRootDoc(allNodes, docContents);

    if (detected) {
      await this.repository.setRootDoc(spaceId, detected.id);
      this.logger.log(
        `Auto-detected root document '${detected.path}' for project ${spaceId}`,
      );

      return (await this.repository.findById(spaceId, detected.id)) ?? detected;
    }

    return null;
  }

  public async reorderNode(
    spaceId: string,
    nodeId: string,
    sortOrder: number,
  ): Promise<void> {
    const existing = await this.repository.findById(spaceId, nodeId);
    const targetId = existing ? existing.id : nodeId;
    await this.repository.updateSortOrder(spaceId, targetId, sortOrder);
  }

  public async updateNodeFileId(
    spaceId: string,
    nodeId: string,
    fileId: string,
    sizeBytes?: number,
    hash?: string | null,
  ): Promise<PageNodeEntity> {
    if (!this.repository.updateNodeFileId) {
      throw new StructureError(
        'updateNodeFileId is not supported by this repository',
      );
    }
    const node = await this.repository.updateNodeFileId(
      spaceId,
      nodeId,
      fileId,
      sizeBytes,
      hash,
    );
    this.realtimeService?.broadcastFileTreeChange(spaceId, {
      action: 'update',
      node,
    });
    return node;
  }

  public async getProjectSymbols(
    spaceId: string,
    pageId?: string,
    preloadedNodes?: PageNodeEntity[],
  ): Promise<ProjectSymbolsResponseDto> {
    return await getProjectSymbolsHelper(
      this.getSymbolsContext(),
      this.docSymbolsCache,
      StructureService.MAX_DOC_SYMBOL_CACHE_ENTRIES,
      spaceId,
      pageId,
      preloadedNodes,
    );
  }

  public async getProjectOutline(
    spaceId: string,
    options?: { filePath?: string; docId?: string; content?: string },
    pageId?: string,
  ): Promise<{
    rootDocPath: string | null;
    entries: LatexOutlineEntryDto[];
    tree: LatexOutlineEntryDto[];
  }> {
    return await getProjectOutlineHelper(
      this.getSymbolsContext(),
      spaceId,
      options,
      pageId,
      this.docSymbolsCache,
      StructureService.MAX_DOC_SYMBOL_CACHE_ENTRIES,
    );
  }
}
