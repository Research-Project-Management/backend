import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { SpaceScopeService } from '@/core';
import { type ILibraryFacade, LIBRARY_FACADE } from '@/modules/library';
import { EXPERIMENTS_DOMAIN_EVENTS } from '@/modules/realtime';
import { EXPERIMENTS_REDIS_KEYS } from './types/redis-keys.type';
import {
  ACM_DOMAIN_SPECS,
  normalizeExperimentCode,
} from './domain/experiment.domain';
import { EVALUATION_CAPABILITIES } from './domain/evaluation-capability.domain';
import { ExperimentsCacheService } from './experiments-cache.service';
import { ExperimentRepository } from './experiment.repository';
import type { AcmDomain, ConclusionStatus } from './types/experiments.type';

@Injectable()
export class ExperimentService {
  constructor(
    private readonly repo: ExperimentRepository,
    private readonly spaceScope: SpaceScopeService,
    @Optional()
    @Inject(LIBRARY_FACADE)
    private readonly libraryFacade?: ILibraryFacade,
    @Optional()
    private readonly events?: EventEmitter2,
    @Optional()
    private readonly expCache?: ExperimentsCacheService,
  ) {}

  listDomainSpecs() {
    return Object.values(ACM_DOMAIN_SPECS);
  }

  listEvaluationCapabilities() {
    return EVALUATION_CAPABILITIES;
  }

  list(spaceId: string, includeDeleted = false, paperRefId?: string) {
    if (!this.expCache) {
      return this.repo.listBySpace(spaceId, includeDeleted, paperRefId);
    }
    return this.expCache.getVersionedOrCompute(
      EXPERIMENTS_REDIS_KEYS.groupsEpoch(spaceId),
      (epoch) =>
        EXPERIMENTS_REDIS_KEYS.groups(
          spaceId,
          includeDeleted,
          paperRefId,
          epoch,
        ),
      EXPERIMENTS_REDIS_KEYS.groupsTtlSeconds,
      () => this.repo.listBySpace(spaceId, includeDeleted, paperRefId),
    );
  }

  async getById(spaceId: string, id: string) {
    const exp = await this.repo.findById(spaceId, id);
    if (!exp) throw new NotFoundException(`Experiment ${id} not found`);
    return exp;
  }

  private async assertOptionalSpaceRefs(
    spaceId: string,
    refs: { protocolId?: string | null; paperRefId?: string | null },
  ) {
    if (
      refs.protocolId &&
      typeof this.repo.findProtocolInSpace === 'function'
    ) {
      const proto = await this.repo.findProtocolInSpace(
        spaceId,
        refs.protocolId,
      );
      if (!proto) {
        throw new NotFoundException(
          `Protocol ${refs.protocolId} not found in space`,
        );
      }
    }
    if (
      refs.paperRefId &&
      typeof this.repo.findLibraryItemInSpace === 'function'
    ) {
      const paper = await this.repo.findLibraryItemInSpace(
        spaceId,
        refs.paperRefId,
      );
      if (!paper) {
        throw new NotFoundException(
          `Library item ${refs.paperRefId} not found in space`,
        );
      }
    }
  }

  async create(input: {
    spaceId: string;
    userId: string;
    code: string;
    name: string;
    domain: AcmDomain;
    hypothesis?: string;
    conclusionStatus?: ConclusionStatus;
    conclusionSummary?: string;
    paperRefId?: string;
    protocolId?: string;
  }) {
    await this.assertOptionalSpaceRefs(input.spaceId, {
      protocolId: input.protocolId,
      paperRefId: input.paperRefId,
    });
    const created = await this.repo.create({
      spaceId: input.spaceId,
      createdById: input.userId,
      code: normalizeExperimentCode(input.code),
      name: input.name.trim(),
      domain: input.domain,
      hypothesis: input.hypothesis ?? null,
      conclusionStatus: input.conclusionStatus ?? 'open',
      conclusionSummary: input.conclusionSummary ?? null,
      paperRefId: input.paperRefId ?? null,
      protocolId: input.protocolId ?? null,
    });
    this.events?.emit('experiment.created', {
      entityId: created.id,
      actorId: input.userId,
      spaceId: input.spaceId,
      verb: 'created',
      field: 'experiment',
      newValue: created.name,
    });
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.GROUP_CHANGED, {
      spaceId: input.spaceId,
      experimentId: created.id,
      action: 'created',
    });
    return created;
  }

  async update(
    spaceId: string,
    id: string,
    input: {
      name?: string;
      domain?: AcmDomain;
      hypothesis?: string | null;
      conclusionStatus?: ConclusionStatus;
      conclusionSummary?: string | null;
      paperRefId?: string | null;
      protocolId?: string | null;
    },
  ) {
    await this.assertOptionalSpaceRefs(spaceId, {
      protocolId: input.protocolId,
      paperRefId: input.paperRefId,
    });
    const res = await this.repo.update(spaceId, id, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.domain !== undefined ? { domain: input.domain } : {}),
      ...(input.hypothesis !== undefined
        ? { hypothesis: input.hypothesis }
        : {}),
      ...(input.conclusionStatus !== undefined
        ? { conclusionStatus: input.conclusionStatus }
        : {}),
      ...(input.conclusionSummary !== undefined
        ? { conclusionSummary: input.conclusionSummary }
        : {}),
      ...(input.paperRefId !== undefined
        ? { paperRefId: input.paperRefId }
        : {}),
      ...(input.protocolId !== undefined
        ? { protocolId: input.protocolId }
        : {}),
    });
    if (res.count === 0)
      throw new NotFoundException(`Experiment ${id} not found`);
    const updated = await this.getById(spaceId, id);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.GROUP_CHANGED, {
      spaceId,
      experimentId: id,
      action: 'updated',
    });
    return updated;
  }

  async getImpact(spaceId: string, id: string) {
    await this.getById(spaceId, id);
    if (typeof this.repo.getDeletionImpact !== 'function') {
      return {
        runCount: 0,
        capsuleCount: 0,
        pageSyncCount: 0,
        affectedPaths: [],
      };
    }
    return this.repo.getDeletionImpact(spaceId, id);
  }

  async softDelete(spaceId: string, id: string) {
    if (
      typeof this.repo.hasFrozenRunsInExperiment === 'function' &&
      (await this.repo.hasFrozenRunsInExperiment(spaceId, id))
    ) {
      throw new BadRequestException(
        'Cannot trash an experiment group containing camera-ready frozen runs',
      );
    }
    const res = await this.repo.softDelete(spaceId, id);
    if (res.count === 0)
      throw new NotFoundException(`Experiment ${id} not found`);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.GROUP_CHANGED, {
      spaceId,
      experimentId: id,
      action: 'deleted',
    });
    return { deleted: true };
  }

  async restore(spaceId: string, id: string) {
    const res = await this.repo.restore(spaceId, id);
    if (res.count === 0)
      throw new NotFoundException(`Experiment ${id} not found`);
    const restored = await this.getById(spaceId, id);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.GROUP_CHANGED, {
      spaceId,
      experimentId: id,
      action: 'restored',
    });
    return restored;
  }

  async hardDelete(spaceId: string, id: string) {
    const res = await this.repo.hardDeleteTrashed(spaceId, id);
    if (res.count === 0) {
      throw new NotFoundException(`Trashed experiment ${id} not found`);
    }
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.GROUP_CHANGED, {
      spaceId,
      experimentId: id,
      action: 'purged',
      permanent: true,
    });
    return { deleted: true, permanent: true };
  }

  async searchLibraryPapers(userId: string, spaceId: string, query?: string) {
    if (!this.libraryFacade) return [];
    const context = await this.spaceScope.resolveContext(spaceId, userId);
    const projectId =
      context.spaceType === 'project' ? context.projectId : undefined;
    return this.libraryFacade.searchItems(
      userId,
      query?.trim() ?? '',
      projectId,
    );
  }

  listProjectWorkItems(spaceId: string, search?: string) {
    return this.repo.listProjectWorkItems(spaceId, search?.trim() || undefined);
  }

  listWorkItemLinks(spaceId: string, workItemId?: string, entityId?: string) {
    return this.repo.listWorkItemLinks({
      spaceId,
      workItemId: workItemId?.trim() || undefined,
      entityId: entityId?.trim() || undefined,
    });
  }

  async linkWorkItem(
    spaceId: string,
    input: {
      workItemId: string;
      entityId: string;
      experimentId?: string;
      runId?: string;
      title: string;
    },
  ) {
    const workItem = await this.repo.findWorkItemInProject(
      spaceId,
      input.workItemId,
    );
    if (!workItem) {
      throw new NotFoundException(
        `Work item ${input.workItemId} not found in project`,
      );
    }

    let resolvedKind: 'run' | 'experiment' = input.runId ? 'run' : 'experiment';
    const target = await this.repo.findExperimentOrRunInSpace(
      spaceId,
      input.entityId,
    );
    if (!target) {
      throw new NotFoundException(
        `Experiment entity ${input.entityId} not found in space`,
      );
    }
    if (target.kind === 'run' && target.run.isFrozen) {
      throw new BadRequestException(
        'Cannot modify work-item links on a camera-ready frozen run',
      );
    }
    resolvedKind = target.kind;

    const canonicalExperimentId =
      target.kind === 'run' ? target.run.experimentId : target.exp.id;
    const canonicalRunId = target.kind === 'run' ? target.run.id : null;

    return this.repo.upsertWorkItemLink({
      workItemId: workItem.id,
      entityId: input.entityId,
      title: input.title.trim(),
      metadata: {
        kind: resolvedKind,
        experimentId: canonicalExperimentId,
        runId: canonicalRunId,
        title: input.title.trim(),
      },
    });
  }

  async unlinkWorkItem(spaceId: string, workItemId: string, entityId: string) {
    if (!workItemId?.trim() || !entityId?.trim()) {
      throw new BadRequestException(
        'workItemId and entityId are required to unlink',
      );
    }
    const workItem = await this.repo.findWorkItemInProject(spaceId, workItemId);
    if (!workItem) {
      throw new NotFoundException(
        `Work item ${workItemId} not found in project`,
      );
    }
    const target = await this.repo.findExperimentOrRunInSpace(
      spaceId,
      entityId,
    );
    if (!target) {
      throw new NotFoundException(
        `Experiment entity ${entityId} not found in space`,
      );
    }
    if (target.kind === 'run' && target.run.isFrozen) {
      throw new BadRequestException(
        'Cannot unlink work item from a camera-ready frozen run',
      );
    }
    await this.repo.deleteWorkItemLink(workItem.id, entityId);
    return { unlinked: true };
  }
}
