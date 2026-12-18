import 'dotenv/config';
import * as crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

async function safeStep(label: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`   ⚠️ Skipped ${label}: ${msg.split('\n')[0]}`);
  }
}

async function resolveTargetSpace() {
  const envSpaceId = process.env.SPACE_ID || process.env.PROJECT_ID;
  if (envSpaceId) {
    const project = await prisma.project.findUnique({
      where: { id: envSpaceId },
    });
    if (project) return { spaceId: project.id, name: project.name };
  }
  const project = await prisma.project.findFirst({
    where: { deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  if (!project) {
    throw new Error(
      'No active project found in database. Run main seed first.',
    );
  }
  return { spaceId: project.id, name: project.name };
}

async function resolveActors(spaceId: string) {
  const members = await prisma.projectMember.findMany({
    where: { projectId: spaceId },
    include: { user: true },
    take: 3,
  });
  if (members.length > 0) {
    return members.map((m) => m.user);
  }
  const users = await prisma.user.findMany({ take: 3 });
  if (users.length === 0) throw new Error('No users found in database.');
  return users;
}

const MAIN_TEX_V1 = `\\documentclass[11pt,a4paper]{article}
\\input{preamble}
\\title{Physics-Informed Neural Operators for Turbulent Flows}
\\author{Flux Research Team}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
We propose a hybrid Physics-Informed Neural Operator (PINO) for modeling 2D and 3D turbulent Navier-Stokes flows.
\\end{abstract}

\\input{sections/introduction}
\\input{sections/methodology}

\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`;

const MAIN_TEX_V2 = `\\documentclass[11pt,a4paper]{article}
\\input{preamble}
\\title{Physics-Informed Neural Operators for Turbulent Flows}
\\author{Flux Research Team}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
We propose a hybrid Physics-Informed Neural Operator (PINO) for modeling 2D and 3D turbulent Navier-Stokes flows, achieving $120\\times$ speedup over classical spectral solvers while preserving Kolmogorov energy spectra.
\\end{abstract}

\\input{sections/introduction}
\\input{sections/methodology}
\\input{sections/experiments}

\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`;

const PREAMBLE_TEX = `\\usepackage{amsmath,amssymb,bm}
\\usepackage{graphicx}
\\usepackage{booktabs}
\\usepackage{hyperref}
\\newcommand{\\norm}[1]{\\left\\lVert#1\\right\\rVert}
`;

const INTRO_TEX = `\\section{Introduction}
Partial differential equations (PDEs) govern fluid dynamics, climate modeling, and plasma physics.
Classical numerical solvers remain computationally expensive at high Reynolds numbers~\\cite{li2020fourier}.
Neural operators learn mappings between infinite-dimensional function spaces~\\cite{kovachki2023neural}.
`;

const METHOD_TEX = `\\section{Methodology}
\\subsection{Fourier Layer}
Given an input field $v_t(x)$, each Fourier layer applies a spectral convolution:
\\begin{equation}
  v_{t+1}(x) = \\sigma\\left( W v_t(x) + \\mathcal{F}^{-1}\\left( R_\\phi \\cdot \\mathcal{F}(v_t) \\right)(x) \\right)
  \\label{eq:fourier-layer}
\\end{equation}
\\subsection{Physics Loss}
We enforce the incompressible Navier-Stokes residual $\\norm{\\partial_t u + (u \\cdot \\nabla) u + \\nabla p - \\nu \\Delta u}_2^2$.
`;

const EXP_TEX = `\\section{Experiments}
\\begin{table}[h]
  \\centering
  \\caption{Relative $L_2$ error and inference latency on Navier-Stokes ($\\nu = 10^{-4}$).}
  \\label{tab:ns-results}
  \\begin{tabular}{lcc}
    \\toprule
    Model & Rel. $L_2$ Error & Speedup \\\\
    \\midrule
    FNO-2D & 0.0142 & $95\\times$ \\\\
    PINO (Ours) & \\textbf{0.0089} & $\\mathbf{120\\times}$ \\\\
    \\bottomrule
  \\end{tabular}
\\end{table}
As shown in Table~\\ref{tab:ns-results}, PINO reduces error by 37\\%.
`;

const REFERENCES_BIB = `@article{li2020fourier,
  title={Fourier neural operator for parametric partial differential equations},
  author={Li, Zongyi and Kovachki, Nikola and Azizzadenesheli, Kamyar and Liu, Burigede and Bhattacharya, Kaushik and Stuart, Andrew and Anandkumar, Anima},
  journal={arXiv preprint arXiv:2010.08895},
  year={2020}
}

@article{kovachki2023neural,
  title={Neural operator: Learning maps between function spaces with applications to PDEs},
  author={Kovachki, Nikola and Li, Zongyi and Liu, Burigede and Azizzadenesheli, Kamyar and Bhattacharya, Kaushik and Stuart, Andrew and Anandkumar, Anima},
  journal={Journal of Machine Learning Research},
  volume={24},
  number={89},
  pages={1--97},
  year={2023}
}
`;

async function main() {
  const { spaceId, name } = await resolveTargetSpace();
  const actors = await resolveActors(spaceId);
  const primaryUser = actors[0];
  const reviewerUser = actors[1] ?? actors[0];

  console.log(
    `📝 Seeding Writing dataset for project "${name}" (${spaceId})...`,
  );

  // Clean previous dataset pages created by this script (matched by deterministic prefix/title)
  const seedTitles = [
    'PINO: Physics-Informed Neural Operators (Main Paper)',
    'Ablation Study & Hyperparameter Notes',
    'Legacy Baseline Notes (Archived)',
  ];
  await prisma.page.deleteMany({
    where: { spaceId, title: { in: seedTitles } },
  });

  // 1. Main Paper Page (ready, starred, pinned, labeled, full tree + history + review)
  const mainPage = await prisma.page.create({
    data: {
      spaceId,
      title: seedTitles[0],
      status: 'ready',
      createdById: primaryUser.id,
    },
  });

  const sectionsFolder = await prisma.pageNode.create({
    data: {
      spaceId,
      pageId: mainPage.id,
      name: 'sections',
      path: '/sections',
      type: 'FOLDER',
      depth: 1,
      sortOrder: 1,
    },
  });

  const docSpecs = [
    {
      name: 'main.tex',
      path: '/main.tex',
      parentId: null,
      depth: 1,
      order: 0,
      isRoot: true,
      content: MAIN_TEX_V2,
    },
    {
      name: 'preamble.tex',
      path: '/preamble.tex',
      parentId: null,
      depth: 1,
      order: 2,
      isRoot: false,
      content: PREAMBLE_TEX,
    },
    {
      name: 'references.bib',
      path: '/references.bib',
      parentId: null,
      depth: 1,
      order: 3,
      isRoot: false,
      content: REFERENCES_BIB,
    },
    {
      name: 'introduction.tex',
      path: '/sections/introduction.tex',
      parentId: sectionsFolder.id,
      depth: 2,
      order: 1,
      isRoot: false,
      content: INTRO_TEX,
    },
    {
      name: 'methodology.tex',
      path: '/sections/methodology.tex',
      parentId: sectionsFolder.id,
      depth: 2,
      order: 2,
      isRoot: false,
      content: METHOD_TEX,
    },
    {
      name: 'experiments.tex',
      path: '/sections/experiments.tex',
      parentId: sectionsFolder.id,
      depth: 2,
      order: 3,
      isRoot: false,
      content: EXP_TEX,
    },
  ];

  const createdDocs: Array<{
    id: string;
    path: string;
    content: string;
    isRoot: boolean;
  }> = [];
  for (const spec of docSpecs) {
    const doc = await prisma.pageDoc.create({
      data: {
        spaceId,
        pageId: mainPage.id,
        lastKnownPath: spec.path,
        lines: spec.content.split('\n'),
        hash: sha256(spec.content),
        sizeBytes: Buffer.byteLength(spec.content, 'utf8'),
        rev: 1,
      },
    });
    await prisma.pageNode.create({
      data: {
        spaceId,
        pageId: mainPage.id,
        parentId: spec.parentId,
        name: spec.name,
        path: spec.path,
        type: 'DOC',
        docId: doc.id,
        depth: spec.depth,
        sortOrder: spec.order,
      },
    });
    createdDocs.push({
      id: doc.id,
      path: spec.path,
      content: spec.content,
      isRoot: spec.isRoot,
    });
  }

  const rootDoc = createdDocs.find((d) => d.isRoot)!;
  await prisma.page.update({
    where: { id: mainPage.id },
    data: { rootDocId: rootDoc.id },
  });

  // Star & Pin (optional if migration not yet applied locally)
  try {
    await prisma.pageStar.upsert({
      where: { pageId_userId: { pageId: mainPage.id, userId: primaryUser.id } },
      create: { pageId: mainPage.id, userId: primaryUser.id, spaceId },
      update: {},
    });
    await prisma.pagePin.upsert({
      where: { pageId_userId: { pageId: mainPage.id, userId: primaryUser.id } },
      create: { pageId: mainPage.id, userId: primaryUser.id, spaceId },
      update: {},
    });
  } catch {
    console.log('   ⚠️ Skipped pageStar/pagePin (table not migrated yet).');
  }

  // Label (attach first existing space label if any)
  const existingLabel = await prisma.spaceLabel.findFirst({
    where: { spaceId },
  });
  if (existingLabel) {
    await prisma.pageLabel.create({
      data: { pageId: mainPage.id, labelId: existingLabel.id },
    });
  }

  // History Snapshots & Labels
  await safeStep('history snapshots & labels', async () => {
    const v1Hash = sha256(MAIN_TEX_V1);
    const v2Hash = sha256(MAIN_TEX_V2);
    await prisma.historyBlob.upsert({
      where: { contentHash: v1Hash },
      create: {
        contentHash: v1Hash,
        content: MAIN_TEX_V1,
        sizeBytes: Buffer.byteLength(MAIN_TEX_V1, 'utf8'),
      },
      update: {},
    });
    await prisma.historyBlob.upsert({
      where: { contentHash: v2Hash },
      create: {
        contentHash: v2Hash,
        content: MAIN_TEX_V2,
        sizeBytes: Buffer.byteLength(MAIN_TEX_V2, 'utf8'),
      },
      update: {},
    });

    const snap1 = await prisma.pageSnapshot.create({
      data: {
        spaceId,
        pageId: mainPage.id,
        version: 1,
        summary: 'Initial draft with Introduction and Methodology',
        createdById: primaryUser.id,
        isAutomatic: false,
        totalBytes: Buffer.byteLength(MAIN_TEX_V1, 'utf8'),
        createdAt: new Date(Date.now() - 1000 * 60 * 60 * 48),
      },
    });
    await prisma.pageSnapshotFile.create({
      data: {
        snapshotId: snap1.id,
        pathname: '/main.tex',
        kind: 'doc',
        isRoot: true,
        entityId: rootDoc.id,
        contentHash: v1Hash,
      },
    });
    await prisma.pageSnapshotLabel.create({
      data: {
        pageId: mainPage.id,
        snapshotId: snap1.id,
        label: 'v0.1-initial-draft',
        createdById: primaryUser.id,
      },
    });

    const snap2 = await prisma.pageSnapshot.create({
      data: {
        spaceId,
        pageId: mainPage.id,
        version: 2,
        summary: 'Added Experiments table and updated abstract speedup',
        createdById: reviewerUser.id,
        isAutomatic: false,
        totalBytes: Buffer.byteLength(MAIN_TEX_V2, 'utf8'),
        createdAt: new Date(Date.now() - 1000 * 60 * 60 * 6),
      },
    });
    await prisma.pageSnapshotFile.create({
      data: {
        snapshotId: snap2.id,
        pathname: '/main.tex',
        kind: 'doc',
        isRoot: true,
        entityId: rootDoc.id,
        contentHash: v2Hash,
      },
    });
    await prisma.pageSnapshotLabel.create({
      data: {
        pageId: mainPage.id,
        snapshotId: snap2.id,
        label: 'v1.0-review-ready',
        createdById: reviewerUser.id,
      },
    });
  });

  // Review, Comments & Suggestions on main.tex
  await safeStep('review, comments & suggestions', async () => {
    await prisma.docReview.create({
      data: {
        docId: rootDoc.id,
        status: 'in_review',
        currentRound: 1,
        rounds: {
          create: {
            roundNumber: 1,
            status: 'in_review',
            requestedById: primaryUser.id,
            requestedAt: new Date(Date.now() - 1000 * 60 * 60 * 3),
            notes: 'Please verify abstract numbers against Table 1.',
          },
        },
      },
    });

    await prisma.docComment.create({
      data: {
        docId: rootDoc.id,
        quote: 'achieving 120x speedup over classical spectral solvers',
        startLine: 11,
        startCol: 1,
        endLine: 11,
        endCol: 60,
        isResolved: false,
        createdById: reviewerUser.id,
        replies: {
          create: [
            {
              content:
                'Confirmed on A100 GPU with batch size 16; matches Table 1.',
              createdById: primaryUser.id,
            },
          ],
        },
      },
    });

    await prisma.docComment.create({
      data: {
        docId: rootDoc.id,
        quote: 'Physics-Informed Neural Operator (PINO)',
        startLine: 10,
        startCol: 1,
        endLine: 10,
        endCol: 42,
        isResolved: true,
        createdById: reviewerUser.id,
        resolvedById: primaryUser.id,
        resolvedAt: new Date(),
      },
    });

    await prisma.docChange.create({
      data: {
        docId: rootDoc.id,
        type: 'insert',
        status: 'pending',
        text: ' (2D/3D Kolmogorov)',
        startLine: 11,
        startCol: 40,
        endLine: 11,
        endCol: 40,
        createdById: reviewerUser.id,
      },
    });
  });

  // 2. Draft Page & 3. Archived Page
  const draftContent = `\\documentclass{article}\n\\begin{document}\n\\section{Ablation Notes}\nTesting learning rate schedules and Fourier mode cutoffs ($k_{\\max} \\in \\{12, 16, 24\\}$).\n\\end{document}\n`;
  const draftPage = await prisma.page.create({
    data: {
      spaceId,
      title: seedTitles[1],
      status: 'draft',
      createdById: primaryUser.id,
    },
  });
  const draftDoc = await prisma.pageDoc.create({
    data: {
      spaceId,
      pageId: draftPage.id,
      lastKnownPath: '/main.tex',
      lines: draftContent.split('\n'),
      hash: sha256(draftContent),
      sizeBytes: Buffer.byteLength(draftContent, 'utf8'),
      rev: 1,
    },
  });
  await prisma.pageNode.create({
    data: {
      spaceId,
      pageId: draftPage.id,
      name: 'main.tex',
      path: '/main.tex',
      type: 'DOC',
      docId: draftDoc.id,
      depth: 1,
      sortOrder: 0,
    },
  });
  await prisma.page.update({
    where: { id: draftPage.id },
    data: { rootDocId: draftDoc.id },
  });

  const archivedContent = `\\documentclass{article}\n\\begin{document}\n\\section{Legacy Baseline}\nSuperseded by PINO v1.0.\n\\end{document}\n`;
  const archivedPage = await prisma.page.create({
    data: {
      spaceId,
      title: seedTitles[2],
      status: 'archived',
      createdById: primaryUser.id,
    },
  });
  const archivedDoc = await prisma.pageDoc.create({
    data: {
      spaceId,
      pageId: archivedPage.id,
      lastKnownPath: '/main.tex',
      lines: archivedContent.split('\n'),
      hash: sha256(archivedContent),
      sizeBytes: Buffer.byteLength(archivedContent, 'utf8'),
      rev: 1,
    },
  });
  await prisma.pageNode.create({
    data: {
      spaceId,
      pageId: archivedPage.id,
      name: 'main.tex',
      path: '/main.tex',
      type: 'DOC',
      docId: archivedDoc.id,
      depth: 1,
      sortOrder: 0,
    },
  });
  await prisma.page.update({
    where: { id: archivedPage.id },
    data: { rootDocId: archivedDoc.id },
  });

  // Custom Spelling Dictionary
  for (const word of ['Navier-Stokes', 'PINO', 'Galerkin', 'Kolmogorov']) {
    await prisma.spellingWord.upsert({
      where: { spaceId_word: { spaceId, word } },
      create: { spaceId, word, createdById: primaryUser.id },
      update: {},
    });
  }

  console.log('✅ Writing dataset seeded:');
  console.log(`   - 3 pages (ready, draft, archived) in space ${spaceId}`);
  console.log('   - 6 LaTeX/BibTeX docs + /sections folder');
  console.log('   - 2 history snapshots with version labels');
  console.log(
    '   - 1 review round, 2 comments (1 open + reply, 1 resolved), 1 pending suggestion',
  );
  console.log('   - 4 custom spelling words');
}

main()
  .catch((err) => {
    console.error('❌ Writing seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
