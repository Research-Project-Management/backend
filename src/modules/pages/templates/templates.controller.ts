/**
 * templates/templates.controller.ts
 * Canonical REST API for Pages Templates & Gallery:
 * - GET    /api/v1/pages/templates                                         (Template summary list)
 * - GET    /api/v1/pages/templates/:id                                     (Full template detail + files)
 * - POST   /api/v1/pages/templates                                         (Publish Personal or Project template from a Page)
 * - PATCH  /api/v1/pages/templates/:id                                     (Update Space template metadata)
 * - DELETE /api/v1/pages/templates/:id                                     (Delete Space template)
 * - POST   /api/v1/spaces/:spaceId/pages/templates/:templateId/instantiate (Instantiate a new Page from a template)
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { ApiEnvelopeResponse, UserRateLimit, UserRateLimitGuard } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  NoProjectContext,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { resolvePageControllerCoordinates } from '@/modules/pages/core';
import {
  InstantiateTemplateDto,
  PublishTemplateDto,
  QueryTemplatesDto,
  UpdateTemplateDto,
} from './dto/template.dto';
import {
  BrowseTemplatesResponseDto,
  DeleteTemplateResponseDto,
  InstantiateTemplateResponseDto,
  TemplateDetailResponseDto,
} from './dto/templates-response.dto';
import { GalleryService } from './services/gallery.service';
import { InstantiateService } from './services/instantiate.service';
import { PublishService } from './services/publish.service';

@ApiTags('Pages - Templates')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('api/v1')
export class TemplatesController {
  constructor(
    private readonly gallery: GalleryService,
    private readonly publisher: PublishService,
    private readonly instantiator: InstantiateService,
  ) {}

  @Get('pages/templates')
  @NoProjectContext()
  @ApiOperation({ summary: 'Browse and search page template summaries' })
  @ApiEnvelopeResponse(BrowseTemplatesResponseDto)
  public browse(
    @CurrentUser('id') userId: string,
    @Query() query: QueryTemplatesDto,
  ) {
    return this.gallery.browse(userId, query);
  }

  @Get('pages/templates/:id')
  @NoProjectContext()
  @ApiOperation({ summary: 'Retrieve full template manifest and files' })
  @ApiEnvelopeResponse(TemplateDetailResponseDto)
  public getDetail(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') spaceId?: string,
  ) {
    return this.gallery.getDetail(id, userId, spaceId);
  }

  @Post('pages/templates')
  @UseGuards(UserRateLimitGuard)
  @NoProjectContext()
  @UserRateLimit('import')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Publish a page as an immutable template' })
  @ApiEnvelopeResponse(TemplateDetailResponseDto, {
    status: HttpStatus.CREATED,
  })
  public publish(
    @CurrentUser('id') userId: string,
    @Body() dto: PublishTemplateDto,
  ) {
    return this.publisher.publish(userId, dto);
  }

  @Patch('pages/templates/:id')
  @UseGuards(UserRateLimitGuard)
  @NoProjectContext()
  @UserRateLimit('import')
  @ApiOperation({ summary: 'Update custom template catalog metadata' })
  @ApiEnvelopeResponse(TemplateDetailResponseDto)
  public update(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateTemplateDto,
  ) {
    return this.gallery.update(id, userId, dto);
  }

  @Delete('pages/templates/:id')
  @NoProjectContext()
  @ApiOperation({ summary: 'Delete a personal or project template' })
  @ApiEnvelopeResponse(DeleteTemplateResponseDto)
  public async remove(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.gallery.remove(id, userId);
    return { success: true };
  }

  @Post('spaces/:spaceId/pages/templates/:templateId/instantiate')
  @UseGuards(AuthzGuard, UserRateLimitGuard)
  @RequirePermission(Permission.DOCUMENT_CREATE)
  @UserRateLimit('import')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Instantiate a new Page from a template' })
  @ApiEnvelopeResponse(InstantiateTemplateResponseDto, {
    status: HttpStatus.CREATED,
  })
  public instantiate(
    @Param('spaceId') routeSpaceId: string,
    @Param('templateId') templateId: string,
    @CurrentUser('id') userId: string,
    @Body() body?: InstantiateTemplateDto,
    @ResolvedSpace() authorizedSpace?: string | { id?: string },
    @Req() req?: FastifyRequest,
  ) {
    const { spaceId } = resolvePageControllerCoordinates(
      { spaceId: routeSpaceId },
      authorizedSpace,
      undefined,
      req,
    );
    return this.instantiator.instantiate(spaceId, templateId, userId, body);
  }
}
