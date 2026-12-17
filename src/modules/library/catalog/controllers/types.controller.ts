import {
  Controller,
  Get,
  Param,
  UseGuards,
  Post,
  Body,
  NotFoundException,
  Header,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiOkResponse,
  ApiResponse,
} from '@nestjs/swagger';
import { BypassEnvelope } from '@/core';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { TypesService } from '@/modules/library/catalog/services/types.service';
import { SchemaValidatorService } from '@/modules/library/catalog/services/schema-validator.service';
import { ValidateItemPayloadDto } from '@/modules/library/catalog/dto/state.dto';
import {
  LibraryItemTypeDefEnvelopeDto,
  LibrarySchemaSnapshotEnvelopeDto,
  LibraryTypesListEnvelopeDto,
  LibraryValidatePayloadResponseDto,
} from '@/modules/library/catalog/dto/catalog-meta-response.dto';

@ApiTags('Library Item Types & Academic Schema')
@ApiBearerAuth('JWT-auth')
@BypassEnvelope()
@Controller('api/v1/spaces/:spaceId/library/types')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class TypeController {
  constructor(
    private readonly typesService: TypesService,
    private readonly schemaValidator: SchemaValidatorService,
  ) {}

  @Get()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'List all bibliographic item types and mappings' })
  @ApiOkResponse({ type: LibraryTypesListEnvelopeDto })
  @Header(
    'Cache-Control',
    'private, max-age=86400, stale-while-revalidate=604800',
  )
  listAllItemTypes() {
    const snapshot = this.typesService.getSnapshot();
    const itemTypes = this.typesService.getAllItemTypes();
    return {
      success: true,
      schemaVersion: snapshot.version,
      count: itemTypes.length,
      itemTypes,
      data: itemTypes,
      baseFieldMappings: snapshot.baseFieldMappings,
      creatorRoles: snapshot.creatorRoles,
      cslTypeMap: snapshot.cslTypeMap,
      cslFieldMap: snapshot.cslFieldMap,
    };
  }

  @Get('schema')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get full bibliographic schema snapshot' })
  @ApiOkResponse({ type: LibrarySchemaSnapshotEnvelopeDto })
  @Header(
    'Cache-Control',
    'private, max-age=86400, stale-while-revalidate=604800',
  )
  getSchemaSnapshot() {
    const snapshot = this.typesService.getSnapshot();
    return {
      success: true,
      data: snapshot,
    };
  }

  @Get(':itemType')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get single bibliographic item type schema' })
  @ApiOkResponse({ type: LibraryItemTypeDefEnvelopeDto })
  @Header(
    'Cache-Control',
    'private, max-age=86400, stale-while-revalidate=604800',
  )
  getItemTypeDefinition(@Param('itemType') itemType: string) {
    const def = this.typesService.getItemType(itemType);
    if (!def) {
      throw new NotFoundException(
        `Item type '${itemType}' is not a valid academic bibliographic type`,
      );
    }
    return {
      success: true,
      itemType: def,
      data: def,
    };
  }

  @Post('validate')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Validate and sanitize bibliographic item payload' })
  @ApiResponse({
    status: HttpStatus.CREATED,
    type: LibraryValidatePayloadResponseDto,
  })
  validateItemPayload(@Body() body: ValidateItemPayloadDto) {
    const type = body?.itemType || 'journalArticle';
    const data = body?.data || {};
    const validation = this.schemaValidator.validateAndSanitizeItem(type, data);
    return {
      success: validation.valid,
      ...validation,
    };
  }
}
