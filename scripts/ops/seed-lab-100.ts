import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { PrismaClient, Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');

const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const rolePlan: Role[] = [
  'owner',
  ...Array<Role>(4).fill('coordinator'),
  ...Array<Role>(15).fill('reviewer'),
  ...Array<Role>(80).fill('contributor'),
];

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

async function main(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectIdentifier = `LAB${tag.toUpperCase()}`.slice(0, 20);
  const users: Array<{ id: string; email: string; role: Role }> = [];

  for (let index = 0; index < rolePlan.length; index += 1) {
    const role = rolePlan[index];
    const user = await prisma.user.create({
      data: {
        email: `lab100-${tag}-${String(index + 1).padStart(3, '0')}@flux.local`,
        status: 'active',
        createdAt: daysAgo(180),
      },
      select: { id: true, email: true },
    });
    users.push({ id: user.id, email: user.email, role });
    await prisma.space.create({
      data: { id: user.id, type: 'personal', ownerUserId: user.id },
    });
  }

  const owner = users[0];
  await prisma.project.create({
    data: {
      id: projectId,
      name: `AI Systems Lab (100 Members · 6M) — ${tag}`,
      identifier: projectIdentifier,
      description:
        '6-month multi-team research lab dataset with 100 contributors, active milestones, work items, drafts, and experiment runs.',
      institution: 'Flux Research Lab',
      createdById: owner.id,
      leadUserId: owner.id,
      createdAt: daysAgo(180),
      modules: [
        'overview',
        'analytics',
        'work-items',
        'milestones',
        'pages',
        'library',
        'experiments',
        'chat',
        'ai',
      ],
      space: { create: { id: projectId, type: 'project' } },
    },
  });

  await prisma.projectMember.createMany({
    data: users.map(({ id, role }) => ({ projectId, userId: id, role })),
  });

  const stateNames = [
    ['Backlog', 'backlog'],
    ['In progress', 'started'],
    ['Review', 'started'],
    ['Completed', 'completed'],
  ] as const;

  const states: Array<{ id: string; name: string; group: string }> = [];
  for (let index = 0; index < stateNames.length; index += 1) {
    const [name, group] = stateNames[index];
    const state = await prisma.workItemState.create({
      data: {
        spaceId: projectId,
        name,
        group,
        color:
          group === 'completed'
            ? '#1A7F37'
            : group === 'started'
              ? '#D97706'
              : '#656D76',
        sequence: index + 1,
      },
      select: { id: true, name: true, group: true },
    });
    states.push(state);
  }

  const workItemRows = Array.from({ length: 120 }, (_, i) => {
    const state =
      i < 75 ? states[3] : i < 95 ? states[1] : i < 105 ? states[2] : states[0];
    const assignee = users[i % users.length];
    const createdDays = Math.max(1, 180 - Math.floor(i * 1.4));
    const isOverdue = state.group !== 'completed' && i % 11 === 0;
    return {
      spaceId: projectId,
      title: `Task #${i + 1}: Evaluate retrieval & ablation baseline`,
      stateId: state.id,
      createdById: owner.id,
      assigneeId: assignee.id,
      dueDate: isOverdue ? daysAgo(5) : daysAgo(-14),
      createdAt: daysAgo(createdDays),
      updatedAt: daysAgo(Math.max(0, createdDays - 2)),
    };
  });

  await prisma.workItem.createMany({ data: workItemRows });

  const milestoneData = [
    { name: 'M1: Literature & Baseline Setup', days: 150, completed: true },
    { name: 'M2: Dataset Curation & Pipeline', days: 120, completed: true },
    { name: 'M3: Core Architecture & Ablations', days: 90, completed: true },
    { name: 'M4: Distributed Scaling Benchmark', days: 60, completed: true },
    { name: 'M5: Camera-Ready Reproducibility', days: -3, completed: false },
    { name: 'M6: Paper Submission & Artifact', days: 14, completed: false },
  ];

  for (const m of milestoneData) {
    await prisma.projectMilestone.create({
      data: {
        spaceId: projectId,
        name: m.name,
        targetDate: m.days < 0 ? daysAgo(Math.abs(m.days)) : daysAgo(-m.days),
        createdById: owner.id,
        createdAt: daysAgo(170),
      },
    });
  }

  for (let i = 0; i < 8; i += 1) {
    await prisma.page.create({
      data: {
        spaceId: projectId,
        title: `Research Note ${i + 1}: System Design & Evaluation`,
        createdById: users[i % users.length].id,
        createdAt: daysAgo(160 - i * 18),
        updatedAt: daysAgo(i * 3),
      },
    });
  }

  console.log(`Seeded 100-user, 6-month lab project:`);
  console.log(`Project ID: ${projectId}`);
  console.log(`URL: /projects/${projectId}/overview`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
