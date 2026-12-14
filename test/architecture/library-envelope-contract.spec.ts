import { CallHandler } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { TransformInterceptor } from '@/core/http/interceptors/transform.interceptor';
import { TypeController } from '@/modules/library/catalog/controllers/types.controller';
import { TypesService } from '@/modules/library/catalog/services/types.service';
import { SchemaValidatorService } from '@/modules/library/catalog/services/schema-validator.service';

describe('TypeController + TransformInterceptor wire contract', () => {
  it('returns top-level itemTypes array without double-wrapping inside data.data', async () => {
    const typesService = new TypesService();
    const schemaValidator = new SchemaValidatorService(typesService);
    const controller = new TypeController(typesService, schemaValidator);
    const interceptor = new TransformInterceptor(new Reflector());

    const context: Parameters<TransformInterceptor<unknown>['intercept']>[0] = {
      getHandler: () => TypeController.prototype.listAllItemTypes,
      getClass: () => TypeController,
      switchToHttp: () => ({
        getResponse: () => ({ sent: false, raw: { headersSent: false } }),
      }),
    } as never;

    const next: CallHandler = {
      handle: () => of(controller.listAllItemTypes()),
    };

    const wirePayload = (await lastValueFrom(
      interceptor.intercept(context, next),
    )) as {
      success?: boolean;
      itemTypes?: Array<{ itemType: string; label: string }>;
      data?: Array<{ itemType: string; label: string }>;
      baseFieldMappings?: Record<string, Record<string, string>>;
    };

    expect(wirePayload.success).toBe(true);
    expect(Array.isArray(wirePayload.itemTypes)).toBe(true);
    expect(wirePayload.itemTypes?.length).toBeGreaterThan(20);
    expect(wirePayload.data).toEqual(wirePayload.itemTypes);
    expect(wirePayload.baseFieldMappings).toBeDefined();
  });
});
