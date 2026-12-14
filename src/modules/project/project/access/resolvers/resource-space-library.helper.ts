import { isUUID } from 'class-validator';
import type { PrismaService } from '@/core';
import type { MutableResolverRequest } from './request-scope-sync.helper';

export function pickFirstString(...candidates: unknown[]): string | undefined {
  for (const val of candidates) {
    if (typeof val === 'string' && val.length > 0) return val;
  }
  return undefined;
}

type OptionalLibraryDelegates = Partial<
  Record<
    | 'libraryItem'
    | 'attachment'
    | 'libraryCollection'
    | 'annotation'
    | 'libraryNote'
    | 'librarySavedSearch'
    | 'feedSubscription'
    | 'ingestionRun'
    | 'libraryTag',
    { findUnique?: unknown }
  >
>;

export async function resolveLibraryResourceSpaces(
  prisma: PrismaService,
  request: MutableResolverRequest,
  resolvedResourceSpaces: Map<string, string>,
): Promise<void> {
  const urlLower =
    typeof request.url === 'string' ? request.url.toLowerCase() : '';
  const optionalModels: OptionalLibraryDelegates = prisma;

  const itemId =
    pickFirstString(
      request.params?.itemId,
      request.body?.itemId,
      request.body?.primaryItemId,
    ) ||
    (urlLower.includes('/items/')
      ? pickFirstString(request.params?.id)
      : undefined);
  if (
    itemId &&
    isUUID(itemId) &&
    typeof optionalModels.libraryItem?.findUnique === 'function'
  ) {
    const item = await prisma.libraryItem.findUnique({
      where: { id: itemId },
      select: { spaceId: true },
    });
    if (item?.spaceId)
      resolvedResourceSpaces.set(`item:${itemId}`, item.spaceId);
  }

  const attachmentId =
    pickFirstString(request.params?.attachmentId, request.body?.attachmentId) ||
    (urlLower.includes('/attachments/')
      ? pickFirstString(request.params?.id)
      : undefined);
  if (
    attachmentId &&
    isUUID(attachmentId) &&
    typeof optionalModels.attachment?.findUnique === 'function'
  ) {
    const attachment = await prisma.attachment.findUnique({
      where: { id: attachmentId },
      select: { item: { select: { spaceId: true } } },
    });
    if (attachment?.item?.spaceId) {
      resolvedResourceSpaces.set(
        `attachment:${attachmentId}`,
        attachment.item.spaceId,
      );
    }
  }

  const collectionId =
    pickFirstString(request.params?.collectionId, request.body?.collectionId) ||
    (urlLower.includes('/collections/')
      ? pickFirstString(request.params?.id)
      : undefined);
  if (
    collectionId &&
    isUUID(collectionId) &&
    typeof optionalModels.libraryCollection?.findUnique === 'function'
  ) {
    const collection = await prisma.libraryCollection.findUnique({
      where: { id: collectionId },
      select: { spaceId: true },
    });
    if (collection?.spaceId) {
      resolvedResourceSpaces.set(
        `collection:${collectionId}`,
        collection.spaceId,
      );
    }
  }

  const annotationId =
    pickFirstString(request.params?.annotationId) ||
    (urlLower.includes('/annotations/')
      ? pickFirstString(request.params?.id)
      : undefined);
  if (
    annotationId &&
    isUUID(annotationId) &&
    typeof optionalModels.annotation?.findUnique === 'function'
  ) {
    const annotation = await prisma.annotation.findUnique({
      where: { id: annotationId },
      select: {
        attachment: { select: { item: { select: { spaceId: true } } } },
      },
    });
    if (annotation?.attachment?.item?.spaceId) {
      resolvedResourceSpaces.set(
        `annotation:${annotationId}`,
        annotation.attachment.item.spaceId,
      );
    }
  }

  const noteId =
    pickFirstString(request.params?.noteId) ||
    (urlLower.includes('/notes/')
      ? pickFirstString(request.params?.id)
      : undefined);
  if (
    noteId &&
    isUUID(noteId) &&
    typeof optionalModels.libraryNote?.findUnique === 'function'
  ) {
    const note = await prisma.libraryNote.findUnique({
      where: { id: noteId },
      select: { spaceId: true, item: { select: { spaceId: true } } },
    });
    const noteSpaceId = note?.spaceId || note?.item?.spaceId;
    if (noteSpaceId) resolvedResourceSpaces.set(`note:${noteId}`, noteSpaceId);
  }

  const savedSearchId =
    pickFirstString(request.params?.savedSearchId) ||
    (urlLower.includes('/saved-searches/') ||
    urlLower.includes('/saved_searches/')
      ? pickFirstString(request.params?.id)
      : undefined);
  if (
    savedSearchId &&
    isUUID(savedSearchId) &&
    typeof optionalModels.librarySavedSearch?.findUnique === 'function'
  ) {
    const savedSearch = await prisma.librarySavedSearch.findUnique({
      where: { id: savedSearchId },
      select: { spaceId: true },
    });
    if (savedSearch?.spaceId) {
      resolvedResourceSpaces.set(
        `savedSearch:${savedSearchId}`,
        savedSearch.spaceId,
      );
    }
  }

  const subscriptionId =
    pickFirstString(request.params?.subscriptionId) ||
    (urlLower.includes('/feeds/') || urlLower.includes('/subscriptions/')
      ? pickFirstString(request.params?.id)
      : undefined);
  if (
    subscriptionId &&
    isUUID(subscriptionId) &&
    typeof optionalModels.feedSubscription?.findUnique === 'function'
  ) {
    const sub = await prisma.feedSubscription.findUnique({
      where: { id: subscriptionId },
      select: { spaceId: true },
    });
    if (sub?.spaceId) {
      resolvedResourceSpaces.set(
        `feedSubscription:${subscriptionId}`,
        sub.spaceId,
      );
    }
  }

  const runId =
    pickFirstString(request.params?.runId) ||
    (urlLower.includes('/ingestion/')
      ? pickFirstString(request.params?.id)
      : undefined);
  if (
    runId &&
    isUUID(runId) &&
    typeof optionalModels.ingestionRun?.findUnique === 'function'
  ) {
    const run = await prisma.ingestionRun.findUnique({
      where: { id: runId },
      select: { spaceId: true },
    });
    if (run?.spaceId) {
      resolvedResourceSpaces.set(`ingestionRun:${runId}`, run.spaceId);
    }
  }

  const tagId = pickFirstString(request.params?.tagId);
  if (
    tagId &&
    isUUID(tagId) &&
    typeof optionalModels.libraryTag?.findUnique === 'function'
  ) {
    const tag = await prisma.libraryTag.findUnique({
      where: { id: tagId },
      select: { spaceId: true },
    });
    if (tag?.spaceId) resolvedResourceSpaces.set(`tag:${tagId}`, tag.spaceId);
  }
}
