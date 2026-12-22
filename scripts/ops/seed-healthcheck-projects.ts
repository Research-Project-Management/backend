import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const TEPO_SPACE_ID = 'c3ab53e1-8bda-4e2a-86fc-10ed8c3f77cc';

function requireDatabaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (!value) throw new Error('DATABASE_URL is required');
  return value;
}

const pool = new Pool({ connectionString: requireDatabaseUrl() });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function main(): Promise<void> {
  const owner = await prisma.user.findUnique({
    where: { email: 'ngotanthanh92.26@gmail.com' },
    select: { id: true },
  });
  const reviewer = await prisma.user.findUnique({
    where: { email: 'reviewer@rpm.local' },
    select: { id: true },
  });

  if (!owner || !reviewer) {
    throw new Error(
      'Core healthcheck users are missing; run pnpm run seed first',
    );
  }

  await prisma.project.upsert({
    where: { id: TEPO_SPACE_ID },
    update: {},
    create: {
      id: TEPO_SPACE_ID,
      name: 'Tepo',
      identifier: 'TEPO',
      description: 'Experiment governance and edge-case verification fixture',
      createdById: owner.id,
      leadUserId: owner.id,
    },
  });

  await prisma.space.upsert({
    where: { id: TEPO_SPACE_ID },
    update: { type: 'project', projectId: TEPO_SPACE_ID },
    create: {
      id: TEPO_SPACE_ID,
      type: 'project',
      project: { connect: { id: TEPO_SPACE_ID } },
    },
  });

  await prisma.projectMember.upsert({
    where: { projectId_userId: { projectId: TEPO_SPACE_ID, userId: owner.id } },
    update: { role: 'owner' },
    create: { projectId: TEPO_SPACE_ID, userId: owner.id, role: 'owner' },
  });
  await prisma.projectMember.upsert({
    where: {
      projectId_userId: { projectId: TEPO_SPACE_ID, userId: reviewer.id },
    },
    update: { role: 'reviewer' },
    create: {
      projectId: TEPO_SPACE_ID,
      userId: reviewer.id,
      role: 'reviewer',
    },
  });

  console.log(`✅ Healthcheck project fixture ready: ${TEPO_SPACE_ID}`);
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
