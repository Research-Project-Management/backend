import { Injectable, ForbiddenException, Logger } from '@nestjs/common';
import { PrismaService } from '@/core';
import {
  applyPersonalPagesRequestParams,
  isUserPersonalSpaceId,
  type MutableResolverRequest,
  resolveSingleContextHint,
  synchronizeRequestScope,
} from './request-scope-sync.helper';
import { resolveReferencedResourceSpaces } from './resource-space-lookup.helper';

export interface ResolvedProjectResult {
  projectId: string;
  spaceId: string;
  isPersonalSpace: boolean;
  source: 'resource' | 'param' | 'hint';
}

@Injectable()
export class ProjectResourceResolver {
  private readonly logger = new Logger(ProjectResourceResolver.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Authoritatively derives the Space ID (`spaceId` = `projectId` for project space,
   * or `userId` for personal space) from referenced resources and verifies
   * consistency with any client-supplied hints or path parameters.
   * Fails closed on database exceptions or context mismatches.
   */
  async resolveAuthoritativeProjectId(
    request: MutableResolverRequest,
  ): Promise<ResolvedProjectResult | null> {
    try {
      const currentUserId: string | undefined =
        request.user?.sub || request.user?.id;

      const lookup = await resolveReferencedResourceSpaces(
        this.prisma,
        request,
        currentUserId,
      );
      const { resolvedResourceSpaces, pageId, isLibraryContext } = lookup;
      let { authoritativePageId } = lookup;

      const uniqueResourceSpaceIds = Array.from(
        new Set(
          Array.from(resolvedResourceSpaces.values()).map((id) =>
            id.toLowerCase(),
          ),
        ),
      );

      if (uniqueResourceSpaceIds.length > 1) {
        this.logger.warn(
          `Space context mismatch: resources belong to multiple distinct spaces (${Array.from(
            resolvedResourceSpaces.entries(),
          )
            .map(([k, v]) => `${k}->${v}`)
            .join(', ')})`,
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: 'PROJECT_CONTEXT_MISMATCH',
          message: 'Resource does not belong to the requested project context',
        });
      }

      const authoritativeResourceSpaceId =
        uniqueResourceSpaceIds.length === 1
          ? Array.from(resolvedResourceSpaces.values())[0]
          : undefined;

      const hintSources: Array<[string, unknown]> = [
        ['header:x-space-id', request.headers?.['x-space-id']],
        ['header:x-project-id', request.headers?.['x-project-id']],
        ['query:spaceId', request.query?.spaceId],
        ['query:projectId', request.query?.projectId],
        ['body:spaceId', request.body?.spaceId],
        ['body:projectId', request.body?.projectId],
        ['body:project_id', request.body?.project_id],
      ];

      let hasPersonalClientHint = false;
      const resolvedHints: Array<{
        source: string;
        spaceId: string;
        isPersonal: boolean;
      }> = [];
      for (const [source, rawVal] of hintSources) {
        const res = await resolveSingleContextHint(
          this.prisma,
          currentUserId,
          rawVal,
        );
        if (res.provided && res.isPersonal) {
          hasPersonalClientHint = true;
        } else if (res.provided && res.spaceId && !res.isPersonal) {
          resolvedHints.push({
            source,
            spaceId: res.spaceId,
            isPersonal: false,
          });
        }
      }

      const distinctHintIds = Array.from(
        new Set(resolvedHints.map((h) => h.spaceId.toLowerCase())),
      );
      if (distinctHintIds.length > 1) {
        this.logger.warn(
          `Space context mismatch: client hints disagree (${resolvedHints
            .map((h) => `${h.source}=${h.spaceId}`)
            .join(', ')})`,
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: 'PROJECT_CONTEXT_MISMATCH',
          message:
            'Conflicting project context hints between header, query, and body',
        });
      }

      const normalizedClientHint = resolvedHints[0]?.spaceId;
      const syncScope = (finalSpaceId: string | null, isPersonal: boolean) =>
        synchronizeRequestScope(request, {
          currentUserId,
          authoritativePageId,
          pageId,
          finalSpaceId,
          isPersonal,
        });

      if (
        authoritativeResourceSpaceId &&
        normalizedClientHint &&
        authoritativeResourceSpaceId.toLowerCase() !==
          normalizedClientHint.toLowerCase()
      ) {
        this.logger.warn(
          `Space context mismatch: resource space (${authoritativeResourceSpaceId}) disagrees with client hint (${normalizedClientHint})`,
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: 'PROJECT_CONTEXT_MISMATCH',
          message: 'Resource does not belong to the requested project context',
        });
      }

      const paramRes = await resolveSingleContextHint(
        this.prisma,
        currentUserId,
        request.params?.spaceId ?? request.params?.projectId,
      );
      const normalizedParamSpace =
        paramRes.provided && paramRes.spaceId ? paramRes.spaceId : undefined;

      if (
        authoritativeResourceSpaceId &&
        normalizedParamSpace &&
        authoritativeResourceSpaceId.toLowerCase() !==
          normalizedParamSpace.toLowerCase()
      ) {
        this.logger.warn(
          `Space context mismatch: resource space (${authoritativeResourceSpaceId}) disagrees with path param (${normalizedParamSpace})`,
        );
        throw new ForbiddenException({
          statusCode: 403,
          code: 'PROJECT_CONTEXT_MISMATCH',
          message: 'Resource does not belong to the requested project context',
        });
      }

      if (authoritativeResourceSpaceId) {
        const isPersonal = isUserPersonalSpaceId(
          currentUserId,
          authoritativeResourceSpaceId,
        );
        if (isPersonal && isLibraryContext) {
          syncScope(null, true);
          return null;
        }
        syncScope(authoritativeResourceSpaceId, isPersonal);
        return {
          projectId: authoritativeResourceSpaceId,
          spaceId: authoritativeResourceSpaceId,
          isPersonalSpace: isPersonal,
          source: 'resource',
        };
      }

      if (paramRes.provided && paramRes.isPersonal && currentUserId) {
        const url = request.url || request.raw?.url || '';
        const isPersonalPagesRoute =
          url.includes('/pages') || url.includes('/editor-bootstrap');
        if (isPersonalPagesRoute || url.includes('/labels')) {
          syncScope(currentUserId, true);
          if (isPersonalPagesRoute) {
            applyPersonalPagesRequestParams(request, currentUserId);
          }
          return {
            projectId: currentUserId,
            spaceId: currentUserId,
            isPersonalSpace: true,
            source: 'param',
          };
        }
        if (isLibraryContext) {
          syncScope(null, true);
          return null;
        }
      }

      if (normalizedParamSpace && !paramRes.isPersonal) {
        if (
          normalizedClientHint &&
          normalizedParamSpace.toLowerCase() !==
            normalizedClientHint.toLowerCase()
        ) {
          this.logger.warn(
            `Space context mismatch: path param (${normalizedParamSpace}) disagrees with client hint (${normalizedClientHint})`,
          );
          throw new ForbiddenException({
            statusCode: 403,
            code: 'PROJECT_CONTEXT_MISMATCH',
            message:
              'Resource does not belong to the requested project context',
          });
        }

        const [matchedProject, matchedSpace] = await Promise.all([
          this.prisma.project?.findUnique
            ? Promise.resolve(
                this.prisma.project.findUnique({
                  where: { id: normalizedParamSpace },
                  select: { id: true },
                }),
              ).catch(() => null)
            : Promise.resolve(null),
          this.prisma.space?.findUnique
            ? Promise.resolve(
                this.prisma.space.findUnique({
                  where: { id: normalizedParamSpace },
                  select: { id: true },
                }),
              ).catch(() => null)
            : Promise.resolve(null),
        ]);

        if (!matchedProject && !matchedSpace) {
          const matchedPage = this.prisma.page?.findUnique
            ? await Promise.resolve(
                this.prisma.page.findUnique({
                  where: { id: normalizedParamSpace },
                  select: { id: true, spaceId: true },
                }),
              ).catch(() => null)
            : null;
          if (matchedPage?.spaceId) {
            if (!authoritativePageId) authoritativePageId = matchedPage.id;
            const isPersonal = isUserPersonalSpaceId(
              currentUserId,
              matchedPage.spaceId,
            );
            syncScope(matchedPage.spaceId, isPersonal);
            return {
              projectId: matchedPage.spaceId,
              spaceId: matchedPage.spaceId,
              isPersonalSpace: isPersonal,
              source: 'resource',
            };
          }

          const matchedDoc = this.prisma.pageDoc?.findUnique
            ? await Promise.resolve(
                this.prisma.pageDoc.findUnique({
                  where: { id: normalizedParamSpace },
                  select: { id: true, spaceId: true },
                }),
              ).catch(() => null)
            : null;
          if (matchedDoc?.spaceId) {
            if (!authoritativePageId) authoritativePageId = matchedDoc.id;
            const isPersonal = isUserPersonalSpaceId(
              currentUserId,
              matchedDoc.spaceId,
            );
            syncScope(matchedDoc.spaceId, isPersonal);
            return {
              projectId: matchedDoc.spaceId,
              spaceId: matchedDoc.spaceId,
              isPersonalSpace: isPersonal,
              source: 'resource',
            };
          }
        }

        syncScope(normalizedParamSpace, false);
        return {
          projectId: normalizedParamSpace,
          spaceId: normalizedParamSpace,
          isPersonalSpace: false,
          source: 'param',
        };
      }

      if (normalizedClientHint) {
        syncScope(normalizedClientHint, false);
        return {
          projectId: normalizedClientHint,
          spaceId: normalizedClientHint,
          isPersonalSpace: false,
          source: 'hint',
        };
      }

      if (hasPersonalClientHint && currentUserId) {
        const url = request.url || request.raw?.url || '';
        if (url.includes('/pages') || url.includes('/editor-bootstrap')) {
          syncScope(currentUserId, true);
          return {
            projectId: currentUserId,
            spaceId: currentUserId,
            isPersonalSpace: true,
            source: 'hint',
          };
        }
      }

      syncScope(null, true);
      return null;
    } catch (error) {
      if (error instanceof ForbiddenException) {
        throw error;
      }
      this.logger.error(
        `Project resolution failed unexpectedly: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new ForbiddenException({
        statusCode: 403,
        code: 'ACCESS_DENIED',
        message: 'Access denied',
      });
    }
  }
}
