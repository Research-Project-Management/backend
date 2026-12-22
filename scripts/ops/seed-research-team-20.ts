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
  'coordinator',
  'coordinator',
  ...Array<Role>(8).fill('contributor'),
  ...Array<Role>(5).fill('reviewer'),
  ...Array<Role>(4).fill('contributor'),
];

async function main(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const projectIdentifier = `RST${tag.toUpperCase()}`.slice(0, 20);
  const users = [] as Array<{ id: string; email: string; role: Role }>;

  for (let index = 0; index < rolePlan.length; index += 1) {
    const role = rolePlan[index];
    const user = await prisma.user.create({
      data: {
        email: `research-team-${tag}-${String(index + 1).padStart(2, '0')}@flux.local`,
        status: 'active',
      },
      select: { id: true, email: true },
    });
    users.push({ id: user.id, email: user.email, role });
    await prisma.space.create({
      data: { id: user.id, type: 'personal', ownerUserId: user.id },
    });
  }

  const owner = users[0];
  const projectSpace = await prisma.project.create({
    data: {
      id: projectId,
      name: `Research Team 20 — ${tag}`,
      identifier: projectIdentifier,
      description:
        'Multi-user release healthcheck dataset for a research project lifecycle.',
      institution: 'Flux Research Lab',
      createdById: owner.id,
      leadUserId: owner.id,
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
  const states = [] as Array<{ id: string; name: string }>;
  for (let index = 0; index < stateNames.length; index += 1) {
    const [name, group] = stateNames[index];
    const state = await prisma.workItemState.create({
      data: {
        spaceId: projectId,
        name,
        group,
        sequence: index,
        isDefault: index === 0,
        color: ['#94a3b8', '#2563eb', '#f59e0b', '#16a34a'][index],
      },
      select: { id: true, name: true },
    });
    states.push(state);
  }

  const milestones = [] as Array<{ id: string; name: string }>;
  for (const [index, name] of [
    'Proposal',
    'Implementation',
    'Experiments',
    'Publication',
  ].entries()) {
    const milestone = await prisma.projectMilestone.create({
      data: {
        spaceId: projectId,
        name,
        sequence: index,
        createdById: owner.id,
      },
      select: { id: true, name: true },
    });
    milestones.push(milestone);
  }

  for (let index = 0; index < 40; index += 1) {
    const creator = users[index % users.length];
    const assignee = users[(index + 1) % users.length];
    await prisma.workItem.create({
      data: {
        spaceId: projectId,
        stateId: states[index % states.length].id,
        milestoneId: milestones[index % milestones.length].id,
        title: `Research task ${String(index + 1).padStart(2, '0')}`,
        content: `Dataset task ${index + 1} for concurrent project collaboration.`,
        identifier: `${projectIdentifier}-${index + 1}`,
        sequenceNumber: index + 1,
        createdById: creator.id,
        assigneeId: assignee.id,
        priority: index % 7 === 0 ? 'high' : 'medium',
        completed: index % 4 === 3,
      },
    });
  }

  for (let index = 0; index < 12; index += 1) {
    await prisma.page.create({
      data: {
        spaceId: projectId,
        title:
          ['Proposal', 'Related Work', 'Methodology', 'Experiment Results'][
            index % 4
          ] + ` ${index + 1}`,
        description: 'Collaborative research writing fixture.',
        createdById: users[index % users.length].id,
      },
    });
  }

  for (let index = 0; index < 20; index += 1) {
    await prisma.libraryItem.create({
      data: {
        spaceId: projectId,
        title: `Research Reference ${index + 1}`,
        itemType: index % 3 === 0 ? 'conferencePaper' : 'journalArticle',
        year: 2020 + (index % 6),
        citationKey: `research_team_${tag}_${index + 1}`,
        createdById: users[index % users.length].id,
        metadata: { dataset: 'research-team-20', tag },
      },
    });
  }

  for (let index = 0; index < 8; index += 1) {
    const experiment = await prisma.experiment.create({
      data: {
        spaceId: projectId,
        code: `EXP${String(index + 1).padStart(3, '0')}`,
        name: `Collaborative experiment ${index + 1}`,
        domain: 'ai-ml',
        hypothesis:
          'The team workflow preserves reproducibility under concurrent collaboration.',
        createdById: users[index % users.length].id,
      },
    });
    await prisma.experimentRun.create({
      data: {
        spaceId: projectId,
        experimentId: experiment.id,
        name: `Run ${index + 1}`,
        status: index % 3 === 0 ? 'completed' : 'running',
        createdById: users[(index + 2) % users.length].id,
        summaryMetrics: { accuracy: 0.8 + index / 100 },
        hyperparameters: { seed: 42 + index, batchSize: 16 },
      },
    });
  }

  const counts = await Promise.all([
    prisma.projectMember.count({ where: { projectId } }),
    prisma.workItem.count({ where: { spaceId: projectId } }),
    prisma.page.count({ where: { spaceId: projectId } }),
    prisma.libraryItem.count({ where: { spaceId: projectId } }),
    prisma.experiment.count({ where: { spaceId: projectId } }),
    prisma.experimentRun.count({ where: { spaceId: projectId } }),
  ]);

  console.log(
    JSON.stringify(
      {
        dataset: 'research-team-20',
        tag,
        projectId,
        projectIdentifier,
        users: users.map(({ id, email, role }) => ({ id, email, role })),
        counts: {
          members: counts[0],
          workItems: counts[1],
          pages: counts[2],
          libraryItems: counts[3],
          experiments: counts[4],
          experimentRuns: counts[5],
        },
      },
      null,
      2,
    ),
  );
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
