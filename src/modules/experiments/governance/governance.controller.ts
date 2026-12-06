import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import { ExperimentsAccessService } from '../core/access.service';
import {
  CreateCapsuleDto,
  CreateProtocolDto,
  CreateSweepDto,
  IssueTokenDto,
  UpdateProtocolStepsDto,
} from './governance.dto';
import { GovernanceService } from './governance.service';

@ApiTags('Experiment Governance')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiment-governance')
@UseGuards(JwtAuthGuard)
export class GovernanceController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly governance: GovernanceService,
  ) {}

  @Get('protocols')
  async listProtocols(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.governance.listProtocols(resolved);
  }

  @Post('protocols')
  async createProtocol(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CreateProtocolDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.createProtocol({
      ...dto,
      spaceId: resolved,
      userId,
    });
  }

  @Patch('protocols/:id/steps')
  async updateProtocolSteps(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: UpdateProtocolStepsDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.updateProtocolSteps(resolved, id, dto.steps);
  }

  @Delete('protocols/:id')
  async deleteProtocol(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.deleteProtocol(resolved, id);
  }

  @Get('sweeps')
  async listSweeps(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('experimentId') experimentId?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.governance.listSweeps(resolved, experimentId);
  }

  @Post('sweeps')
  async createSweep(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CreateSweepDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.createSweep({ ...dto, spaceId: resolved, userId });
  }

  @Get('sweeps/:id/analysis')
  async analyzeSweep(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.governance.analyzeSweep(resolved, id);
  }

  @Delete('sweeps/:id')
  async deleteSweep(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.deleteSweep(resolved, id);
  }

  @Get('capsules')
  async listCapsules(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('runId') runId?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.governance.listCapsules(resolved, runId);
  }

  @Get('capsules/:id/bundle')
  async getCapsuleBundle(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.governance.getCapsuleBundle(resolved, id);
  }

  @Post('capsules')
  async createCapsule(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CreateCapsuleDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.createCapsule({ ...dto, spaceId: resolved, userId });
  }

  @Delete('capsules/:id')
  async deleteCapsule(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.deleteCapsule(resolved, id);
  }

  @Get('tokens')
  async listTokens(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.governance.listTokens(resolved);
  }

  @Post('tokens')
  async issueToken(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: IssueTokenDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.issueToken(resolved, userId, dto.name);
  }

  @Delete('tokens/:id')
  async revokeToken(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.revokeToken(resolved, id);
  }
}
