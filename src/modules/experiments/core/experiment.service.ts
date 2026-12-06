import { Injectable, NotFoundException } from '@nestjs/common';
import {
  ACM_DOMAIN_SPECS,
  normalizeExperimentCode,
} from './domain/experiment.domain';
import { ExperimentRepository } from './experiment.repository';
import type { AcmDomain } from './types/experiments.type';

@Injectable()
export class ExperimentService {
  constructor(private readonly repo: ExperimentRepository) {}

  listDomainSpecs() {
    return Object.values(ACM_DOMAIN_SPECS);
  }

  list(spaceId: string, includeDeleted = false) {
    return this.repo.listBySpace(spaceId, includeDeleted);
  }

  async getById(spaceId: string, id: string) {
    const exp = await this.repo.findById(spaceId, id);
    if (!exp) throw new NotFoundException(`Experiment ${id} not found`);
    return exp;
  }

  create(input: {
    spaceId: string;
    userId: string;
    code: string;
    name: string;
    domain?: AcmDomain;
    hypothesis?: string;
    paperRefId?: string;
    protocolId?: string;
  }) {
    return this.repo.create({
      spaceId: input.spaceId,
      createdById: input.userId,
      code: normalizeExperimentCode(input.code),
      name: input.name.trim(),
      domain: input.domain ?? 'ai-ml',
      hypothesis: input.hypothesis ?? null,
      paperRefId: input.paperRefId ?? null,
      protocolId: input.protocolId ?? null,
    });
  }

  async update(
    spaceId: string,
    id: string,
    input: {
      name?: string;
      domain?: AcmDomain;
      hypothesis?: string | null;
      paperRefId?: string | null;
      protocolId?: string | null;
    },
  ) {
    const res = await this.repo.update(spaceId, id, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.domain !== undefined ? { domain: input.domain } : {}),
      ...(input.hypothesis !== undefined
        ? { hypothesis: input.hypothesis }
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
    return this.getById(spaceId, id);
  }

  async softDelete(spaceId: string, id: string) {
    const res = await this.repo.softDelete(spaceId, id);
    if (res.count === 0)
      throw new NotFoundException(`Experiment ${id} not found`);
    return { deleted: true };
  }

  async restore(spaceId: string, id: string) {
    const res = await this.repo.restore(spaceId, id);
    if (res.count === 0)
      throw new NotFoundException(`Experiment ${id} not found`);
    return this.getById(spaceId, id);
  }
}
