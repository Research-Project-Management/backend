/**
 * modules/pages/export-import/repositories/page-provisioning.repository.ts
 * Repository encapsulating Prisma `space` and `page` aggregate provisioning and
 * post-hydration root metadata finalization.
 */

import { Injectable, Optional } from '@nestjs/common';
import { PrismaService, isUuid } from '@/core';

@Injectable()
export class PageProvisioningRepository {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  public canProvisionPages(): boolean {
    return Boolean(this.prisma?.page);
  }

  public resolveCanonicalSpaceId(
    projectId: string,
    userId?: string | null,
  ): string {
    return (!projectId || projectId.trim().toLowerCase() === 'personal') &&
      userId &&
      isUuid(userId)
      ? userId
      : projectId;
  }

  public async provisionNewPageAggregate(params: {
    spaceId: string;
    pageId: string;
    title: string;
    userId?: string | null;
  }): Promise<void> {
    if (!this.prisma) return;
    const { spaceId, pageId, title, userId } = params;

    const isPersonalSpace =
      isUuid(spaceId) &&
      Boolean(userId && spaceId.toLowerCase() === userId.toLowerCase());

    if (isPersonalSpace && this.prisma.space?.upsert && userId) {
      await Promise.resolve(
        this.prisma.space.upsert({
          where: { id: spaceId },
          create: {
            id: spaceId,
            type: 'personal',
            ownerUserId: userId,
          },
          update: {},
        }),
      );
    } else if (
      !userId &&
      isUuid(spaceId) &&
      this.prisma.space?.findUnique &&
      this.prisma.space?.upsert &&
      this.prisma.user?.findUnique
    ) {
      const existingSpace = await Promise.resolve(
        this.prisma.space.findUnique({
          where: { id: spaceId },
          select: { id: true },
        }),
      );
      if (!existingSpace) {
        const ownerUser = await Promise.resolve(
          this.prisma.user.findUnique({
            where: { id: spaceId },
            select: { id: true },
          }),
        );
        if (ownerUser?.id) {
          await Promise.resolve(
            this.prisma.space.upsert({
              where: { id: spaceId },
              create: {
                id: spaceId,
                type: 'personal',
                ownerUserId: ownerUser.id,
              },
              update: {},
            }),
          );
        }
      }
    }

    const pageData = {
      id: pageId,
      spaceId,
      rootDocId: null,
      title: title.slice(0, 500),
      status: 'draft' as const,
      compiler: 'pdflatex',
      texlive: '2025',
      spellLang: 'en_US',
      createdById: userId && isUuid(userId) ? userId : null,
    };

    if (this.prisma.page?.create) {
      await Promise.resolve(
        this.prisma.page.create({
          data: pageData,
        }),
      );
    } else if (this.prisma.page?.upsert) {
      await Promise.resolve(
        this.prisma.page.upsert({
          where: { id: pageId },
          create: pageData,
          update: { title: pageData.title },
        }),
      );
    }
  }

  /**
   * Removes a page aggregate created by an import saga.
   *
   * The page relations use database-level cascades, so deleting the aggregate
   * root is the only safe database operation here. Keeping this operation in
   * the provisioning repository also makes the compensation seam explicit and
   * testable without exposing Prisma to the hydrator.
   */
  public async rollbackNewPageAggregate(pageId: string): Promise<void> {
    if (!this.prisma?.page?.delete) return;

    if (this.prisma.$transaction) {
      await this.prisma.$transaction(async (tx) => {
        await tx.page.delete({ where: { id: pageId } });
      });
      return;
    }

    await Promise.resolve(this.prisma.page.delete({ where: { id: pageId } }));
  }

  public async finalizePageAggregateMetadata(params: {
    spaceId: string;
    pageId?: string;
    isNewPage: boolean;
    rootDocId: string | null;
    extractedTitle: string | null;
    defaultTitle?: string;
  }): Promise<string> {
    const { spaceId, pageId, isNewPage, rootDocId, extractedTitle } = params;
    const cleanDefault = params.defaultTitle?.trim() || undefined;

    if (!pageId || !this.prisma?.page) {
      return extractedTitle || cleanDefault || 'Untitled';
    }

    if (isNewPage) {
      const finalTitle = (extractedTitle || cleanDefault || 'Untitled').slice(
        0,
        500,
      );
      const updateData: { rootDocId?: string; title: string } = {
        title: finalTitle,
      };
      if (rootDocId && isUuid(rootDocId)) {
        updateData.rootDocId = rootDocId;
      }
      if (this.prisma.page.update) {
        await Promise.resolve(
          this.prisma.page.update({
            where: { id: pageId },
            data: updateData,
          }),
        );
      } else if (this.prisma.page.updateMany) {
        await Promise.resolve(
          this.prisma.page.updateMany({
            where: { id: pageId, spaceId },
            data: updateData,
          }),
        );
      }
      return finalTitle;
    }

    let existingTitle: string | undefined;
    if (this.prisma.page.findUnique) {
      const existingPage = await Promise.resolve(
        this.prisma.page.findUnique({
          where: { id: pageId },
          select: { title: true },
        }),
      );
      existingTitle = existingPage?.title?.trim() || undefined;
    }

    if (rootDocId && isUuid(rootDocId) && this.prisma.page.updateMany) {
      await Promise.resolve(
        this.prisma.page.updateMany({
          where: { id: pageId, spaceId, deletedAt: null },
          data: { rootDocId },
        }),
      );
    }

    return existingTitle || extractedTitle || cleanDefault || 'Untitled';
  }
}
