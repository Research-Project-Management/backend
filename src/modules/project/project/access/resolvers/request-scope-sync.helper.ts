import { ForbiddenException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { PrismaService } from '@/core';

export const PERSONAL_ALIASES = new Set([
  '',
  'me',
  'user',
  'personal',
  'global',
  'default',
]);

const INVALID_CONTEXT_LITERALS = new Set(['undefined', 'null']);

export interface MutableResolverRequest {
  url?: string;
  raw?: { url?: string };
  user?: { sub?: string; id?: string };
  headers?: Record<string, unknown>;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  resolvedSpaceId?: string;
  spaceId?: string;
  isPersonalSpace?: boolean;
  resolvedProjectId?: string;
  resolvedPageId?: string;
}

export function isUserPersonalSpaceId(
  currentUserId: string | undefined,
  candidateId?: string,
): boolean {
  if (!candidateId || !currentUserId) return false;
  return candidateId.toLowerCase() === currentUserId.toLowerCase();
}

export async function resolveSingleContextHint(
  prisma: PrismaService,
  currentUserId: string | undefined,
  raw: unknown,
): Promise<{
  provided: boolean;
  isPersonal: boolean;
  spaceId?: string;
}> {
  if (raw === undefined || raw === null) {
    return { provided: false, isPersonal: false };
  }
  if (typeof raw !== 'string') {
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PROJECT_CONTEXT_MISMATCH',
      message: 'Invalid project context format',
    });
  }
  const trimmed = raw.trim();
  const normalized = trimmed.toLowerCase();
  if (INVALID_CONTEXT_LITERALS.has(normalized)) {
    throw new ForbiddenException({
      statusCode: 403,
      code: 'ACCESS_DENIED',
      message: 'Invalid or unknown project identifier',
    });
  }
  if (PERSONAL_ALIASES.has(normalized)) {
    return {
      provided: true,
      isPersonal: true,
      spaceId: currentUserId,
    };
  }
  if (isUUID(trimmed)) {
    if (isUserPersonalSpaceId(currentUserId, trimmed)) {
      return {
        provided: true,
        isPersonal: true,
        spaceId: currentUserId,
      };
    }
    return { provided: true, isPersonal: false, spaceId: trimmed };
  }
  const project = await prisma.project?.findFirst?.({
    where: {
      identifier: { equals: trimmed, mode: 'insensitive' },
      deletedAt: null,
      ...(currentUserId
        ? {
            OR: [
              { createdById: currentUserId },
              { members: { some: { userId: currentUserId } } },
            ],
          }
        : {}),
    },
    select: { id: true },
  });
  if (project?.id) {
    return { provided: true, isPersonal: false, spaceId: project.id };
  }
  throw new ForbiddenException({
    statusCode: 403,
    code: 'ACCESS_DENIED',
    message: 'Invalid or unknown project identifier',
  });
}

export function synchronizeRequestScope(
  request: MutableResolverRequest,
  options: {
    currentUserId?: string;
    authoritativePageId?: string;
    pageId?: string | false;
    finalSpaceId: string | null;
    isPersonal: boolean;
  },
): void {
  const {
    currentUserId,
    authoritativePageId,
    pageId,
    finalSpaceId,
    isPersonal,
  } = options;

  if (finalSpaceId) {
    request.resolvedSpaceId = finalSpaceId;
    request.spaceId = finalSpaceId;
    request.isPersonalSpace = isPersonal;
    request.resolvedProjectId = finalSpaceId;
    if (authoritativePageId) {
      request.resolvedPageId = authoritativePageId;
    } else if (pageId && isUUID(pageId)) {
      request.resolvedPageId = pageId;
    }
    if (
      request.query &&
      typeof request.query === 'object' &&
      ('projectId' in request.query || 'spaceId' in request.query)
    ) {
      if ('projectId' in request.query) request.query.projectId = finalSpaceId;
      if ('spaceId' in request.query) request.query.spaceId = finalSpaceId;
    }
    if (
      request.body &&
      typeof request.body === 'object' &&
      ('projectId' in request.body ||
        'spaceId' in request.body ||
        'project_id' in request.body)
    ) {
      if ('projectId' in request.body) request.body.projectId = finalSpaceId;
      if ('spaceId' in request.body) request.body.spaceId = finalSpaceId;
      if ('project_id' in request.body) request.body.project_id = finalSpaceId;
    }
    if (
      request.params &&
      typeof request.params === 'object' &&
      ('projectId' in request.params || 'spaceId' in request.params)
    ) {
      if ('projectId' in request.params)
        request.params.projectId = finalSpaceId;
      if ('spaceId' in request.params) request.params.spaceId = finalSpaceId;
    }
    return;
  }

  if (currentUserId) {
    request.resolvedSpaceId = currentUserId;
    request.spaceId = currentUserId;
    request.isPersonalSpace = true;
  }
  delete request.resolvedProjectId;
  delete request.resolvedPageId;
  if (request.params && 'projectId' in request.params) {
    delete request.params.projectId;
  }
  if (request.params && 'spaceId' in request.params) {
    delete request.params.spaceId;
  }
  if (request.query && 'projectId' in request.query) {
    delete request.query.projectId;
  }
  if (request.query && 'spaceId' in request.query) {
    delete request.query.spaceId;
  }
  if (request.body && typeof request.body === 'object') {
    if ('projectId' in request.body) delete request.body.projectId;
    if ('spaceId' in request.body) delete request.body.spaceId;
    if ('project_id' in request.body) delete request.body.project_id;
  }
}

export function applyPersonalPagesRequestParams(
  request: MutableResolverRequest,
  currentUserId: string,
): void {
  if (request.params && typeof request.params === 'object') {
    if ('projectId' in request.params) request.params.projectId = currentUserId;
    if ('spaceId' in request.params) request.params.spaceId = currentUserId;
  }
  if (request.query && typeof request.query === 'object') {
    if ('projectId' in request.query) request.query.projectId = currentUserId;
    if ('spaceId' in request.query) request.query.spaceId = currentUserId;
  }
  if (request.body && typeof request.body === 'object') {
    if ('projectId' in request.body) request.body.projectId = currentUserId;
    if ('spaceId' in request.body) request.body.spaceId = currentUserId;
  }
}
