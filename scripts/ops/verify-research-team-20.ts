import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const projectId =
  process.env.RESEARCH_TEAM_PROJECT_ID ||
  process.argv
    .find((arg) => arg.startsWith('--project='))
    ?.slice('--project='.length);
if (!projectId)
  throw new Error(
    'Usage: pnpm run ops:verify-research-team-20 -- --project=<id>',
  );
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');

const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function main(): Promise<void> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: { members: true, space: true },
  });
  if (!project || !project.space)
    throw new Error(`Project fixture not found: ${projectId}`);

  const [
    workItems,
    milestones,
    pages,
    libraryItems,
    experiments,
    runs,
    personalSpaces,
  ] = await Promise.all([
    prisma.workItem.count({ where: { spaceId: projectId } }),
    prisma.projectMilestone.count({ where: { spaceId: projectId } }),
    prisma.page.count({ where: { spaceId: projectId } }),
    prisma.libraryItem.count({ where: { spaceId: projectId } }),
    prisma.experiment.count({ where: { spaceId: projectId } }),
    prisma.experimentRun.count({ where: { spaceId: projectId } }),
    prisma.space.count({
      where: {
        ownerUserId: { in: project.members.map((member) => member.userId) },
      },
    }),
  ]);

  const roles = project.members.reduce<Record<string, number>>(
    (acc, member) => {
      acc[member.role] = (acc[member.role] ?? 0) + 1;
      return acc;
    },
    {},
  );
  const expected = { owner: 1, coordinator: 2, contributor: 12, reviewer: 5 };
  const checks = {
    memberCount: project.members.length === 20,
    roles: JSON.stringify(roles) === JSON.stringify(expected),
    projectSpace:
      project.space.type === 'project' && project.space.projectId === projectId,
    personalSpaces: personalSpaces === 20,
    workItems: workItems === 40,
    milestones: milestones === 4,
    pages: pages === 12,
    libraryItems: libraryItems === 20,
    experiments: experiments === 8,
    experimentRuns: runs === 8,
  };

  const failed = Object.entries(checks)
    .filter(([, passed]) => !passed)
    .map(([name]) => name);
  console.log(
    JSON.stringify(
      {
        projectId,
        roles,
        counts: {
          members: project.members.length,
          personalSpaces,
          workItems,
          milestones,
          pages,
          libraryItems,
          experiments,
          experimentRuns: runs,
        },
        checks,
      },
      null,
      2,
    ),
  );
  if (failed.length > 0)
    throw new Error(`Dataset verification failed: ${failed.join(', ')}`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
