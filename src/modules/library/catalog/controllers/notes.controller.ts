import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  BadRequestException,
  NotFoundException,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiTags,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { NotesService } from '@/modules/library/catalog/services/notes.service';
import {
  CreateNoteDto,
  UpdateNoteDto,
  ExtractNotesFromAnnotationsDto,
} from '@/modules/library/catalog/dto/notes.dto';
import {
  ExtractNotesResponseDto,
  LibraryNoteResponseDto,
} from '@/modules/library/catalog/dto/notes-tags-collections-response.dto';

@ApiTags('Library Notes')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/notes')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class NoteController {
  constructor(private readonly notesService: NotesService) {}

  @Get()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'List library notes for user or project' })
  @ApiEnvelopeResponse(LibraryNoteResponseDto, { isArray: true })
  async listNotes(
    @CurrentUser('id') currentUserId: string,
    @Query('itemId') itemId?: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.notesService.listNotes(
      currentUserId,
      itemId,
      effectiveProjectId,
    );
  }

  @Get(':id')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get a single note by ID' })
  @ApiEnvelopeResponse(LibraryNoteResponseDto)
  async getNote(
    @CurrentUser('id') currentUserId: string,
    @Param('id') id: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!isUUID(id)) {
      throw new BadRequestException(`Invalid note UUID: ${id}`);
    }
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    const note = await this.notesService.getNote(
      currentUserId,
      id,
      effectiveProjectId,
    );
    if (!note) {
      throw new NotFoundException(`Note with ID ${id} not found`);
    }
    return note;
  }

  @Post()
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Create a research literature note' })
  @ApiEnvelopeResponse(LibraryNoteResponseDto, { status: HttpStatus.CREATED })
  async createNote(
    @CurrentUser('id') currentUserId: string,
    @Body() dto: CreateNoteDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || dto.spaceId,
    );
    return this.notesService.createNote(currentUserId, {
      ...(dto.itemId !== undefined ? { itemId: dto.itemId } : {}),
      ...(dto.title !== undefined ? { title: dto.title } : {}),
      ...(dto.contentJson !== undefined
        ? { contentJson: dto.contentJson }
        : {}),
      ...(dto.contentMd !== undefined ? { contentMd: dto.contentMd } : {}),
      ...(dto.tags !== undefined ? { tags: dto.tags } : {}),
      createdById: currentUserId,
      projectId: effectiveProjectId,
    });
  }

  @Patch(':id')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Update a research note' })
  @ApiEnvelopeResponse(LibraryNoteResponseDto)
  async updateNote(
    @CurrentUser('id') currentUserId: string,
    @Param('id') id: string,
    @Body() dto: UpdateNoteDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!isUUID(id)) {
      throw new BadRequestException(`Invalid note UUID: ${id}`);
    }
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.notesService.updateNote(
      currentUserId,
      id,
      dto,
      effectiveProjectId,
    );
  }

  @Delete(':id')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Delete a research note' })
  @ApiResponse({
    status: HttpStatus.OK,
    schema: {
      type: 'object',
      required: ['success', 'data', 'timestamp'],
      properties: {
        success: { type: 'boolean', enum: [true] },
        data: { type: 'boolean' },
        timestamp: { type: 'string', format: 'date-time' },
      },
    },
  })
  async deleteNote(
    @CurrentUser('id') currentUserId: string,
    @Param('id') id: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
    @Query('expectedVersion') rawExpectedVersion?: string | number,
  ) {
    if (!isUUID(id)) {
      throw new BadRequestException(`Invalid note UUID: ${id}`);
    }
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    let expectedVersion: number | undefined;
    if (rawExpectedVersion !== undefined && rawExpectedVersion !== '') {
      const parsedVersion = Number(rawExpectedVersion);
      if (!Number.isInteger(parsedVersion) || parsedVersion < 0) {
        throw new BadRequestException('Invalid expectedVersion');
      }
      expectedVersion = parsedVersion;
    }
    return this.notesService.deleteNote(
      currentUserId,
      id,
      expectedVersion,
      effectiveProjectId,
    );
  }

  @Post('items/:itemId/from-annotations')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({
    summary: 'Extract and compile notes from PDF annotations for an item',
  })
  @ApiEnvelopeResponse(ExtractNotesResponseDto, { status: HttpStatus.CREATED })
  async extractNotes(
    @CurrentUser('id') currentUserId: string,
    @Param('itemId') itemId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
    @Body() body?: ExtractNotesFromAnnotationsDto,
  ) {
    if (!isUUID(itemId)) {
      throw new BadRequestException(`Invalid item UUID: ${itemId}`);
    }
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || body?.spaceId,
    );
    const hasOptions =
      body &&
      (body.noteId !== undefined ||
        body.attachmentId !== undefined ||
        body.annotationIds !== undefined ||
        body.tagColor !== undefined ||
        body.tagColorName !== undefined ||
        body.includeComments !== undefined ||
        body.protocol !== undefined ||
        body.webBaseUrl !== undefined);
    const options = hasOptions
      ? {
          noteId: body.noteId,
          attachmentId: body.attachmentId,
          annotationIds: body.annotationIds,
          tagColor: body.tagColor,
          tagColorName: body.tagColorName,
          includeComments: body.includeComments,
          protocol: body.protocol,
          webBaseUrl: body.webBaseUrl,
          projectId: effectiveProjectId,
        }
      : undefined;

    return this.notesService.extractNotesFromAnnotations(
      currentUserId,
      itemId,
      options,
      effectiveProjectId,
    );
  }
}
