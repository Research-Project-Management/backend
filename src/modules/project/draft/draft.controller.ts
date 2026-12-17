import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
} from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import { WorkItemWrapperResponseDto } from '@/modules/project/work-item/core/dto/work-item-response.dto';
import { DraftService } from './draft.service';
import { normalizeDraftProjectId } from './draft.repository';
import {
  CreateDraftDto,
  UpdateDraftDto,
  PublishDraftDto,
  QueryDraftDto,
} from './dto/draft.dto';
import {
  DeleteDraftResponseDto,
  DraftListResponseDto,
  WorkItemDraftResponseDto,
} from './dto/draft-response.dto';

@ApiTags('drafts')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/work-items/drafts')
@UseGuards(JwtAuthGuard)
export class DraftController {
  constructor(private readonly draftService: DraftService) {}

  @Get()
  @ApiOperation({
    summary: 'Get all draft work items for the current user (My Drafts)',
  })
  @ApiEnvelopeResponse(DraftListResponseDto, {
    description: 'User work item drafts',
  })
  async getMyDrafts(
    @CurrentUser('id') userId: string,
    @Query() queryDraftDto: QueryDraftDto,
  ) {
    queryDraftDto.projectId = normalizeDraftProjectId(
      queryDraftDto.projectId,
      userId,
    );
    return this.draftService.getUserDrafts(userId, queryDraftDto);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create or auto-save a new draft work item' })
  @ApiEnvelopeResponse(WorkItemDraftResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Created work item draft',
  })
  async createDraft(
    @CurrentUser('id') userId: string,
    @Body() createDraftDto: CreateDraftDto,
  ) {
    createDraftDto.projectId = normalizeDraftProjectId(
      createDraftDto.projectId,
      userId,
    );
    return this.draftService.createDraft(createDraftDto, userId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a specific draft by ID' })
  @ApiParam({ name: 'id', description: 'Draft UUID' })
  @ApiEnvelopeResponse(WorkItemDraftResponseDto, {
    description: 'Work item draft details',
  })
  async getDraft(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.draftService.getDraft(id, userId);
  }

  @Put(':id')
  @ApiOperation({
    summary: 'Update draft content (Auto-save debounce endpoint)',
  })
  @ApiParam({ name: 'id', description: 'Draft UUID' })
  @ApiEnvelopeResponse(WorkItemDraftResponseDto, {
    description: 'Updated work item draft',
  })
  async updateDraft(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body() updateDraftDto: UpdateDraftDto,
  ) {
    if (updateDraftDto.projectId !== undefined) {
      updateDraftDto.projectId = normalizeDraftProjectId(
        updateDraftDto.projectId,
        userId,
      );
    }
    return this.draftService.updateDraft(id, updateDraftDto, userId);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Publish draft into an active work item (assign FLUX identifier and delete draft)',
  })
  @ApiParam({ name: 'id', description: 'Draft UUID' })
  @ApiEnvelopeResponse(WorkItemWrapperResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Published work item',
  })
  async publishDraft(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body() publishDraftDto: PublishDraftDto,
  ) {
    publishDraftDto.projectId = normalizeDraftProjectId(
      publishDraftDto.projectId,
      userId,
    );
    return this.draftService.publishDraft(id, publishDraftDto, userId);
  }

  @Post(':id/duplicate')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Duplicate a draft work item (Make a copy)' })
  @ApiParam({ name: 'id', description: 'Draft UUID' })
  @ApiEnvelopeResponse(WorkItemDraftResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Duplicated work item draft',
  })
  async duplicateDraft(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.draftService.duplicateDraft(id, userId);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Discard / delete a draft work item' })
  @ApiParam({ name: 'id', description: 'Draft UUID' })
  @ApiEnvelopeResponse(DeleteDraftResponseDto, {
    description: 'Deleted draft confirmation',
  })
  async deleteDraft(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.draftService.deleteDraft(id, userId);
  }
}
