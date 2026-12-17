import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import type { FastifyReply } from 'fastify';
import { ApiEnvelopeResponse, BypassEnvelope } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ExperimentsAccessService } from '../core/access.service';
import {
  SWEEP_METHODS,
  type SweepMethod,
} from '../core/types/experiments.type';
import {
  AskSweepSuggestionDto,
  AttestCapsuleDto,
  CreateCapsuleDto,
  CreateProtocolDto,
  CreateSweepDto,
  IssueTokenDto,
  UpdateProtocolStepsDto,
  UpdateSweepDto,
} from './governance.dto';
import {
  AuditLogListResponseDto,
  CapsuleAttestationResponseDto,
  CapsuleBundleResponseDto,
  CapsuleResponseDto,
  DeletedResponseDto,
  ExperimentTokenResponseDto,
  IssuedTokenResponseDto,
  ProtocolResponseDto,
  RevokedResponseDto,
  SweepAnalysisResponseDto,
  SweepListItemResponseDto,
  SweepResponseDto,
  SweepTrialResponseDto,
  SweepWithRunsDto,
} from './governance-response.dto';
import { GovernanceService } from './governance.service';

@ApiTags('Experiment Governance')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiment-governance')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class GovernanceController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly governance: GovernanceService,
  ) {}

  @Get('protocols')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(ProtocolResponseDto, { isArray: true })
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
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  @ApiEnvelopeResponse(ProtocolResponseDto, { status: HttpStatus.CREATED })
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
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiEnvelopeResponse(ProtocolResponseDto, { nullable: true })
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
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiEnvelopeResponse(DeletedResponseDto)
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
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(SweepListItemResponseDto, { isArray: true })
  async listSweeps(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('experimentId') experimentId?: string,
    @Query('method') method?: SweepMethod,
  ) {
    const cleanExpId = experimentId?.trim();
    if (cleanExpId && !isUUID(cleanExpId)) {
      throw new BadRequestException(
        'Query param "experimentId" must be a valid UUID',
      );
    }
    if (
      method !== undefined &&
      !(SWEEP_METHODS as readonly string[]).includes(method)
    ) {
      throw new BadRequestException(`Invalid sweep method "${method}"`);
    }
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.governance.listSweeps(resolved, cleanExpId, method);
  }

  @Post('sweeps')
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  @ApiEnvelopeResponse(SweepResponseDto, { status: HttpStatus.CREATED })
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

  @Post('sweeps/:id/ask')
  @RequirePermission(Permission.EXPERIMENT_RUN)
  @ApiEnvelopeResponse(SweepTrialResponseDto, { status: HttpStatus.CREATED })
  async askSweepTrial(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: AskSweepSuggestionDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.askSweepTrial({
      ...dto,
      spaceId: resolved,
      userId,
      sweepId: id,
    });
  }

  @Get('sweeps/:id/analysis')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(SweepAnalysisResponseDto)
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

  @Patch('sweeps/:id')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiEnvelopeResponse(SweepWithRunsDto, { nullable: true })
  async updateSweep(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSweepDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.updateSweep(resolved, id, dto);
  }

  @Delete('sweeps/:id')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiEnvelopeResponse(DeletedResponseDto)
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
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(CapsuleResponseDto, { isArray: true })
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
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(CapsuleBundleResponseDto)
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

  @Get('capsules/:id/archive')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @BypassEnvelope()
  @ApiOkResponse({
    description: 'Capsule ZIP archive (application/zip)',
    content: {
      'application/zip': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async downloadCapsuleArchive(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    const archive = await this.governance.getCapsuleArchiveZip(resolved, id);
    reply
      .header('Content-Type', 'application/zip')
      .header(
        'Content-Disposition',
        `attachment; filename="${archive.filename}"`,
      )
      .header('Content-Length', String(archive.buffer.byteLength));
    return archive.buffer;
  }

  @Post('capsules')
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  @ApiEnvelopeResponse(CapsuleResponseDto, { status: HttpStatus.CREATED })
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

  @Post('capsules/:id/attest')
  @RequirePermission(Permission.EXPERIMENT_RUN)
  @ApiEnvelopeResponse(CapsuleAttestationResponseDto, {
    status: HttpStatus.CREATED,
  })
  async attestCapsule(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: AttestCapsuleDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.governance.attestCapsule({
      spaceId: resolved,
      userId,
      capsuleId: id,
      observedMetrics: dto.observedMetrics,
      checksumsPassed: dto.checksumsPassed,
      tolerance: dto.tolerance,
      verifierHost: dto.verifierHost,
    });
  }

  @Get('audit-logs')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(AuditLogListResponseDto)
  async listAuditLogs(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('entityId') entityId?: string,
    @Query('limit') limit?: string,
  ) {
    let parsedLimit: number | undefined;
    if (limit !== undefined && limit.trim() !== '') {
      const n = Number(limit);
      if (!Number.isInteger(n) || n < 1 || n > 200) {
        throw new BadRequestException(
          'Query param "limit" must be an integer between 1 and 200',
        );
      }
      parsedLimit = n;
    }
    const cleanEntityId = entityId?.trim();
    if (cleanEntityId && !isUUID(cleanEntityId)) {
      throw new BadRequestException(
        'Query param "entityId" must be a valid UUID',
      );
    }
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.governance.listAuditLogs(resolved, cleanEntityId, parsedLimit);
  }

  @Delete('capsules/:id')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiEnvelopeResponse(DeletedResponseDto)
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
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(ExperimentTokenResponseDto, { isArray: true })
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
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  @ApiEnvelopeResponse(IssuedTokenResponseDto, { status: HttpStatus.CREATED })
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
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : undefined;
    return this.governance.issueToken(resolved, userId, dto.name, expiresAt);
  }

  @Delete('tokens/:id')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiEnvelopeResponse(RevokedResponseDto)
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
