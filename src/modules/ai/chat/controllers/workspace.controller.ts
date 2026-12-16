import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  JwtAuthGuard,
  VerifiedEmailGuard,
} from '@/modules/identity/auth';
import { Permission, Role, roleHasPermission } from '@/modules/identity/authz';
import { SpaceAccessService } from '../../access/services/space.service';
import { AI_ENGINE_PORT } from '../../ai.constant';
import type { IAiEnginePort } from '../../engine/engine.port';
import type { ResolvedSpaceScope } from '../../access/types/access.type';
import { isSafeResolvedExternalUrl } from '../domain/url.validator';
import {
  QueryDto,
  ResumeDto,
  UpsertMcpServerDto,
  UpsertMemoryDto,
} from '../dto/query.dto';
import { ChatService } from '../services/chat.service';

/** Personal spaces (no project) are owner-only; project spaces require AI_MANAGE_PROMPTS. */
function assertCanManageMcp(scope: ResolvedSpaceScope): void {
  if (scope.projectId === null) return;
  if (
    !scope.projectRole ||
    !roleHasPermission(scope.projectRole as Role, Permission.AI_MANAGE_PROMPTS)
  ) {
    throw new ForbiddenException(
      'Only project owners or coordinators can manage MCP servers',
    );
  }
}

@ApiTags('AI - Workspace')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/ai')
@UseGuards(JwtAuthGuard)
export class WorkspaceController {
  constructor(
    private readonly spaceAccess: SpaceAccessService,
    private readonly chatService: ChatService,
    @Inject(AI_ENGINE_PORT)
    private readonly engine: IAiEnginePort,
  ) {}

  @Get('commands')
  @ApiOperation({ summary: 'List supported slash commands for AI Composer' })
  async listCommands() {
    const commands = await this.engine.listCommands();
    return { commands };
  }

  @Get('presets')
  @ApiOperation({ summary: 'List version-pinned AI agent presets' })
  async listPresets() {
    const presets = await this.engine.listPresets();
    return { presets };
  }

  @Get('skills')
  @ApiOperation({ summary: 'List progressively disclosed AI skills' })
  async listSkills() {
    return this.engine.listSkills();
  }

  @Get('mcp')
  @ApiOperation({ summary: 'List Streamable HTTP MCP servers for a workspace' })
  async listMcpServers(
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.listMcpServers(scope.spaceId);
  }

  @Put('mcp/:slug')
  @UseGuards(VerifiedEmailGuard)
  @ApiOperation({ summary: 'Register or update a workspace MCP server' })
  async upsertMcpServer(
    @CurrentUser('id') userId: string,
    @Param('slug') slug: string,
    @Body() dto: UpsertMcpServerDto,
    @Query('spaceId') spaceId?: string,
  ) {
    if (!(await isSafeResolvedExternalUrl(dto.url))) {
      throw new BadRequestException(
        'MCP server URL must be a valid public HTTP(S) endpoint',
      );
    }
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    assertCanManageMcp(scope);
    return this.engine.upsertMcpServer(scope.spaceId, slug, {
      url: dto.url.trim(),
      ...(dto.toolLoading ? { tool_loading: dto.toolLoading } : {}),
      ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
      ...(dto.headers ? { headers: dto.headers } : {}),
    });
  }

  @Delete('mcp/:slug')
  @UseGuards(VerifiedEmailGuard)
  @ApiOperation({ summary: 'Remove a workspace MCP server registration' })
  async deleteMcpServer(
    @CurrentUser('id') userId: string,
    @Param('slug') slug: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    assertCanManageMcp(scope);
    return this.engine.deleteMcpServer(scope.spaceId, slug);
  }

  @Post('mcp/:slug/refresh')
  @UseGuards(VerifiedEmailGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh tool descriptors for a workspace MCP server',
  })
  async refreshMcpServer(
    @CurrentUser('id') userId: string,
    @Param('slug') slug: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.refreshMcpServer(scope.spaceId, slug);
  }

  @Get('memory')
  @ApiOperation({ summary: 'List workspace memory preferences for a space' })
  async listMemory(
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.listSpaceMemory(scope.spaceId);
  }

  @Put('memory/:key')
  @UseGuards(VerifiedEmailGuard)
  @ApiOperation({ summary: 'Upsert one workspace memory preference' })
  async upsertMemory(
    @CurrentUser('id') userId: string,
    @Param('key') key: string,
    @Body() dto: UpsertMemoryDto,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.upsertSpaceMemory(scope.spaceId, key, dto.value);
  }

  @Delete('memory/keys/:key')
  @UseGuards(VerifiedEmailGuard)
  @ApiOperation({ summary: 'Delete one workspace memory preference by key' })
  async deleteMemoryKey(
    @CurrentUser('id') userId: string,
    @Param('key') key: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.deleteSpaceMemory(scope.spaceId, key);
  }

  @Delete('memory/keys')
  @UseGuards(VerifiedEmailGuard)
  @ApiOperation({
    summary: 'Clear all workspace memory preferences in a space',
  })
  async clearMemoryKeys(
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.clearSpaceMemory(scope.spaceId);
  }

  @Get('traces/:traceId/audit')
  @ApiOperation({
    summary: 'Inspect model-visible prompt and token audit records for a trace',
  })
  async getTraceAudit(
    @CurrentUser('id') userId: string,
    @Param('traceId') traceId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    const scope = await this.spaceAccess.resolveSpace(userId, spaceId);
    return this.engine.getTraceAudit(scope.spaceId, traceId);
  }

  @Post('chat/:chatId/runs')
  @UseGuards(VerifiedEmailGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Start a detached AI background run with Idempotency-Key support',
  })
  async startRun(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Body() dto: QueryDto,
    @Headers('authorization') authorization?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const engineRequest = await this.chatService.prepareDetachedStartRun(
      userId,
      chatId,
      dto,
      authorization,
    );
    return this.engine.startRun(chatId, engineRequest, idempotencyKey);
  }

  @Post('chat/:chatId/runs/resume')
  @UseGuards(VerifiedEmailGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Resume a HITL run in the background with Idempotency-Key support',
  })
  async resumeRun(
    @CurrentUser('id') userId: string,
    @Param('chatId') chatId: string,
    @Body() dto: ResumeDto,
    @Headers('authorization') authorization?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const engineRequest = await this.chatService.prepareResumeTurn(
      userId,
      { ...dto, chatId },
      authorization,
    );
    return this.engine.resumeRun(chatId, engineRequest, idempotencyKey);
  }
}
