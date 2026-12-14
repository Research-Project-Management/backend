import { isUUID } from 'class-validator';
import type { PrismaService } from '@/core';
import type { MutableResolverRequest } from './request-scope-sync.helper';
import {
  pickFirstString,
  resolveLibraryResourceSpaces,
} from './resource-space-library.helper';

export async function resolveReferencedResourceSpaces(
  prisma: PrismaService,
  request: MutableResolverRequest,
  currentUserId: string | undefined,
): Promise<{
  resolvedResourceSpaces: Map<string, string>;
  authoritativePageId: string | undefined;
  pageId: string | undefined;
  isLibraryContext: boolean;
}> {
  const resolvedResourceSpaces = new Map<string, string>();
  let authoritativePageId: string | undefined;

  const pageId = pickFirstString(
    request.params?.pageId,
    request.params?.docId,
    request.params?.rootPageId,
    request.body?.pageId,
    request.body?.page_id,
    request.body?.docId,
    request.body?.doc_id,
    request.query?.pageId,
    request.query?.page_id,
  );

  if (pageId && isUUID(pageId)) {
    const doc = await prisma.pageDoc.findUnique({
      where: { id: pageId },
      select: { id: true, spaceId: true },
    });
    if (doc?.spaceId) {
      resolvedResourceSpaces.set(`doc:${pageId}`, doc.spaceId);
      authoritativePageId = doc.id;
    } else {
      const page = await prisma.page?.findUnique?.({
        where: { id: pageId },
        select: { id: true, spaceId: true },
      });
      if (page?.spaceId) {
        resolvedResourceSpaces.set(`page:${pageId}`, page.spaceId);
        authoritativePageId = page.id;
      } else {
        const node = await prisma.pageNode.findUnique({
          where: { id: pageId },
          select: { id: true, spaceId: true, docId: true },
        });
        if (node?.spaceId) {
          resolvedResourceSpaces.set(`node:${pageId}`, node.spaceId);
          authoritativePageId = node.docId || node.id;
        } else {
          const file = await prisma.pageFile?.findUnique?.({
            where: { id: pageId },
            select: { id: true, spaceId: true },
          });
          if (file?.spaceId) {
            resolvedResourceSpaces.set(`file:${pageId}`, file.spaceId);
            authoritativePageId = file.id;
          } else if (
            currentUserId &&
            pageId.toLowerCase() === currentUserId.toLowerCase()
          ) {
            resolvedResourceSpaces.set(`space:${pageId}`, currentUserId);
          } else {
            const project = await prisma.project.findUnique({
              where: { id: pageId },
              select: { id: true },
            });
            if (project?.id) {
              resolvedResourceSpaces.set(`project:${pageId}`, project.id);
            }
          }
        }
      }
    }
  }

  const candidateBodyDocId = pickFirstString(
    request.body?.docId,
    request.body?.doc_id,
  );
  const bodyDocId =
    candidateBodyDocId && candidateBodyDocId !== pageId
      ? candidateBodyDocId
      : undefined;
  if (bodyDocId && isUUID(bodyDocId)) {
    const doc = await prisma.pageDoc.findUnique({
      where: { id: bodyDocId },
      select: { spaceId: true },
    });
    if (doc?.spaceId) {
      resolvedResourceSpaces.set(`doc:${bodyDocId}`, doc.spaceId);
    } else {
      const node = await prisma.pageNode.findUnique({
        where: { id: bodyDocId },
        select: { spaceId: true },
      });
      if (node?.spaceId) {
        resolvedResourceSpaces.set(`node:${bodyDocId}`, node.spaceId);
      }
    }
  }

  const nodeId = pickFirstString(request.params?.nodeId, request.body?.nodeId);
  if (nodeId && isUUID(nodeId)) {
    const node = await prisma.pageNode.findUnique({
      where: { id: nodeId },
      select: { spaceId: true },
    });
    if (node?.spaceId)
      resolvedResourceSpaces.set(`node:${nodeId}`, node.spaceId);
  }

  const fileId = pickFirstString(request.params?.fileId, request.body?.fileId);
  if (fileId && isUUID(fileId)) {
    const file = await prisma.pageFile.findUnique({
      where: { id: fileId },
      select: { spaceId: true },
    });
    if (file?.spaceId)
      resolvedResourceSpaces.set(`file:${fileId}`, file.spaceId);
  }

  const assetId = pickFirstString(request.params?.assetId);
  if (assetId && isUUID(assetId)) {
    const file = await prisma.fileNode.findUnique({
      where: { id: assetId },
      select: { spaceId: true, linkedToId: true },
    });
    if (file?.spaceId) {
      resolvedResourceSpaces.set(`asset:${assetId}`, file.spaceId);
    } else if (file?.linkedToId) {
      resolvedResourceSpaces.set(`asset:${assetId}`, file.linkedToId);
    }
  }

  const commentId = pickFirstString(
    request.params?.commentId,
    request.params?.threadId,
    request.body?.commentId,
    request.body?.threadId,
  );
  if (commentId && isUUID(commentId)) {
    const thread = await prisma.docComment.findUnique({
      where: { id: commentId },
      select: { doc: { select: { spaceId: true } } },
    });
    if (thread?.doc?.spaceId) {
      resolvedResourceSpaces.set(`thread:${commentId}`, thread.doc.spaceId);
    } else {
      const comment = await prisma.workItemComment.findUnique({
        where: { id: commentId },
        select: { workItem: { select: { projectId: true } } },
      });
      if (comment?.workItem?.projectId) {
        resolvedResourceSpaces.set(
          `workItemComment:${commentId}`,
          comment.workItem.projectId,
        );
      }
    }
  }

  const changeId = pickFirstString(
    request.params?.changeId,
    request.params?.suggestionId,
    request.body?.changeId,
    request.body?.suggestionId,
  );
  if (changeId && isUUID(changeId)) {
    const change = await prisma.docChange
      ?.findUnique?.({
        where: { id: changeId },
        select: { docId: true, doc: { select: { spaceId: true } } },
      })
      .catch(() => null);
    if (change?.doc?.spaceId) {
      resolvedResourceSpaces.set(`trackChange:${changeId}`, change.doc.spaceId);
      if (!authoritativePageId && change.docId) {
        authoritativePageId = change.docId;
      }
    }
  }

  const replyId = pickFirstString(
    request.params?.replyId,
    request.body?.replyId,
  );
  if (replyId && isUUID(replyId)) {
    const reply = await prisma.commentReply
      ?.findUnique?.({
        where: { id: replyId },
        select: {
          comment: {
            select: { docId: true, doc: { select: { spaceId: true } } },
          },
        },
      })
      .catch(() => null);
    if (reply?.comment?.doc?.spaceId) {
      resolvedResourceSpaces.set(
        `commentReply:${replyId}`,
        reply.comment.doc.spaceId,
      );
    }
  }

  const versionId = pickFirstString(
    request.params?.versionId,
    request.params?.snapshotId,
    request.body?.versionId,
    request.body?.snapshotId,
  );
  if (versionId && isUUID(versionId)) {
    const snapshot = await prisma.pageSnapshot.findUnique({
      where: { id: versionId },
      select: { spaceId: true },
    });
    if (snapshot?.spaceId) {
      resolvedResourceSpaces.set(`snapshot:${versionId}`, snapshot.spaceId);
    }
  }

  const labelIdParam = pickFirstString(request.params?.labelId);
  const labelUrlLower = String(
    request.url || request.raw?.url || '',
  ).toLowerCase();
  if (labelIdParam && isUUID(labelIdParam) && labelUrlLower.includes('label')) {
    const optionalLabelClient = prisma as PrismaService & {
      pageSnapshotLabel?: {
        findUnique?: (args: {
          where: { id: string };
          select: { spaceId: true; pageId: true };
        }) => Promise<{
          spaceId?: string | null;
          pageId?: string | null;
        } | null>;
      };
      spaceLabel?: {
        findUnique?: (args: {
          where: { id: string };
          select: { spaceId: true };
        }) => Promise<{
          spaceId?: string | null;
        } | null>;
      };
    };
    const labelRow = await optionalLabelClient.pageSnapshotLabel
      ?.findUnique?.({
        where: { id: labelIdParam },
        select: { spaceId: true, pageId: true },
      })
      .catch(() => null);
    if (labelRow?.spaceId) {
      resolvedResourceSpaces.set(
        `snapshotLabel:${labelIdParam}`,
        labelRow.spaceId,
      );
      if (!authoritativePageId && labelRow.pageId) {
        authoritativePageId = labelRow.pageId;
      }
    } else if (!labelUrlLower.includes('/pages')) {
      const spaceLabelRow = await optionalLabelClient.spaceLabel
        ?.findUnique?.({
          where: { id: labelIdParam },
          select: { spaceId: true },
        })
        .catch(() => null);
      if (spaceLabelRow?.spaceId) {
        resolvedResourceSpaces.set(
          `spaceLabel:${labelIdParam}`,
          spaceLabelRow.spaceId,
        );
      }
    }
  }

  const workItemIdsArr = Array.isArray(request.body?.workItemIds)
    ? (request.body.workItemIds as unknown[])
        .filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0,
        )
        .map((v) => v.trim())
    : undefined;
  const idsArr = Array.isArray(request.body?.ids)
    ? (request.body.ids as unknown[])
        .filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0,
        )
        .map((v) => v.trim())
    : undefined;
  const pageIdsArr = Array.isArray(request.body?.pageIds)
    ? (request.body.pageIds as unknown[])
        .filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0,
        )
        .map((v) => v.trim())
    : undefined;

  if (pageIdsArr && pageIdsArr.length > 0) {
    const validPageIds = pageIdsArr.filter((id) => isUUID(id));
    if (validPageIds.length > 0) {
      const docs = await prisma.pageDoc.findMany({
        where: { id: { in: validPageIds } },
        select: { id: true, spaceId: true },
      });
      for (const d of docs) {
        if (d.spaceId) {
          resolvedResourceSpaces.set(`doc:${d.id}`, d.spaceId);
        }
      }
      const docSet = new Set(docs.map((d) => d.id));
      const remaining = validPageIds.filter((id) => !docSet.has(id));
      if (remaining.length > 0) {
        const nodes = await prisma.pageNode.findMany({
          where: { id: { in: remaining } },
          select: { id: true, spaceId: true },
        });
        for (const n of nodes) {
          if (n.spaceId) {
            resolvedResourceSpaces.set(`node:${n.id}`, n.spaceId);
          }
        }
      }
    }
  }

  const bulkWorkItemCandidates = [...(workItemIdsArr ?? []), ...(idsArr ?? [])];
  if (
    bulkWorkItemCandidates.length > 0 &&
    typeof prisma.workItem?.findMany === 'function'
  ) {
    const uuidCandidates = bulkWorkItemCandidates.filter((id) => isUUID(id));
    const identCandidates = bulkWorkItemCandidates.filter((id) => !isUUID(id));
    const bulkWhereClauses: Array<Record<string, unknown>> = [];
    if (uuidCandidates.length > 0) {
      bulkWhereClauses.push({ id: { in: uuidCandidates } });
    }
    if (identCandidates.length > 0) {
      bulkWhereClauses.push({ identifier: { in: identCandidates } });
    }
    if (bulkWhereClauses.length > 0) {
      const matchedItems = await prisma.workItem.findMany({
        where:
          bulkWhereClauses.length === 1
            ? bulkWhereClauses[0]
            : { OR: bulkWhereClauses },
        select: { id: true, projectId: true },
      });
      for (const wi of matchedItems) {
        if (wi.projectId) {
          resolvedResourceSpaces.set(`workItem:${wi.id}`, wi.projectId);
        }
      }
    }
  }

  const workItemId = pickFirstString(
    request.params?.workItemId,
    request.body?.workItemId,
    workItemIdsArr?.[0],
    idsArr?.[0],
  );
  if (workItemId) {
    const where = isUUID(workItemId)
      ? { id: workItemId }
      : { identifier: { equals: workItemId, mode: 'insensitive' as const } };
    const workItem = await prisma.workItem.findFirst({
      where,
      select: { projectId: true },
    });
    if (workItem?.projectId) {
      resolvedResourceSpaces.set(`workItem:${workItemId}`, workItem.projectId);
    }
  }

  const isLibraryContext =
    typeof request.url === 'string' && request.url.includes('/library');
  if (isLibraryContext) {
    await resolveLibraryResourceSpaces(prisma, request, resolvedResourceSpaces);
  }

  return {
    resolvedResourceSpaces,
    authoritativePageId,
    pageId,
    isLibraryContext,
  };
}
