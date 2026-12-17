import { applyDecorators, type Type } from '@nestjs/common';
import { ApiExtraModels, ApiResponse, getSchemaPath } from '@nestjs/swagger';
import type {
  ReferenceObject,
  SchemaObject,
} from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';

export interface ApiEnvelopeResponseOptions {
  isArray?: boolean;
  status?: number;
  description?: string;
  nullable?: boolean;
}

export interface ApiPaginatedResponseOptions {
  status?: number;
  description?: string;
}

function buildDataSchema(
  modelRef: string,
  options?: ApiEnvelopeResponseOptions,
): SchemaObject | ReferenceObject {
  if (options?.isArray) {
    return {
      type: 'array',
      items: { $ref: modelRef },
      ...(options.nullable ? { nullable: true } : {}),
    };
  }

  if (options?.nullable) {
    return {
      allOf: [{ $ref: modelRef }],
      nullable: true,
    };
  }

  return { $ref: modelRef };
}

/**
 * Documents endpoints wrapped by `TransformInterceptor` (`ApiResponseEnvelope<T>`).
 */
export function ApiEnvelopeResponse<TModel>(
  model: Type<TModel>,
  options?: ApiEnvelopeResponseOptions,
): MethodDecorator {
  const dataSchema = buildDataSchema(getSchemaPath(model), options);

  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status: options?.status ?? 200,
      description: options?.description,
      schema: {
        type: 'object',
        required: ['success', 'data', 'timestamp'],
        properties: {
          success: { type: 'boolean', enum: [true] },
          data: dataSchema,
          timestamp: { type: 'string', format: 'date-time' },
          requestId: { type: 'string' },
        },
      },
    }),
  );
}

/**
 * Documents paginated endpoints wrapped by `TransformInterceptor` (`PaginatedResult<T>` -> `ApiResponseEnvelope<T[]>`).
 */
export function ApiPaginatedResponse<TModel>(
  model: Type<TModel>,
  options?: ApiPaginatedResponseOptions,
): MethodDecorator {
  return applyDecorators(
    ApiExtraModels(model),
    ApiResponse({
      status: options?.status ?? 200,
      description: options?.description,
      schema: {
        type: 'object',
        required: ['success', 'data', 'pagination', 'timestamp'],
        properties: {
          success: { type: 'boolean', enum: [true] },
          data: {
            type: 'array',
            items: { $ref: getSchemaPath(model) },
          },
          pagination: {
            type: 'object',
            required: [
              'page',
              'pageSize',
              'totalItems',
              'totalPages',
              'hasNextPage',
              'hasPrevPage',
            ],
            properties: {
              page: { type: 'integer', minimum: 1 },
              pageSize: { type: 'integer', minimum: 1 },
              totalItems: { type: 'integer', minimum: 0 },
              totalPages: { type: 'integer', minimum: 0 },
              hasNextPage: { type: 'boolean' },
              hasPrevPage: { type: 'boolean' },
            },
          },
          timestamp: { type: 'string', format: 'date-time' },
          requestId: { type: 'string' },
        },
      },
    }),
  );
}
