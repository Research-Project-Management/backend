import 'dotenv/config';
import * as crypto from 'node:crypto';
import * as bcrypt from 'bcrypt';
import {
  MilestoneStatus,
  PageNodeType,
  PageStatus,
  PrismaClient,
  ProjectPriority,
  ProjectUpdateStatus,
  Role,
  TagType,
  WorkItemPriority,
  WorkItemRelationType,
} from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is required');
  }
  return url;
}

const pool = new Pool({
  connectionString: requireDatabaseUrl(),
});
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// Deterministic PRNG (Mulberry32)
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = createRng(20260417);

function randInt(min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}

function pickUnique<T>(arr: readonly T[], count: number): T[] {
  const copy = [...arr];
  const out: T[] = [];
  const limit = Math.min(count, copy.length);
  for (let i = 0; i < limit; i++) {
    const idx = Math.floor(rng() * copy.length);
    out.push(copy[idx]);
    copy.splice(idx, 1);
  }
  return out;
}

function deterministicUuid(namespace: string, index: number): string {
  const hash = crypto
    .createHash('sha256')
    .update(`tepo-seed:${namespace}:${index}`)
    .digest('hex');
  // Format as RFC 4122 v4-compatible UUID
  const p1 = hash.slice(0, 8);
  const p2 = hash.slice(8, 12);
  const p3 = `4${hash.slice(13, 16)}`;
  const variantNibble = (parseInt(hash.slice(16, 17), 16) & 0x3) | 0x8;
  const p4 = `${variantNibble.toString(16)}${hash.slice(17, 20)}`;
  const p5 = hash.slice(20, 32);
  return `${p1}-${p2}-${p3}-${p4}-${p5}`;
}

function deterministicUuidV7(namespace: string, index: number): string {
  const hash = crypto
    .createHash('sha256')
    .update(`tepo-seed:${namespace}:${index}`)
    .digest('hex');
  // Format as RFC 9562 v7-compatible UUID (version nibble 7, variant 10xx)
  const p1 = hash.slice(0, 8);
  const p2 = hash.slice(8, 12);
  const p3 = `7${hash.slice(13, 16)}`;
  const variantNibble = (parseInt(hash.slice(16, 17), 16) & 0x3) | 0x8;
  const p4 = `${variantNibble.toString(16)}${hash.slice(17, 20)}`;
  const p5 = hash.slice(20, 32);
  return `${p1}-${p2}-${p3}-${p4}-${p5}`;
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

async function batchInsert<T>(
  items: T[],
  batchSize: number,
  fn: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < items.length; i += batchSize) {
    await fn(items.slice(i, i + batchSize));
  }
}

const FIRST_NAMES = [
  'Aarav',
  'Aiko',
  'Akira',
  'Amara',
  'Ananya',
  'Anders',
  'Aria',
  'Arjun',
  'Astrid',
  'Beatriz',
  'Binh',
  'Camille',
  'Carlos',
  'Chiara',
  'Claire',
  'Daisuke',
  'Daniel',
  'Daria',
  'David',
  'Elena',
  'Elias',
  'Emilia',
  'Ethan',
  'Farah',
  'Felix',
  'Freya',
  'Gabriel',
  'Hana',
  'Hannah',
  'Hassan',
  'Henrik',
  'Hiroshi',
  'Hugo',
  'Ines',
  'Isaac',
  'Isabella',
  'Ivan',
  'Jae',
  'Jasmin',
  'Javier',
  'Ji-Hoon',
  'Jonas',
  'Julia',
  'Kaito',
  'Karim',
  'Katarina',
  'Kenji',
  'Klara',
  'Laila',
  'Lars',
  'Leila',
  'Leo',
  'Liam',
  'Linh',
  'Lucas',
  'Lukas',
  'Maja',
  'Marco',
  'Maria',
  'Mateo',
  'Matteo',
  'Maya',
  'Mei',
  'Mikhail',
  'Min-Jun',
  'Miriam',
  'Nadia',
  'Naomi',
  'Nikhil',
  'Nora',
  'Oliver',
  'Omar',
  'Oskar',
  'Priya',
  'Rafael',
  'Rohan',
  'Rosa',
  'Samira',
  'Samuel',
  'Sana',
  'Santiago',
  'Sara',
  'Sebastian',
  'Selina',
  'Seo-Yeon',
  'Shreya',
  'Sofia',
  'Soren',
  'Tariq',
  'Tessa',
  'Theo',
  'Tomas',
  'Vikram',
  'Wei',
  'Yuki',
  'Zara',
] as const;

const LAST_NAMES = [
  'Alvarez',
  'Andersen',
  'Bauer',
  'Bhatia',
  'Bianchi',
  'Borges',
  'Castillo',
  'Chandra',
  'Chen',
  'Cho',
  'Costa',
  'Das',
  'De Vries',
  'Delgado',
  'Dubois',
  'Eriksson',
  'Ferreira',
  'Fischer',
  'Fujimoto',
  'Garcia',
  'Gomez',
  'Gupta',
  'Haddad',
  'Hansen',
  'Hashimoto',
  'Hernandez',
  'Hoang',
  'Hoffmann',
  'Ibrahim',
  'Ishikawa',
  'Ivanov',
  'Jensen',
  'Johansson',
  'Kaminski',
  'Kapoor',
  'Keller',
  'Khan',
  'Kim',
  'Klein',
  'Kobayashi',
  'Kowalski',
  'Kulkarni',
  'Laurent',
  'Le',
  'Lee',
  'Lefevre',
  'Li',
  'Lindqvist',
  'Lopez',
  'Madsen',
  'Malhotra',
  'Marchetti',
  'Martinez',
  'Mehta',
  'Mendez',
  'Meyer',
  'Moreau',
  'Morita',
  'Mueller',
  'Nair',
  'Nakamura',
  'Nguyen',
  'Nielsen',
  'Novak',
  'Okafor',
  'Oliveira',
  'Ortega',
  'Park',
  'Patel',
  'Pereira',
  'Petrov',
  'Pham',
  'Popov',
  'Rao',
  'Richter',
  'Rivera',
  'Romano',
  'Rossi',
  'Saito',
  'Salazar',
  'Santos',
  'Sato',
  'Schmidt',
  'Schneider',
  'Shah',
  'Sharma',
  'Silva',
  'Singh',
  'Sorensen',
  'Suzuki',
  'Takahashi',
  'Tanaka',
  'Torres',
  'Tran',
  'Vargas',
  'Weber',
] as const;

const INSTITUTIONS = [
  'Tepo Research Institute',
  'Tepo AI Systems Lab',
  'Tepo Distributed Computing Group',
  'Tepo Theory & Optimization Lab',
  'Tepo Applied Sciences Division',
  'ETH Zurich (Visiting)',
  'MIT CSAIL (Collaborator)',
  'Stanford HAI (Collaborator)',
] as const;

const WORK_ITEM_DOMAINS = [
  'Sparse Mixture-of-Experts Routing',
  'Distributed AllReduce Kernel',
  'FP8 Quantized Optimizer State',
  'Long-Context Ring Attention',
  'Synthetic Telemetry Benchmark',
  'Differential Privacy Accounting',
  'Neural Operator PDE Solver',
  'FlashDecoding KV-Cache Compression',
  'Automated Proof Verification',
  'Multi-Node Slurm Scheduler',
  'Speculative Decoding Draft Head',
  'Causal Mechanistic Interpretability',
  'LaTeX Compilation Pipeline',
  'BibTeX Metadata Deduplication',
  'Evaluation Harness Reproducibility',
] as const;

const WORK_ITEM_VERBS = [
  'Design',
  'Implement',
  'Benchmark',
  'Refactor',
  'Profile',
  'Validate',
  'Audit',
  'Document',
  'Optimize',
  'Derive',
  'Integrate',
  'Stabilize',
  'Automate',
  'Reproduce',
  'Ablate',
  'Review',
] as const;

const COMMENT_TEMPLATES = [
  'Verified on 8x H100 node — throughput improved by 14.2% with zero numerical drift.',
  'Cross-checked against the baseline in Section 4; variance stays within 0.003 across 5 seeds.',
  'Blocked briefly by NCCL timeout on rank 3; applying the ring-topology flag resolved it.',
  'Updated the LaTeX table macros and pushed the latest ablation CSV to the shared bucket.',
  'Reviewer feedback suggests tightening the bound in Lemma 2 before camera-ready freeze.',
  'Memory footprint dropped from 62.4 GB to 48.1 GB after enabling activation checkpointing.',
  'Added regression test covering edge-case sequence lengths (32k and 64k tokens).',
  'Confirmed reproducibility with deterministic cuDNN flags and fixed PRNG seed.',
  'Ready for lead sign-off; all CI checks and artifact checksums are green.',
  'Follow-up: let us compare this against the Phase 2 baseline during Friday lab sync.',
] as const;

const PAGE_TOPICS = [
  'Sparse MoE Routing Dynamics at 100B Scale',
  'Sub-Quadratic Attention with Hierarchical Ring Buffers',
  'Decoupled Weight Decay under FP8 Mixed Precision',
  'Convergence Guarantees for Distributed Asynchronous AdamW',
  'Neural Operator Preconditioning for Turbulent Flows',
  'Memory-Optimal Activation Checkpointing for Long Contexts',
  'Speculative Decoding with Tree-Structured Verification',
  'Mechanistic Circuits in Multi-Hop Reasoning Models',
  'Differential Privacy Bounds for Federated Fine-Tuning',
  'Zero-Bubble Pipeline Parallelism on InfiniBand Clusters',
  'Adaptive Gradient Clipping for Heavy-Tailed Noise',
  'Formal Verification of Floating-Point Reduction Trees',
  'Curriculum Scheduling for Multimodal Pretraining',
  'Low-Rank Adaptation of Vision-Language Backbones',
  'Hardware-Aware Kernel Fusion for Rotary Embeddings',
  'Benchmarking Scientific Retrieval-Augmented Generation',
  'Robustness of Post-Training Quantization to Outliers',
  'Energy-Proportional Scheduling in GPU Research Clusters',
  'Structured Pruning with Second-Order Hessian Diagonal',
  'Synthetic Data Scaling Laws under Distribution Shift',
  'Scalable BibTeX Entity Resolution via Contrastive Learning',
  'Reproducibility Audit of Phase 3 Ablation Runs',
  'Tepo Architecture Specification v2.4',
  'Tepo Quarterly Research Roadmap (Q1-Q3)',
  'Cluster Telemetry and Fault-Tolerance Postmortem',
] as const;

const LIBRARY_COLLECTIONS = [
  { name: 'Foundation Models & Scaling', color: '#3B82F6', icon: 'layers' },
  { name: 'Optimization & Theory', color: '#06B6D4', icon: 'sigma' },
  { name: 'Distributed Systems & HPC', color: '#F59E0B', icon: 'cpu' },
  { name: 'Attention & Long Context', color: '#8B5CF6', icon: 'sparkles' },
  { name: 'Quantization & Efficiency', color: '#10B981', icon: 'zap' },
  { name: 'Neural Operators & SciML', color: '#EC4899', icon: 'atom' },
  { name: 'Interpretability & Safety', color: '#EF4444', icon: 'shield' },
  { name: 'Evaluation & Benchmarks', color: '#6366F1', icon: 'bar-chart' },
  { name: 'Privacy & Federated Learning', color: '#14B8A6', icon: 'lock' },
  { name: 'Compiler & Kernel Fusion', color: '#F97316', icon: 'terminal' },
  {
    name: 'Data Curation & Synthetic Data',
    color: '#84CC16',
    icon: 'database',
  },
  { name: 'Tepo Internal Preprints', color: '#0EA5E9', icon: 'book-open' },
] as const;

const VENUES = [
  'NeurIPS',
  'ICML',
  'ICLR',
  'ACL',
  'CVPR',
  'SOSP',
  'OSDI',
  'SC (Supercomputing)',
  'JMLR',
  'Nature Machine Intelligence',
  'arXiv preprint',
] as const;

const STICKY_COLORS = [
  'yellow-1',
  'blue-1',
  'green-1',
  'pink-1',
  'purple-1',
  'orange-1',
] as const;

async function main() {
  const startedAt = Date.now();
  const now = new Date();
  const dayMs = 24 * 60 * 60 * 1000;
  const nineMonthsDays = 270;
  const projectStart = new Date(now.getTime() - nineMonthsDays * dayMs);

  console.log(
    '🚀 Seeding large-scale 9-month organization project "Tepo" (TEPO)...',
  );

  // 1. Verify owner account exists (DO NOT modify or delete it)
  const owner = await prisma.user.findUnique({
    where: { email: 'ngotanthanh92.26@gmail.com' },
  });
  if (!owner) {
    throw new Error(
      'Owner account ngotanthanh92.26@gmail.com not found. Run prisma/seed.ts first.',
    );
  }

  // Fetch existing collaborators if present (do not modify them)
  const existingCollaborators = await prisma.user.findMany({
    where: {
      email: {
        in: ['admin@rpm.local', 'researcher@rpm.local', 'reviewer@rpm.local'],
      },
    },
    orderBy: { email: 'asc' },
  });

  // 2. Idempotent cleanup of ONLY TEPO project data (never touches FLUX or owner)
  const existingTepo = await prisma.project.findFirst({
    where: {
      identifier: 'TEPO',
      createdById: owner.id,
    },
    select: { id: true },
  });

  if (existingTepo) {
    console.log(`🧹 Cleaning previous TEPO project (${existingTepo.id})...`);
    const tepoId = existingTepo.id;

    // Detach rootDocId before deleting pages/docs
    await prisma.page.updateMany({
      where: { spaceId: tepoId },
      data: { rootDocId: null },
    });
    await prisma.page.deleteMany({ where: { spaceId: tepoId } });
    await prisma.libraryItem.deleteMany({ where: { spaceId: tepoId } });
    await prisma.libraryCollection.deleteMany({ where: { spaceId: tepoId } });
    await prisma.libraryTag.deleteMany({ where: { spaceId: tepoId } });
    await prisma.workItem.deleteMany({ where: { projectId: tepoId } });
    await prisma.workItemState.deleteMany({ where: { projectId: tepoId } });
    await prisma.projectMilestone.deleteMany({ where: { projectId: tepoId } });
    await prisma.projectUpdate.deleteMany({ where: { projectId: tepoId } });
    await prisma.projectLabel.deleteMany({ where: { projectId: tepoId } });
    await prisma.spaceLabel.deleteMany({ where: { spaceId: tepoId } });
    await prisma.projectMember.deleteMany({ where: { projectId: tepoId } });
    await prisma.project.update({
      where: { id: tepoId },
      data: { stateId: null },
    });
    await prisma.projectState.deleteMany({ where: { projectId: tepoId } });
    await prisma.space.deleteMany({ where: { id: tepoId } });
    await prisma.project.delete({ where: { id: tepoId } });
  }

  // Clean only TEPO stickies (tagged with [TEPO] or owned by @tepo.org users)
  await prisma.sticky.deleteMany({
    where: {
      OR: [
        { title: { startsWith: '[TEPO]' } },
        { user: { email: { endsWith: '@tepo.org' } } },
      ],
    },
  });

  // 3. Ensure 96 realistic @tepo.org users exist (single pre-hashed bcrypt password)
  const neededNewUsers = 100 - 1 - existingCollaborators.length;
  const passwordHash = await bcrypt.hash('TepoOrg2026!', 10);

  const tepoUserSpecs: Array<{
    id: string;
    email: string;
    name: string;
    firstName: string;
    lastName: string;
    institution: string;
    createdAt: Date;
  }> = [];

  for (let i = 0; i < neededNewUsers; i++) {
    const firstName = FIRST_NAMES[i % FIRST_NAMES.length];
    const lastName = LAST_NAMES[(i * 7 + 3) % LAST_NAMES.length];
    const email = `${firstName.toLowerCase().replace(/[^a-z]/g, '')}.${lastName.toLowerCase().replace(/[^a-z]/g, '')}.${i + 1}@tepo.org`;
    const joinOffsetDays = Math.floor((i / neededNewUsers) * 180);
    tepoUserSpecs.push({
      id: deterministicUuid('user', i + 1),
      email,
      name: `${firstName} ${lastName}`,
      firstName,
      lastName,
      institution: INSTITUTIONS[i % INSTITUTIONS.length],
      createdAt: new Date(projectStart.getTime() + joinOffsetDays * dayMs),
    });
  }

  await prisma.user.createMany({
    data: tepoUserSpecs.map((u) => ({
      id: u.id,
      email: u.email,
      password: passwordHash,
      status: 'active',
      createdAt: u.createdAt,
      updatedAt: u.createdAt,
    })),
    skipDuplicates: true,
  });

  const tepoUsers = await prisma.user.findMany({
    where: { email: { in: tepoUserSpecs.map((u) => u.email) } },
    select: { id: true, email: true },
  });
  const tepoUserIdByEmail = new Map(tepoUsers.map((u) => [u.email, u.id]));

  await prisma.userProfile.createMany({
    data: tepoUserSpecs
      .map((u) => {
        const uid = tepoUserIdByEmail.get(u.email);
        if (!uid) return null;
        return {
          userId: uid,
          name: u.name,
          firstName: u.firstName,
          lastName: u.lastName,
          institution: u.institution,
          createdAt: u.createdAt,
          updatedAt: u.createdAt,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null),
    skipDuplicates: true,
  });

  await prisma.space.createMany({
    data: tepoUsers.map((u) => ({
      id: u.id,
      type: 'personal' as const,
      ownerUserId: u.id,
    })),
    skipDuplicates: true,
  });

  // Build full 100-member roster with realistic role distribution:
  // owner (1 + 2), coordinator/lead (12), contributor/member (70), reviewer/viewer (15)
  const allMemberIds: string[] = [
    owner.id,
    ...existingCollaborators.map((u) => u.id),
    ...tepoUsers.map((u) => u.id),
  ];

  // 4. Create Project "Tepo" (TEPO) + Project Space
  const tepoProjectId = deterministicUuid('project', 1);
  const project = await prisma.project.create({
    data: {
      id: tepoProjectId,
      name: 'Tepo',
      identifier: 'TEPO',
      description:
        'Tepo Research Organization — 9-month multi-disciplinary initiative spanning distributed foundation model training, sparse MoE architectures, formal verification, and reproducible scientific publishing.',
      institution: 'Tepo Research Institute',
      priority: ProjectPriority.high,
      startDate: projectStart,
      targetDate: new Date(now.getTime() + 30 * dayMs),
      isActive: true,
      createdById: owner.id,
      modules: ['overview', 'work_items', 'pages', 'library'],
      workItemSequence: 900,
      createdAt: projectStart,
      updatedAt: now,
    },
  });

  await prisma.space.upsert({
    where: { id: project.id },
    update: {},
    create: {
      id: project.id,
      type: 'project',
      projectId: project.id,
      createdAt: projectStart,
      updatedAt: now,
    },
  });

  // 5. Project Members (100 total)
  const memberRows = allMemberIds.map((userId, idx) => {
    let role: Role;
    if (idx === 0) {
      role = Role.owner;
    } else if (idx <= 3) {
      role =
        idx === 1 ? Role.owner : idx === 2 ? Role.coordinator : Role.reviewer;
    } else if (idx <= 14) {
      role = Role.coordinator;
    } else if (idx <= 84) {
      role = Role.contributor;
    } else {
      role = Role.reviewer;
    }
    const joinedAt = new Date(
      projectStart.getTime() +
        Math.floor((idx / allMemberIds.length) * 180) * dayMs,
    );
    return {
      projectId: project.id,
      userId,
      role,
      joinedAt,
      createdAt: joinedAt,
      updatedAt: joinedAt,
    };
  });

  await prisma.projectMember.createMany({ data: memberRows });

  // 6. ProjectStates (lifecycle) + WorkItemStates (6 workflow columns)
  const projectStatesData = [
    {
      id: deterministicUuid('pstate', 1),
      name: 'Conception',
      color: '#64748B',
      group: 'conception',
      sequence: 1000,
      isDefault: false,
    },
    {
      id: deterministicUuid('pstate', 2),
      name: 'Active Execution',
      color: '#0284C7',
      group: 'execution',
      sequence: 2000,
      isDefault: true,
    },
    {
      id: deterministicUuid('pstate', 3),
      name: 'Peer Review',
      color: '#D97706',
      group: 'review',
      sequence: 3000,
      isDefault: false,
    },
    {
      id: deterministicUuid('pstate', 4),
      name: 'Completed',
      color: '#16A34A',
      group: 'completed',
      sequence: 4000,
      isDefault: false,
    },
    {
      id: deterministicUuid('pstate', 5),
      name: 'On Hold',
      color: '#9CA3AF',
      group: 'suspended',
      sequence: 5000,
      isDefault: false,
    },
  ];

  await prisma.projectState.createMany({
    data: projectStatesData.map((s) => ({
      ...s,
      projectId: project.id,
      createdAt: projectStart,
      updatedAt: projectStart,
    })),
  });

  await prisma.project.update({
    where: { id: project.id },
    data: { stateId: projectStatesData[1].id },
  });

  const workItemStatesData = [
    {
      id: deterministicUuid('wstate', 1),
      key: 'backlog',
      name: 'Backlog',
      color: '#6B7280',
      group: 'backlog',
      sequence: 1000,
      isDefault: true,
    },
    {
      id: deterministicUuid('wstate', 2),
      key: 'todo',
      name: 'Todo',
      color: '#94A3B8',
      group: 'unstarted',
      sequence: 2000,
      isDefault: false,
    },
    {
      id: deterministicUuid('wstate', 3),
      key: 'in_progress',
      name: 'In Progress',
      color: '#D97706',
      group: 'started',
      sequence: 3000,
      isDefault: false,
    },
    {
      id: deterministicUuid('wstate', 4),
      key: 'in_review',
      name: 'In Review',
      color: '#8B5CF6',
      group: 'started',
      sequence: 4000,
      isDefault: false,
    },
    {
      id: deterministicUuid('wstate', 5),
      key: 'done',
      name: 'Done',
      color: '#1A7F37',
      group: 'completed',
      sequence: 5000,
      isDefault: false,
    },
    {
      id: deterministicUuid('wstate', 6),
      key: 'cancelled',
      name: 'Cancelled',
      color: '#9CA3AF',
      group: 'cancelled',
      sequence: 6000,
      isDefault: false,
    },
  ] as const;

  await prisma.workItemState.createMany({
    data: workItemStatesData.map(({ key: _k, ...s }) => ({
      ...s,
      projectId: project.id,
      createdAt: projectStart,
      updatedAt: projectStart,
    })),
  });

  const stateIdByKey = Object.fromEntries(
    workItemStatesData.map((s) => [s.key, s.id]),
  ) as Record<(typeof workItemStatesData)[number]['key'], string>;

  // 7. Milestones (4 phases across 9 months)
  const milestonesData = [
    {
      id: deterministicUuid('milestone', 1),
      name: 'Phase 1: Kickoff & Infrastructure (M1-M2)',
      description:
        'Cluster provisioning, literature baseline, and core repo scaffolding.',
      targetDate: new Date(projectStart.getTime() + 60 * dayMs),
      status: MilestoneStatus.completed,
      sequence: 1,
    },
    {
      id: deterministicUuid('milestone', 2),
      name: 'Phase 2: Research & Architecture (M3-M4)',
      description:
        'Theoretical proofs, architecture ablations, and initial LaTeX drafts.',
      targetDate: new Date(projectStart.getTime() + 120 * dayMs),
      status: MilestoneStatus.completed,
      sequence: 2,
    },
    {
      id: deterministicUuid('milestone', 3),
      name: 'Phase 3: Core Implementation & Experiments (M5-M7)',
      description:
        'Large-scale multi-node training runs, kernel fusion, and empirical benchmarks.',
      targetDate: new Date(projectStart.getTime() + 210 * dayMs),
      status: MilestoneStatus.completed,
      sequence: 3,
    },
    {
      id: deterministicUuid('milestone', 4),
      name: 'Phase 4: Stabilization & Release (M8-M9)',
      description:
        'Camera-ready pages, reproducibility audit, and open-source release.',
      targetDate: new Date(now.getTime() + 14 * dayMs),
      status: MilestoneStatus.active,
      sequence: 4,
    },
  ];

  await prisma.projectMilestone.createMany({
    data: milestonesData.map((m) => ({
      ...m,
      projectId: project.id,
      createdById: owner.id,
      createdAt: projectStart,
      updatedAt: now,
    })),
  });

  // 8. SpaceLabels (15 work_item labels + 6 page labels) & ProjectLabels (15)
  const workItemLabelSpecs = [
    {
      name: 'Architecture',
      color: '#3B82F6',
      description: 'System and model architecture design',
    },
    {
      name: 'Optimization',
      color: '#06B6D4',
      description: 'Optimizers, schedules, and convergence',
    },
    {
      name: 'Distributed HPC',
      color: '#F59E0B',
      description: 'Multi-node GPU training and NCCL',
    },
    {
      name: 'Quantization',
      color: '#10B981',
      description: 'FP8/INT4 precision and memory savings',
    },
    {
      name: 'Long Context',
      color: '#8B5CF6',
      description: 'Ring attention and KV-cache compression',
    },
    {
      name: 'Benchmarks',
      color: '#6366F1',
      description: 'Empirical evaluation and ablation suites',
    },
    {
      name: 'Theory & Proofs',
      color: '#EC4899',
      description: 'Mathematical derivations and bounds',
    },
    {
      name: 'LaTeX & Papers',
      color: '#14B8A6',
      description: 'Page drafting and camera-ready polish',
    },
    {
      name: 'Data Pipeline',
      color: '#84CC16',
      description: 'Dataset curation and deduplication',
    },
    {
      name: 'Safety & Privacy',
      color: '#EF4444',
      description: 'Differential privacy and alignment audits',
    },
    {
      name: 'Kernel Fusion',
      color: '#F97316',
      description: 'CUDA/Triton custom kernels',
    },
    {
      name: 'Reproducibility',
      color: '#0EA5E9',
      description: 'Deterministic seeds and artifact checks',
    },
    {
      name: 'Peer Review',
      color: '#A855F7',
      description: 'Internal and external review cycles',
    },
    {
      name: 'Telemetry',
      color: '#64748B',
      description: 'Cluster monitoring and profiling',
    },
    {
      name: 'Release Ops',
      color: '#22C55E',
      description: 'Packaging, docs, and public release',
    },
  ];

  const workItemLabels = workItemLabelSpecs.map((l, idx) => ({
    id: deterministicUuid('wlabel', idx + 1),
    spaceId: project.id,
    createdById: allMemberIds[idx % 10],
    name: l.name,
    color: l.color,
    description: l.description,
    type: 'work_item',
    sortOrder: (idx + 1) * 100,
    createdAt: projectStart,
    updatedAt: projectStart,
  }));

  const pageLabelSpecs = [
    {
      name: 'Page Draft',
      color: '#3B82F6',
      description: 'Conference or journal submission',
    },
    {
      name: 'Technical Report',
      color: '#06B6D4',
      description: 'Internal engineering & research report',
    },
    {
      name: 'RFC / Design Doc',
      color: '#8B5CF6',
      description: 'Architecture proposals and specs',
    },
    {
      name: 'Ablation Notes',
      color: '#F59E0B',
      description: 'Experimental logs and tables',
    },
    {
      name: 'Camera Ready',
      color: '#10B981',
      description: 'Finalized publication-ready LaTeX',
    },
    {
      name: 'Postmortem',
      color: '#EF4444',
      description: 'Incident and cluster analysis',
    },
  ];

  const pageLabels = pageLabelSpecs.map((l, idx) => ({
    id: deterministicUuid('plabel', idx + 1),
    spaceId: project.id,
    createdById: owner.id,
    name: l.name,
    color: l.color,
    description: l.description,
    type: 'page',
    sortOrder: (idx + 1) * 100,
    createdAt: projectStart,
    updatedAt: projectStart,
  }));

  await prisma.spaceLabel.createMany({
    data: [...workItemLabels, ...pageLabels],
  });

  await prisma.projectLabel.createMany({
    data: workItemLabels.map((l) => ({
      projectId: project.id,
      labelId: l.id,
      assignedAt: projectStart,
    })),
  });

  // 9. ~900 Work Items across 4 phases (9 months)
  const TOTAL_WORK_ITEMS = 900;
  const priorities: WorkItemPriority[] = [
    WorkItemPriority.urgent,
    WorkItemPriority.high,
    WorkItemPriority.medium,
    WorkItemPriority.low,
    WorkItemPriority.none,
  ];

  const workItemRows: Array<{
    id: string;
    title: string;
    content: string;
    stateId: string;
    startDate: Date | null;
    dueDate: Date | null;
    rank: number;
    priority: WorkItemPriority;
    identifier: string;
    sequenceNumber: number;
    timeSpent: number;
    completed: boolean;
    projectId: string;
    milestoneId: string;
    createdById: string;
    assigneeId: string;
    createdAt: Date;
    updatedAt: Date;
  }> = [];

  const assigneeRows: Array<{
    workItemId: string;
    userId: string;
    isPrimary: boolean;
    assignedAt: Date;
  }> = [];

  const labelAssignRows: Array<{
    workItemId: string;
    labelId: string;
    assignedAt: Date;
  }> = [];

  for (let i = 1; i <= TOTAL_WORK_ITEMS; i++) {
    const id = deterministicUuid('workitem', i);
    // Distribute across 4 phases:
    // M1-2 (days 0..59): 160 items
    // M3-4 (days 60..119): 210 items
    // M5-7 (days 120..209): 330 items
    // M8-9 (days 210..269): 200 items
    let phaseIdx: number;
    let dayOffset: number;
    if (i <= 160) {
      phaseIdx = 0;
      dayOffset = randInt(0, 59);
    } else if (i <= 370) {
      phaseIdx = 1;
      dayOffset = randInt(60, 119);
    } else if (i <= 700) {
      phaseIdx = 2;
      dayOffset = randInt(120, 209);
    } else {
      phaseIdx = 3;
      dayOffset = randInt(210, 268);
    }

    const createdAt = new Date(
      projectStart.getTime() + dayOffset * dayMs + randInt(0, 86399) * 1000,
    );

    // State probabilities depend on phase
    const r = rng();
    let stateKey: keyof typeof stateIdByKey;
    if (phaseIdx === 0) {
      stateKey = r < 0.88 ? 'done' : r < 0.96 ? 'cancelled' : 'in_review';
    } else if (phaseIdx === 1) {
      stateKey =
        r < 0.82
          ? 'done'
          : r < 0.9
            ? 'cancelled'
            : r < 0.96
              ? 'in_review'
              : 'in_progress';
    } else if (phaseIdx === 2) {
      stateKey =
        r < 0.65
          ? 'done'
          : r < 0.72
            ? 'cancelled'
            : r < 0.82
              ? 'in_review'
              : r < 0.93
                ? 'in_progress'
                : 'todo';
    } else {
      stateKey =
        r < 0.25
          ? 'done'
          : r < 0.3
            ? 'cancelled'
            : r < 0.45
              ? 'in_review'
              : r < 0.7
                ? 'in_progress'
                : r < 0.88
                  ? 'todo'
                  : 'backlog';
    }

    const completed = stateKey === 'done';
    const startDate =
      stateKey === 'backlog'
        ? null
        : new Date(createdAt.getTime() + randInt(1, 5) * dayMs);
    const dueDate = new Date(createdAt.getTime() + randInt(7, 28) * dayMs);
    const updatedAt = completed
      ? new Date(
          Math.min(now.getTime(), createdAt.getTime() + randInt(3, 21) * dayMs),
        )
      : new Date(
          Math.min(now.getTime(), createdAt.getTime() + randInt(1, 10) * dayMs),
        );

    const pRand = rng();
    const priority =
      pRand < 0.08
        ? priorities[0]
        : pRand < 0.28
          ? priorities[1]
          : pRand < 0.68
            ? priorities[2]
            : pRand < 0.88
              ? priorities[3]
              : priorities[4];

    const createdById = pick(allMemberIds);
    const assigneeCount = rng() < 0.45 ? 1 : rng() < 0.85 ? 2 : 3;
    const assignees = pickUnique(allMemberIds, assigneeCount);
    const primaryAssignee = assignees[0];

    const verb = pick(WORK_ITEM_VERBS);
    const domain = pick(WORK_ITEM_DOMAINS);
    const title = `${verb} ${domain} (#${i})`;
    const content = `Phase ${phaseIdx + 1} deliverable for ${domain}. Includes reproducible scripts, telemetry verification, and documentation updates.`;

    const timeSpent = completed
      ? Number((randInt(4, 48) * 0.5).toFixed(1))
      : stateKey === 'in_progress' || stateKey === 'in_review'
        ? Number((randInt(2, 24) * 0.5).toFixed(1))
        : 0;

    workItemRows.push({
      id,
      title,
      content,
      stateId: stateIdByKey[stateKey],
      startDate,
      dueDate,
      rank: i * 1000,
      priority,
      identifier: `TEPO-${i}`,
      sequenceNumber: i,
      timeSpent,
      completed,
      projectId: project.id,
      milestoneId: milestonesData[phaseIdx].id,
      createdById,
      assigneeId: primaryAssignee,
      createdAt,
      updatedAt,
    });

    assignees.forEach((uid, aIdx) => {
      assigneeRows.push({
        workItemId: id,
        userId: uid,
        isPrimary: aIdx === 0,
        assignedAt: createdAt,
      });
    });

    const labelCount = rng() < 0.65 ? 1 : 2;
    const chosenLabels = pickUnique(workItemLabels, labelCount);
    for (const lbl of chosenLabels) {
      labelAssignRows.push({
        workItemId: id,
        labelId: lbl.id,
        assignedAt: createdAt,
      });
    }
  }

  await batchInsert(workItemRows, 250, (chunk) =>
    prisma.workItem.createMany({ data: chunk }),
  );
  await batchInsert(assigneeRows, 500, (chunk) =>
    prisma.workItemAssignee.createMany({ data: chunk }),
  );
  await batchInsert(labelAssignRows, 500, (chunk) =>
    prisma.workItemLabelAssignment.createMany({ data: chunk }),
  );

  // 10. ~500 WorkItemComments
  const commentRows: Array<{
    id: string;
    workItemId: string;
    createdById: string;
    content: string;
    createdAt: Date;
    updatedAt: Date;
  }> = [];

  for (let i = 1; i <= 500; i++) {
    const wi = pick(workItemRows);
    const commentDate = new Date(
      Math.min(now.getTime(), wi.createdAt.getTime() + randInt(1, 14) * dayMs),
    );
    commentRows.push({
      id: deterministicUuid('wicomment', i),
      workItemId: wi.id,
      createdById: pick(allMemberIds),
      content: pick(COMMENT_TEMPLATES),
      createdAt: commentDate,
      updatedAt: commentDate,
    });
  }

  await batchInsert(commentRows, 250, (chunk) =>
    prisma.workItemComment.createMany({ data: chunk }),
  );

  // 11. ~120 WorkItemRelations
  const relationTypes: WorkItemRelationType[] = [
    WorkItemRelationType.blocks,
    WorkItemRelationType.blocked_by,
    WorkItemRelationType.relates_to,
    WorkItemRelationType.duplicate_of,
  ];
  const seenRelations = new Set<string>();
  const relationRows: Array<{
    id: string;
    sourceId: string;
    targetId: string;
    type: WorkItemRelationType;
    createdAt: Date;
  }> = [];

  let relIdx = 0;
  while (relationRows.length < 120) {
    const a = pick(workItemRows);
    const b = pick(workItemRows);
    if (a.id === b.id) continue;
    const type = pick(relationTypes);
    const key = `${a.id}:${b.id}:${type}`;
    if (seenRelations.has(key)) continue;
    seenRelations.add(key);
    relIdx++;
    relationRows.push({
      id: deterministicUuid('wirel', relIdx),
      sourceId: a.id,
      targetId: b.id,
      type,
      createdAt: a.createdAt,
    });
  }

  await prisma.workItemRelation.createMany({ data: relationRows });

  // 12. ~50 Pages (LaTeX docs) with PageDoc / PageFile / PageNode, DocComments (~100), PageSnapshots (~80)
  const TOTAL_PAGES = 50;
  const pageRows: Array<{
    id: string;
    spaceId: string;
    title: string;
    description: string;
    status: PageStatus;
    compiler: string;
    texlive: string;
    createdById: string;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const pageDocRows: Array<{
    id: string;
    spaceId: string;
    pageId: string;
    lastKnownPath: string;
    lines: string[];
    rev: number;
    version: number;
    hash: string;
    sizeBytes: number;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const pageFileRows: Array<{
    id: string;
    spaceId: string;
    pageId: string;
    lastKnownPath: string;
    mimeType: string;
    sizeBytes: number;
    hash: string;
    storageKey: string;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const pageNodeRows: Array<{
    id: string;
    spaceId: string;
    pageId: string;
    parentId: string | null;
    type: PageNodeType;
    name: string;
    path: string;
    depth: number;
    docId: string | null;
    fileId: string | null;
    sortOrder: number;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const pageLabelAssignRows: Array<{
    pageId: string;
    labelId: string;
    createdAt: Date;
  }> = [];
  const pageRootUpdates: Array<{ pageId: string; rootDocId: string }> = [];
  const mainDocsForComments: Array<{
    docId: string;
    pageId: string;
    createdAt: Date;
  }> = [];

  for (let i = 1; i <= TOTAL_PAGES; i++) {
    const pageId = deterministicUuid('page', i);
    const topic = PAGE_TOPICS[(i - 1) % PAGE_TOPICS.length];
    const suffix =
      i > PAGE_TOPICS.length
        ? ` (Revision ${Math.ceil(i / PAGE_TOPICS.length)})`
        : '';
    const title = `${topic}${suffix}`;
    const dayOffset = Math.floor(((i - 1) / TOTAL_PAGES) * 260);
    const createdAt = new Date(projectStart.getTime() + dayOffset * dayMs);
    const updatedAt = new Date(
      Math.min(now.getTime(), createdAt.getTime() + randInt(2, 35) * dayMs),
    );
    const status: PageStatus =
      i % 7 === 0
        ? PageStatus.archived
        : i % 3 === 0
          ? PageStatus.published
          : PageStatus.draft;
    const creatorId = pick(allMemberIds);

    pageRows.push({
      id: pageId,
      spaceId: project.id,
      title,
      description: `Tepo research page covering ${topic.toLowerCase()}.`,
      status,
      compiler: 'pdflatex',
      texlive: '2025',
      createdById: creatorId,
      createdAt,
      updatedAt,
    });

    // ~75% labeled, ~25% uncategorized
    if (i % 4 !== 0) {
      const chosenPageLabels = pickUnique(pageLabels, rng() < 0.6 ? 1 : 2);
      for (const pl of chosenPageLabels) {
        pageLabelAssignRows.push({
          pageId,
          labelId: pl.id,
          createdAt,
        });
      }
    }

    // Create folder structure + main.tex + sections/intro.tex + references.bib + figures/arch.png
    const sectionsFolderId = deterministicUuid('pnode-sec', i);
    const figuresFolderId = deterministicUuid('pnode-fig', i);
    const mainDocId = deterministicUuid('pdoc-main', i);
    const introDocId = deterministicUuid('pdoc-intro', i);
    const bibDocId = deterministicUuid('pdoc-bib', i);
    const figFileId = deterministicUuid('pfile-fig', i);

    const mainLines = [
      '\\documentclass[11pt,twocolumn]{article}',
      '\\usepackage{amsmath,amssymb,graphicx,booktabs,hyperref}',
      `\\title{${title}}`,
      '\\author{Tepo Research Organization}',
      '\\begin{document}',
      '\\maketitle',
      '\\begin{abstract}',
      `We present a systematic study of ${topic.toLowerCase()} across large-scale distributed clusters.`,
      '\\end{abstract}',
      '\\input{sections/intro}',
      '\\bibliographystyle{plain}',
      '\\bibliography{references}',
      '\\end{document}',
    ];
    const mainContent = mainLines.join('\n');

    const introLines = [
      '\\section{Introduction}',
      `Modern research workflows require reproducible analysis of ${topic.toLowerCase()}~\\cite{tepo2026core}.`,
      'Our empirical evaluation demonstrates consistent convergence across 64-GPU training runs.',
      '\\begin{table}[t]',
      '  \\centering',
      '  \\begin{tabular}{lcc}',
      '    \\toprule',
      '    Configuration & Throughput (ops/s) & P99 Latency (ms) \\\\',
      '    \\midrule',
      '    Baseline & 12,400 & 42.1 \\\\',
      '    Tepo Engine & \\textbf{38,950} & \\textbf{11.4} \\\\',
      '    \\bottomrule',
      '  \\end{tabular}',
      `  \\caption{Benchmark summary for ${topic}.}`,
      '\\end{table}',
    ];
    const introContent = introLines.join('\n');

    const bibLines = [
      '@article{tepo2026core,',
      `  title={${topic}},`,
      '  author={Tepo Research Group},',
      '  journal={arXiv preprint arXiv:2601.04210},',
      '  year={2026}',
      '}',
    ];
    const bibContent = bibLines.join('\n');

    pageDocRows.push(
      {
        id: mainDocId,
        spaceId: project.id,
        pageId,
        lastKnownPath: '/main.tex',
        lines: mainLines,
        rev: randInt(3, 25),
        version: randInt(1, 10),
        hash: sha256Hex(mainContent),
        sizeBytes: Buffer.byteLength(mainContent, 'utf8'),
        createdAt,
        updatedAt,
      },
      {
        id: introDocId,
        spaceId: project.id,
        pageId,
        lastKnownPath: '/sections/intro.tex',
        lines: introLines,
        rev: randInt(2, 15),
        version: randInt(1, 6),
        hash: sha256Hex(introContent),
        sizeBytes: Buffer.byteLength(introContent, 'utf8'),
        createdAt,
        updatedAt,
      },
      {
        id: bibDocId,
        spaceId: project.id,
        pageId,
        lastKnownPath: '/references.bib',
        lines: bibLines,
        rev: randInt(1, 8),
        version: randInt(1, 4),
        hash: sha256Hex(bibContent),
        sizeBytes: Buffer.byteLength(bibContent, 'utf8'),
        createdAt,
        updatedAt,
      },
    );

    const figHash = sha256Hex(`tepo-figure-${i}`);
    pageFileRows.push({
      id: figFileId,
      spaceId: project.id,
      pageId,
      lastKnownPath: '/figures/architecture.png',
      mimeType: 'image/png',
      sizeBytes: randInt(48000, 420000),
      hash: figHash,
      storageKey: `tepo/${pageId}/figures/architecture.png`,
      createdAt,
      updatedAt,
    });

    pageNodeRows.push(
      {
        id: deterministicUuid('pnode-main', i),
        spaceId: project.id,
        pageId,
        parentId: null,
        type: PageNodeType.DOC,
        name: 'main.tex',
        path: '/main.tex',
        depth: 1,
        docId: mainDocId,
        fileId: null,
        sortOrder: 1,
        createdAt,
        updatedAt,
      },
      {
        id: deterministicUuid('pnode-bib', i),
        spaceId: project.id,
        pageId,
        parentId: null,
        type: PageNodeType.DOC,
        name: 'references.bib',
        path: '/references.bib',
        depth: 1,
        docId: bibDocId,
        fileId: null,
        sortOrder: 2,
        createdAt,
        updatedAt,
      },
      {
        id: sectionsFolderId,
        spaceId: project.id,
        pageId,
        parentId: null,
        type: PageNodeType.FOLDER,
        name: 'sections',
        path: '/sections',
        depth: 1,
        docId: null,
        fileId: null,
        sortOrder: 3,
        createdAt,
        updatedAt,
      },
      {
        id: deterministicUuid('pnode-intro', i),
        spaceId: project.id,
        pageId,
        parentId: sectionsFolderId,
        type: PageNodeType.DOC,
        name: 'intro.tex',
        path: '/sections/intro.tex',
        depth: 2,
        docId: introDocId,
        fileId: null,
        sortOrder: 1,
        createdAt,
        updatedAt,
      },
      {
        id: figuresFolderId,
        spaceId: project.id,
        pageId,
        parentId: null,
        type: PageNodeType.FOLDER,
        name: 'figures',
        path: '/figures',
        depth: 1,
        docId: null,
        fileId: null,
        sortOrder: 4,
        createdAt,
        updatedAt,
      },
      {
        id: deterministicUuid('pnode-figfile', i),
        spaceId: project.id,
        pageId,
        parentId: figuresFolderId,
        type: PageNodeType.FILE,
        name: 'architecture.png',
        path: '/figures/architecture.png',
        depth: 2,
        docId: null,
        fileId: figFileId,
        sortOrder: 1,
        createdAt,
        updatedAt,
      },
    );

    pageRootUpdates.push({ pageId, rootDocId: mainDocId });
    mainDocsForComments.push({ docId: mainDocId, pageId, createdAt });
  }

  await prisma.page.createMany({ data: pageRows });
  await batchInsert(pageDocRows, 100, (chunk) =>
    prisma.pageDoc.createMany({ data: chunk }),
  );
  await batchInsert(pageFileRows, 100, (chunk) =>
    prisma.pageFile.createMany({ data: chunk }),
  );
  // Insert parent folders before child nodes
  const rootNodes = pageNodeRows.filter((n) => n.parentId === null);
  const childNodes = pageNodeRows.filter((n) => n.parentId !== null);
  await batchInsert(rootNodes, 200, (chunk) =>
    prisma.pageNode.createMany({ data: chunk }),
  );
  await batchInsert(childNodes, 200, (chunk) =>
    prisma.pageNode.createMany({ data: chunk }),
  );
  await prisma.pageLabel.createMany({ data: pageLabelAssignRows });

  // Update rootDocId on pages in parallel batches
  await batchInsert(pageRootUpdates, 25, (chunk) =>
    Promise.all(
      chunk.map((u) =>
        prisma.page.update({
          where: { id: u.pageId },
          data: { rootDocId: u.rootDocId },
        }),
      ),
    ),
  );

  // ~100 DocComments + Replies
  const docCommentRows: Array<{
    id: string;
    docId: string;
    quote: string;
    startLine: number;
    startCol: number;
    endLine: number;
    endCol: number;
    isResolved: boolean;
    createdById: string;
    resolvedById: string | null;
    resolvedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const commentReplyRows: Array<{
    id: string;
    commentId: string;
    content: string;
    createdById: string;
    createdAt: Date;
    updatedAt: Date;
  }> = [];

  for (let i = 1; i <= 100; i++) {
    const target = mainDocsForComments[(i - 1) % mainDocsForComments.length];
    const commentId = deterministicUuid('dcomment', i);
    const createdAt = new Date(
      Math.min(
        now.getTime(),
        target.createdAt.getTime() + randInt(1, 20) * dayMs,
      ),
    );
    const isResolved = rng() < 0.55;
    const resolvedAt = isResolved
      ? new Date(
          Math.min(now.getTime(), createdAt.getTime() + randInt(1, 5) * dayMs),
        )
      : null;

    const line = randInt(4, 11);
    docCommentRows.push({
      id: commentId,
      docId: target.docId,
      quote: '\\begin{abstract}',
      startLine: line,
      startCol: 1,
      endLine: line,
      endCol: 40,
      isResolved,
      createdById: pick(allMemberIds),
      resolvedById: isResolved ? pick(allMemberIds) : null,
      resolvedAt,
      createdAt,
      updatedAt: resolvedAt ?? createdAt,
    });

    commentReplyRows.push({
      id: deterministicUuid('dreply', i),
      commentId,
      content: pick(COMMENT_TEMPLATES),
      createdById: pick(allMemberIds),
      createdAt,
      updatedAt: createdAt,
    });
  }

  await prisma.docComment.createMany({ data: docCommentRows });
  await prisma.commentReply.createMany({ data: commentReplyRows });

  // ~80 PageSnapshots spread across 9 months
  const snapshotRows: Array<{
    id: string;
    spaceId: string;
    pageId: string;
    version: number;
    summary: string;
    createdById: string;
    isAutomatic: boolean;
    totalBytes: number;
    createdAt: Date;
  }> = [];
  const versionCounterByPage = new Map<string, number>();

  for (let i = 1; i <= 80; i++) {
    const page = pageRows[(i - 1) % pageRows.length];
    const nextVer = (versionCounterByPage.get(page.id) ?? 0) + 1;
    versionCounterByPage.set(page.id, nextVer);
    const snapDate = new Date(
      Math.min(now.getTime(), page.createdAt.getTime() + nextVer * 7 * dayMs),
    );
    snapshotRows.push({
      id: deterministicUuid('psnap', i),
      spaceId: project.id,
      pageId: page.id,
      version: nextVer,
      summary:
        nextVer === 1
          ? 'Initial page checkpoint'
          : `Revision v${nextVer} after internal review`,
      createdById: pick(allMemberIds),
      isAutomatic: i % 3 === 0,
      totalBytes: randInt(4096, 65536),
      createdAt: snapDate,
    });
  }

  await prisma.pageSnapshot.createMany({ data: snapshotRows });

  // 13. ~250 Library Items organized into 12 LibraryCollections + Tags + Contributors
  const collectionRows = LIBRARY_COLLECTIONS.map((c, idx) => ({
    id: deterministicUuid('lcol', idx + 1),
    spaceId: project.id,
    name: c.name,
    description: `Curated Tepo bibliography for ${c.name.toLowerCase()}.`,
    color: c.color,
    icon: c.icon,
    sortOrder: idx + 1,
    createdById: allMemberIds[idx % 12],
    createdAt: projectStart,
    updatedAt: projectStart,
  }));

  await prisma.libraryCollection.createMany({ data: collectionRows });

  const libTagNames = [
    'must-read',
    'baseline',
    'sota',
    'theory',
    'systems',
    'ablation',
    'dataset',
    'survey',
    'replicated',
    'camera-ready',
  ];
  const libTagRows = libTagNames.map((name, idx) => ({
    id: deterministicUuid('ltag', idx + 1),
    spaceId: project.id,
    name,
    normalizedName: name.toLowerCase(),
    color: workItemLabelSpecs[idx % workItemLabelSpecs.length].color,
    type: TagType.manual,
    createdById: owner.id,
    createdAt: projectStart,
    updatedAt: projectStart,
  }));

  await prisma.libraryTag.createMany({ data: libTagRows });

  const TOTAL_LIB_ITEMS = 250;
  const libItemRows: Array<{
    id: string;
    spaceId: string;
    title: string;
    itemType: string;
    year: number;
    citationKey: string;
    doi: string;
    arxivId: string;
    publicationTitle: string;
    abstract: string;
    url: string;
    metadata: { venue: string; pages: string; peerReviewed: boolean };
    createdById: string;
    firstAuthor: string;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const libColItemRows: Array<{
    collectionId: string;
    itemId: string;
    sortOrder: number;
    addedAt: Date;
  }> = [];
  const libItemTagRows: Array<{
    tagId: string;
    itemId: string;
    type: TagType;
    assignedAt: Date;
  }> = [];
  const contributorRows: Array<{
    id: string;
    itemId: string;
    creatorType: string;
    firstName: string;
    lastName: string;
    fullName: string;
    shortName: string;
    orderIndex: number;
    createdAt: Date;
  }> = [];

  for (let i = 1; i <= TOTAL_LIB_ITEMS; i++) {
    const itemId = deterministicUuid('litem', i);
    const first = FIRST_NAMES[(i * 3) % FIRST_NAMES.length];
    const last = LAST_NAMES[(i * 5) % LAST_NAMES.length];
    const year = randInt(2019, 2026);
    const venue = pick(VENUES);
    const domain = pick(WORK_ITEM_DOMAINS);
    const createdAt = new Date(
      projectStart.getTime() + randInt(0, 265) * dayMs,
    );

    libItemRows.push({
      id: itemId,
      spaceId: project.id,
      title: `${domain}: Empirical Analysis & Scaling Study ${i}`,
      itemType: venue === 'arXiv preprint' ? 'preprint' : 'conferencePaper',
      year,
      citationKey: `${last.toLowerCase().replace(/[^a-z]/g, '')}${year}tepo${i}`,
      doi: `10.48550/tepo.${year}.${10000 + i}`,
      arxivId: `${String(year).slice(2)}0${randInt(1, 9)}.${10000 + i}`,
      publicationTitle: venue,
      abstract: `We investigate ${domain.toLowerCase()} and evaluate convergence, memory efficiency, and wall-clock scaling across modern accelerator topologies.`,
      url: `https://arxiv.org/abs/${String(year).slice(2)}01.${10000 + i}`,
      metadata: {
        venue,
        pages: `${randInt(1, 100)}-${randInt(101, 120)}`,
        peerReviewed: venue !== 'arXiv preprint',
      },
      createdById: pick(allMemberIds),
      firstAuthor: `${first} ${last}`,
      createdAt,
      updatedAt: createdAt,
    });

    const col = collectionRows[(i - 1) % collectionRows.length];
    libColItemRows.push({
      collectionId: col.id,
      itemId,
      sortOrder: i,
      addedAt: createdAt,
    });

    const chosenTags = pickUnique(libTagRows, rng() < 0.5 ? 1 : 2);
    for (const t of chosenTags) {
      libItemTagRows.push({
        tagId: t.id,
        itemId,
        type: TagType.manual,
        assignedAt: createdAt,
      });
    }

    contributorRows.push({
      id: deterministicUuid('lcontrib', i),
      itemId,
      creatorType: 'author',
      firstName: first,
      lastName: last,
      fullName: `${first} ${last}`,
      shortName: `${last}, ${first[0]}.`,
      orderIndex: 0,
      createdAt,
    });
  }

  await batchInsert(libItemRows, 150, (chunk) =>
    prisma.libraryItem.createMany({ data: chunk }),
  );
  await batchInsert(libColItemRows, 250, (chunk) =>
    prisma.libraryCollectionItem.createMany({ data: chunk }),
  );
  await batchInsert(libItemTagRows, 250, (chunk) =>
    prisma.libraryItemTag.createMany({ data: chunk }),
  );
  await batchInsert(contributorRows, 250, (chunk) =>
    prisma.contributor.createMany({ data: chunk }),
  );

  // 14. 36 Weekly Project Status Updates over 9 months
  const updateRows = Array.from({ length: 36 }, (_, idx) => {
    const weekNum = idx + 1;
    const createdAt = new Date(projectStart.getTime() + weekNum * 7 * dayMs);
    const status: ProjectUpdateStatus =
      weekNum % 9 === 0
        ? ProjectUpdateStatus.at_risk
        : weekNum === 23
          ? ProjectUpdateStatus.off_track
          : ProjectUpdateStatus.on_track;
    const phase =
      weekNum <= 8
        ? 'Phase 1 (Kickoff)'
        : weekNum <= 16
          ? 'Phase 2 (Research & Architecture)'
          : weekNum <= 28
            ? 'Phase 3 (Implementation & Experiments)'
            : 'Phase 4 (Stabilization & Release)';
    return {
      id: deterministicUuid('pupdate', weekNum),
      projectId: project.id,
      status,
      message: `Week ${weekNum} (${phase}): Completed ${randInt(18, 34)} work items across ${randInt(4, 8)} squads. Cluster utilization averaged ${randInt(78, 96)}% with all key ablations tracking schedule.`,
      createdById: allMemberIds[idx % 10],
      createdAt,
      updatedAt: createdAt,
    };
  });

  await prisma.projectUpdate.createMany({ data: updateRows });

  // 15. 40 Stickies (prefixed with [TEPO] for safe idempotent cleanup)
  const stickyRows = Array.from({ length: 40 }, (_, idx) => {
    const n = idx + 1;
    const userId = idx < 8 ? owner.id : tepoUsers[idx % tepoUsers.length].id;
    const createdAt = new Date(
      projectStart.getTime() + Math.floor((idx / 40) * 265) * dayMs,
    );
    return {
      id: deterministicUuidV7('sticky', n),
      title: `[TEPO] Research Note #${n}`,
      content: `Quick reminder for ${WORK_ITEM_DOMAINS[idx % WORK_ITEM_DOMAINS.length]}: verify seed parity and update shared BibTeX before Friday review.`,
      color: STICKY_COLORS[idx % STICKY_COLORS.length],
      positionX: (idx % 5) * 260,
      positionY: Math.floor(idx / 5) * 220,
      order: n,
      userId,
      createdAt,
      updatedAt: createdAt,
    };
  });

  await prisma.sticky.createMany({ data: stickyRows });

  const elapsedMs = Date.now() - startedAt;
  console.log(
    `✅ Seeded project "Tepo" (TEPO) in ${(elapsedMs / 1000).toFixed(2)}s!`,
  );
  console.log(
    JSON.stringify(
      {
        projectId: project.id,
        elapsedMs,
        counts: {
          members: memberRows.length,
          projectStates: projectStatesData.length,
          workItemStates: workItemStatesData.length,
          milestones: milestonesData.length,
          spaceLabels: workItemLabels.length + pageLabels.length,
          projectLabels: workItemLabels.length,
          workItems: workItemRows.length,
          workItemAssignees: assigneeRows.length,
          workItemLabelAssignments: labelAssignRows.length,
          workItemComments: commentRows.length,
          workItemRelations: relationRows.length,
          pages: pageRows.length,
          pageDocs: pageDocRows.length,
          pageFiles: pageFileRows.length,
          pageNodes: pageNodeRows.length,
          docComments: docCommentRows.length,
          pageSnapshots: snapshotRows.length,
          libraryCollections: collectionRows.length,
          libraryItems: libItemRows.length,
          libraryTags: libTagRows.length,
          projectUpdates: updateRows.length,
          stickies: stickyRows.length,
        },
      },
      null,
      2,
    ),
  );
}

main()
  .catch((err) => {
    console.error('❌ Error seeding Tepo:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
