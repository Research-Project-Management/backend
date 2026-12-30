import { ForbiddenException, Injectable } from '@nestjs/common';
import { SpaceScopeService } from '@/core';
import { AuthzService, RolePolicy, Role } from '@/modules/identity/authz';

@Injectable()
export class ExperimentsAccessService {
  constructor(
    private readonly accessService: AuthzService,
    private readonly spaceScope: SpaceScopeService,
  ) {}

  async resolveSpaceAccess(
    userId: string,
    rawSpaceId: string,
    action: 'read' | 'write',
  ): Promise<string> {
    const context = await this.spaceScope.resolveContext(rawSpaceId, userId);
    if (context.spaceType === 'personal') return context.spaceId;

    const role = await this.accessService.getRole(context.projectId!, userId);

    if (!role)
      throw new ForbiddenException('You are not a member of this project');
    if (
      action === 'write' &&
      !RolePolicy.satisfiesMinRole(role, Role.CONTRIBUTOR)
    ) {
      throw new ForbiddenException('Viewers cannot modify experiments');
    }

    return context.spaceId;
  }

  async assertSpaceAccess(
    userId: string,
    spaceId: string,
    action: 'read' | 'write',
  ): Promise<void> {
    await this.resolveSpaceAccess(userId, spaceId, action);
  }
}
