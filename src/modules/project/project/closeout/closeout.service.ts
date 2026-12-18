import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EntityType } from '@prisma/client';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import { CloseoutRepository } from './closeout.repository';
import type { UpdateProjectCloseoutDto } from './dto/closeout.dto';

@Injectable()
export class CloseoutService {
  constructor(
    private readonly repository: CloseoutRepository,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async get(projectId: string) {
    const project = await this.repository.findProject(projectId);
    if (!project) throw new NotFoundException('Project not found');
    return {
      closeout: await this.repository.find(projectId),
      projectState: project.state,
    };
  }

  async save(
    projectId: string,
    actorId: string,
    input: UpdateProjectCloseoutDto,
  ) {
    const project = await this.repository.findProject(projectId);
    if (!project) throw new NotFoundException('Project not found');
    if (input.complete && project.state?.group !== 'completed') {
      throw new BadRequestException(
        'Project must be in the Completed state before closeout',
      );
    }
    const existing = await this.repository.find(projectId);
    const reopening = input.complete === false && Boolean(existing?.closedAt);
    const closeout = await this.repository.save(projectId, actorId, input);
    this.eventEmitter.emit(
      'activity.event',
      new DomainActivityEvent({
        entityType: EntityType.project,
        entityId: projectId,
        actorId,
        projectId,
        verb: input.complete
          ? 'closed_out'
          : reopening
            ? 'reopened'
            : 'closeout_updated',
        field: 'closeout',
      }),
    );
    return { closeout };
  }
}
