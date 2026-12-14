import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL environment variable is required');
  return url;
}

async function main() {
  const pool = new Pool({ connectionString: requireDatabaseUrl() });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    console.log('🔍 Locating target project space...');
    const project = await prisma.project.findFirst({
      where: { name: 'flux' },
      select: { id: true, name: true, createdById: true },
    });

    if (!project) {
      throw new Error('Project "flux" not found in database.');
    }

    console.log(`✅ Found project: "${project.name}" (ID: ${project.id})`);

    // Check if a "dataset" page already exists in this space
    const existingPage = await prisma.page.findFirst({
      where: {
        spaceId: project.id,
        title: 'dataset',
      },
    });

    if (existingPage) {
      console.log(
        `⚠️ Existing "dataset" page found (${existingPage.id}). Cleaning old records...`,
      );
      await prisma.pageNode.deleteMany({ where: { pageId: existingPage.id } });
      await prisma.pageDoc.deleteMany({ where: { pageId: existingPage.id } });
      await prisma.page.delete({ where: { id: existingPage.id } });
    }

    console.log('📄 Creating new Page "dataset"...');
    const page = await prisma.page.create({
      data: {
        spaceId: project.id,
        title: 'dataset',
        status: 'published',
        compiler: 'pdflatex',
        texlive: '2025',
        spellLang: 'en_US',
        createdById: project.createdById,
      },
    });

    console.log(`✨ Page created with ID: ${page.id}`);

    // Source dataset path: BERT dataset
    const datasetDir = path.resolve(
      __dirname,
      '../../../frontend/tests/fixtures/real-world-datasets/bert',
    );
    const tintDir = path.resolve(
      __dirname,
      '../../../frontend/tests/fixtures/real-world-datasets/tint',
    );

    if (!fs.existsSync(datasetDir)) {
      throw new Error(`Dataset directory not found at: ${datasetDir}`);
    }

    const fileEntries: Array<{ name: string; content: string }> = [];

    // Read all files from bert dataset
    const files = fs.readdirSync(datasetDir);
    for (const f of files) {
      const fullPath = path.join(datasetDir, f);
      const stat = fs.statSync(fullPath);
      if (stat.isFile()) {
        const content = fs.readFileSync(fullPath, 'utf8');
        fileEntries.push({ name: f, content });
      }
    }

    // Also include bibliography if available
    const bibFile = path.join(tintDir, 'bibliography.bib');
    if (fs.existsSync(bibFile)) {
      const bibContent = fs.readFileSync(bibFile, 'utf8');
      fileEntries.push({ name: 'lumiere.bib', content: bibContent });
    }

    console.log(`📂 Found ${fileEntries.length} dataset files to insert.`);

    let rootDocId: string | null = null;

    for (let idx = 0; idx < fileEntries.length; idx++) {
      const file = fileEntries[idx];
      const lines = file.content.split('\n');
      const sizeBytes = Buffer.byteLength(file.content, 'utf8');
      const relativePath = file.name;

      const doc = await prisma.pageDoc.create({
        data: {
          spaceId: project.id,
          pageId: page.id,
          lastKnownPath: relativePath,
          lines: lines,
          sizeBytes: sizeBytes,
          rev: 1,
          version: 1,
        },
      });

      const isRoot = file.name === 'main.tex';
      if (isRoot) {
        rootDocId = doc.id;
      }

      await prisma.pageNode.create({
        data: {
          spaceId: project.id,
          pageId: page.id,
          name: file.name,
          path: `/${relativePath}`,
          type: 'DOC',
          docId: doc.id,
          depth: 1,
          sortOrder: idx + 1,
        },
      });

      console.log(
        `   [${idx + 1}/${fileEntries.length}] Inserted: ${file.name} (${lines.length} lines, ${sizeBytes} bytes)`,
      );
    }

    if (rootDocId) {
      await prisma.page.update({
        where: { id: page.id },
        data: { rootDocId: rootDocId },
      });
      console.log(`🎯 Set rootDocId to: ${rootDocId} (main.tex)`);
    }

    console.log(`\n🎉 Success! Dataset page created successfully:`);
    console.log(`   - Space ID: ${project.id}`);
    console.log(`   - Page ID: ${page.id}`);
    console.log(`   - Page Title: ${page.title}`);
    console.log(`   - Total Files: ${fileEntries.length}`);
    console.log(
      `   - Web URL: /projects/${project.id}/pages/${page.id} or /pages/${page.id}`,
    );
  } catch (error) {
    console.error('❌ Error creating dataset page:', error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

void main();
