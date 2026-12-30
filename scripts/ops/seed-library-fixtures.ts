import 'dotenv/config';
import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');

const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

type Fixture = {
  citationKey: string;
  title: string;
  year: number;
  publicationTitle: string;
  doi: string;
  abstract: string;
  tags: string[];
};

const fixtures: Fixture[] = [
  {
    citationKey: 'vaswani2017attention',
    title: 'Attention Is All You Need',
    year: 2017,
    publicationTitle: 'Advances in Neural Information Processing Systems',
    doi: '10.48550/arXiv.1706.03762',
    abstract:
      'The Transformer architecture replaces recurrence with self-attention for sequence modeling.',
    tags: ['transformer', 'attention', 'foundations'],
  },
  {
    citationKey: 'devlin2019bert',
    title:
      'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding',
    year: 2019,
    publicationTitle: 'NAACL-HLT',
    doi: '10.48550/arXiv.1810.04805',
    abstract:
      'BERT introduces bidirectional transformer pre-training and task-specific fine-tuning.',
    tags: ['nlp', 'pretraining', 'transformer'],
  },
  {
    citationKey: 'he2016deep',
    title: 'Deep Residual Learning for Image Recognition',
    year: 2016,
    publicationTitle:
      'IEEE Conference on Computer Vision and Pattern Recognition',
    doi: '10.1109/CVPR.2016.90',
    abstract:
      'Residual connections make it possible to train substantially deeper convolutional networks.',
    tags: ['computer-vision', 'resnet', 'deep-learning'],
  },
  {
    citationKey: 'kingma2015adam',
    title: 'Adam: A Method for Stochastic Optimization',
    year: 2015,
    publicationTitle: 'International Conference on Learning Representations',
    doi: '10.48550/arXiv.1412.6980',
    abstract:
      'Adam combines adaptive moment estimation with an efficient first-order optimization method.',
    tags: ['optimization', 'adam', 'training'],
  },
  {
    citationKey: 'radford2021clip',
    title:
      'Learning Transferable Visual Models From Natural Language Supervision',
    year: 2021,
    publicationTitle: 'International Conference on Machine Learning',
    doi: '10.48550/arXiv.2103.00020',
    abstract:
      'CLIP learns aligned image and text representations from large-scale natural language supervision.',
    tags: ['multimodal', 'vision', 'contrastive-learning'],
  },
];

async function ensureTag(spaceId: string, userId: string, name: string) {
  const normalizedName = name.trim().toLowerCase();
  return prisma.libraryTag.upsert({
    where: { spaceId_normalizedName: { spaceId, normalizedName } },
    update: {},
    create: { spaceId, normalizedName, name, createdById: userId },
  });
}

async function seedSpace(spaceId: string, userId: string, label: string) {
  const collection =
    (await prisma.libraryCollection.findFirst({
      where: { spaceId, name: `${label} · Core Reading`, deletedAt: null },
    })) ??
    (await prisma.libraryCollection.create({
      data: {
        spaceId,
        name: `${label} · Core Reading`,
        description: `Seeded academic references for ${label} Library validation.`,
        color: '#2563eb',
        icon: 'BookOpen',
        createdById: userId,
      },
    }));

  for (const fixture of fixtures) {
    const existingItem = await prisma.libraryItem.findFirst({
      where: {
        spaceId,
        OR: [{ citationKey: fixture.citationKey }, { doi: fixture.doi }],
      },
    });
    const item = existingItem
      ? await prisma.libraryItem.update({
          where: { id: existingItem.id },
          data: {
            title: fixture.title,
            year: fixture.year,
            publicationTitle: fixture.publicationTitle,
            doi: fixture.doi,
            abstract: fixture.abstract,
            deletedAt: null,
          },
        })
      : await prisma.libraryItem.create({
          data: {
            spaceId,
            title: fixture.title,
            itemType: 'journalArticle',
            year: fixture.year,
            citationKey: fixture.citationKey,
            doi: fixture.doi,
            publicationTitle: fixture.publicationTitle,
            abstract: fixture.abstract,
            createdById: userId,
          },
        });

    await prisma.libraryCollectionItem.upsert({
      where: {
        collectionId_itemId: { collectionId: collection.id, itemId: item.id },
      },
      update: {},
      create: { collectionId: collection.id, itemId: item.id },
    });

    for (const tagName of fixture.tags) {
      const tag = await ensureTag(spaceId, userId, tagName);
      await prisma.libraryItemTag.upsert({
        where: { tagId_itemId: { tagId: tag.id, itemId: item.id } },
        update: {},
        create: { tagId: tag.id, itemId: item.id },
      });
    }

    await prisma.libraryItemState.upsert({
      where: { userId_itemId: { userId, itemId: item.id } },
      update: {
        isStarred: fixture.citationKey === 'vaswani2017attention',
        readStatus: 'reading',
        rating: 4,
      },
      create: {
        userId,
        itemId: item.id,
        isStarred: fixture.citationKey === 'vaswani2017attention',
        readStatus: 'reading',
        rating: 4,
      },
    });

    if (fixture.citationKey === 'vaswani2017attention') {
      const existingNote = await prisma.libraryNote.findFirst({
        where: { spaceId, itemId: item.id, title: 'Validation note' },
      });
      if (existingNote) {
        await prisma.libraryNote.update({
          where: { id: existingNote.id },
          data: {
            contentMd:
              'Seeded note: verify reader, notes, citation and related-item flows.',
            deletedAt: null,
          },
        });
      } else {
        await prisma.libraryNote.create({
          data: {
            spaceId,
            itemId: item.id,
            title: 'Validation note',
            contentMd:
              'Seeded note: verify reader, notes, citation and related-item flows.',
            createdById: userId,
          },
        });
      }
    }
  }

  const savedSearch = await prisma.librarySavedSearch.findFirst({
    where: { spaceId, name: 'Seeded papers from 2017 onward', deletedAt: null },
  });
  if (!savedSearch) {
    await prisma.librarySavedSearch.create({
      data: {
        spaceId,
        name: 'Seeded papers from 2017 onward',
        description:
          'Seeded saved search for Library filter and query validation.',
        conditions: {
          conditions: [
            { field: 'year', operator: 'isGreaterThan', value: 2017 },
          ],
        } as Prisma.InputJsonValue,
        conjunction: 'AND',
        sortBy: 'dateAdded',
        sortOrder: 'desc',
        isPinned: true,
        createdById: userId,
      },
    });
  }

  console.log(
    `✅ ${label}: 5 references, collection, tags, states, note and saved search`,
  );
}

async function main() {
  const owner = await prisma.user.findUnique({
    where: { email: 'ngotanthanh92.26@gmail.com' },
    select: { id: true },
  });
  if (!owner) throw new Error('Seed owner missing. Run pnpm run seed first.');

  const project = await prisma.project.findFirst({
    where: { identifier: 'FLUX' },
    select: { id: true },
  });
  if (!project)
    throw new Error('FLUX project missing. Run pnpm run seed first.');

  await seedSpace(owner.id, owner.id, 'Personal');
  await seedSpace(project.id, owner.id, 'Project FLUX');
}

main()
  .catch((error: unknown) => {
    console.error('❌ Library fixture seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
