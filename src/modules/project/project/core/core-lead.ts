import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EntityType } from '@prisma/client';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import { CoreRepository } from './core.repository';
import { ProjectWithMembers } from './types/project.type';

export interface SetProjectLeadDependencies {
  projectRepo: CoreRepository;
  eventEmitter?: EventEmitter2;
  invalidateProjectCache: (
    projectId: string,
    affectedUserIds: string[],
  ) => Promise<void>;
}

export async function setProjectLead(
  dependencies: SetProjectLeadDependencies,
  projectId: string,
  leadUserId: string,
  actorId: string,
): Promise<{ project: ProjectWithMembers }> {
  const existing = await dependencies.projectRepo.findProjectById(projectId);
  if (!existing) throw new NotFoundException('Project not found');
  if (!existing.members?.some((member) => member.userId === leadUserId)) {
    throw new BadRequestException('Project lead must be an existing member');
  }

  const project = await dependencies.projectRepo.setProjectLead(
    projectId,
    leadUserId,
  );
  await dependencies.invalidateProjectCache(
    projectId,
    project.members?.map((member) => member.userId) || [],
  );
  dependencies.eventEmitter?.emit(
    'project.lead_updated',
    new DomainActivityEvent({
      entityType: EntityType.project,
      entityId: projectId,
      verb: 'lead_updated',
      actorId,
      projectId,
      newValue: leadUserId,
    }),
  );
  return { project };
}
