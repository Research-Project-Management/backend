import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import '@fastify/multipart';
import { ApiEnvelopeResponse } from '@/core';
import {
  CurrentUser,
  JwtAuthGuard,
  VerifiedEmailGuard,
} from '@/modules/identity/auth';
import { normalizeSpaceId } from '../access/domain/scope.mapper';
import { GetKnowledgeBulkDto } from './dto/knowledge.dto';
import {
  KnowledgeDeleteResponseDto,
  KnowledgeDocumentContentResponseDto,
  KnowledgeDocumentResponseDto,
  KnowledgeQuotaSummaryResponseDto,
  KnowledgeUploadResponseDto,
} from './dto/knowledge-response.dto';
import { KnowledgeIngestService } from './services/ingest.service';
import { KnowledgeService } from './services/knowledge.service';

@ApiTags('AI - Knowledge')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/ai/documents')
@UseGuards(JwtAuthGuard)
export class KnowledgeController {
  constructor(
    private readonly knowledgeService: KnowledgeService,
    private readonly ingestService: KnowledgeIngestService,
  ) {}

  @Post('upload')
  @UseGuards(VerifiedEmailGuard)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        spaceId: { type: 'string', description: 'Canonical Space.id' },
        chatId: { type: 'string' },
        title: { type: 'string' },
        tags: { type: 'string' },
        promoteToKb: { type: 'boolean' },
      },
    },
  })
  @ApiEnvelopeResponse(KnowledgeUploadResponseDto, {
    status: HttpStatus.CREATED,
  })
  @ApiOperation({ summary: 'Upload document to AI knowledge vector store' })
  async uploadDocument(
    @CurrentUser('id') userId: string,
    @Req() req: FastifyRequest,
  ) {
    if (!req.isMultipart()) {
      throw new BadRequestException('Content-Type must be multipart/form-data');
    }

    const parts = req.parts();
    let buffer: Buffer | null = null;
    let filename = 'document';
    let mimeType = 'application/octet-stream';
    const fields: Record<string, string> = {};

    for await (const part of parts) {
      if (part.type === 'file') {
        filename = part.filename;
        mimeType = part.mimetype;
        buffer = await part.toBuffer();
      } else {
        fields[part.fieldname] =
          typeof part.value === 'string' || typeof part.value === 'number'
            ? String(part.value)
            : '';
      }
    }

    if (!buffer) {
      throw new BadRequestException('File is required');
    }

    const spaceId = normalizeSpaceId(fields.spaceId);
    const chatId = fields.chatId;
    const promoteToKb = fields.promoteToKb === 'true';

    return this.ingestService.ingestUploadedBuffer(
      userId,
      buffer,
      mimeType,
      filename,
      {
        spaceId,
        chatId: chatId || undefined,
        title: fields.title || undefined,
        tags: fields.tags || undefined,
        promoteToKb,
      },
    );
  }

  @Get('quota')
  @ApiEnvelopeResponse(KnowledgeQuotaSummaryResponseDto)
  @ApiOperation({
    summary: 'Get file storage and Knowledge Base vector quota summary',
  })
  async getQuotaSummary(
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.knowledgeService.getQuotaSummary(userId, spaceId);
  }

  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(KnowledgeDocumentResponseDto, { isArray: true })
  @ApiOperation({ summary: 'Bulk retrieve indexed knowledge documents by IDs' })
  async getDocumentsBulk(
    @CurrentUser('id') userId: string,
    @Body() body: GetKnowledgeBulkDto,
  ) {
    return this.knowledgeService.getDocumentsBulk(
      userId,
      body.ids || [],
      body.spaceId,
    );
  }

  @Get()
  @ApiEnvelopeResponse(KnowledgeDocumentResponseDto, { isArray: true })
  @ApiOperation({ summary: 'List indexed knowledge documents in space' })
  async getDocuments(
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.knowledgeService.getDocuments(userId, spaceId);
  }

  @Get(':docId/content')
  @ApiEnvelopeResponse(KnowledgeDocumentContentResponseDto)
  @ApiOperation({ summary: 'Retrieve knowledge document content/chunks' })
  async getDocument(
    @CurrentUser('id') userId: string,
    @Param('docId') docId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.knowledgeService.getDocumentContent(userId, docId, spaceId);
  }

  @Post(':docId/index')
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(KnowledgeDocumentResponseDto)
  @ApiOperation({
    summary: 'Promote uploaded document into persistent Knowledge Base',
  })
  async promoteDocumentToKb(
    @CurrentUser('id') userId: string,
    @Param('docId') docId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.ingestService.promoteToKnowledgeBase(userId, docId, spaceId);
  }

  @Delete(':docId/index')
  @ApiEnvelopeResponse(KnowledgeDocumentResponseDto)
  @ApiOperation({
    summary:
      'Remove document vectors from Knowledge Base while keeping physical file',
  })
  async removeDocumentFromKb(
    @CurrentUser('id') userId: string,
    @Param('docId') docId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.ingestService.removeFromKnowledgeBase(userId, docId, spaceId);
  }

  @Delete(':docId')
  @ApiEnvelopeResponse(KnowledgeDeleteResponseDto)
  @ApiOperation({
    summary: 'Delete uploaded file from storage and Knowledge Base vectors',
  })
  async deleteDocument(
    @CurrentUser('id') userId: string,
    @Param('docId') docId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.knowledgeService.deleteDocument(userId, docId, spaceId);
  }
}
