import { PrismaService, isUuid } from '@/core';

export async function findUserFavoriteProjectIds(
  prisma: PrismaService,
  userId: string,
): Promise<Set<string>> {
  if (!isUuid(userId) || !prisma.projectFavorite?.findMany) return new Set();
  const rows = await prisma.projectFavorite.findMany({
    where: { userId },
    select: { projectId: true },
  });
  return new Set(rows.map((row) => row.projectId));
}

export async function isProjectFavoritedByUser(
  prisma: PrismaService,
  projectId: string,
  userId: string,
): Promise<boolean> {
  if (
    !isUuid(projectId) ||
    !isUuid(userId) ||
    !prisma.projectFavorite?.findUnique
  ) {
    return false;
  }
  const row = await prisma.projectFavorite.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { projectId: true },
  });
  return Boolean(row);
}

export async function toggleProjectFavorite(
  prisma: PrismaService,
  projectId: string,
  userId: string,
  desiredState?: boolean,
): Promise<boolean> {
  const existing = await prisma.projectFavorite.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { projectId: true },
  });
  const nextState = desiredState !== undefined ? desiredState : !existing;
  if (nextState && !existing) {
    await prisma.projectFavorite.create({ data: { projectId, userId } });
  } else if (!nextState && existing) {
    await prisma.projectFavorite.delete({
      where: { projectId_userId: { projectId, userId } },
    });
  }
  return nextState;
}

export async function findAssignedProjectLabels(
  prisma: PrismaService,
  projectId: string,
) {
  if (!isUuid(projectId) || !prisma.projectLabel?.findMany) return [];
  const rows = await prisma.projectLabel.findMany({
    where: { projectId },
    include: { label: true },
    orderBy: { assignedAt: 'asc' },
  });
  return rows.map((row) => row.label);
}

export async function syncAssignedProjectLabels(
  prisma: PrismaService,
  projectId: string,
  userId: string,
  labelIds: string[],
) {
  const validIds = Array.from(new Set(labelIds.filter((id) => isUuid(id))));
  const allowedLabels = validIds.length
    ? await prisma.spaceLabel.findMany({
        where: { id: { in: validIds }, spaceId: { in: [userId, projectId] } },
        select: { id: true },
      })
    : [];
  const verifiedIds = allowedLabels.map((label) => label.id);

  await prisma.$transaction(async (tx) => {
    await tx.projectLabel.deleteMany({ where: { projectId } });
    if (verifiedIds.length) {
      await tx.projectLabel.createMany({
        data: verifiedIds.map((labelId) => ({ projectId, labelId })),
        skipDuplicates: true,
      });
    }
  });
  return findAssignedProjectLabels(prisma, projectId);
}

export async function removeAssignedProjectLabel(
  prisma: PrismaService,
  projectId: string,
  labelId: string,
) {
  if (isUuid(projectId) && isUuid(labelId)) {
    await prisma.projectLabel.deleteMany({ where: { projectId, labelId } });
  }
  return findAssignedProjectLabels(prisma, projectId);
}
