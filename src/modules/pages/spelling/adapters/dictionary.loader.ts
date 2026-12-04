import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { DictionaryLoader } from '../domain/spelling.engine';

export class FsDictionaryLoader implements DictionaryLoader {
  private async resolveDir(packageName: string): Promise<string> {
    const candidates: string[] = [
      path.join(process.cwd(), 'node_modules', packageName),
      path.join(process.cwd(), 'backend', 'node_modules', packageName),
    ];
    let dir = __dirname;
    for (let i = 0; i < 8; i++) {
      candidates.push(path.join(dir, 'node_modules', packageName));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    for (const candidate of candidates) {
      try {
        await fs.access(path.join(candidate, 'index.aff'));
        return candidate;
      } catch (_err) {
        // Candidate directory does not contain this dictionary package; try next.
      }
    }
    throw new Error(`Hunspell dictionary package '${packageName}' not found`);
  }

  public async load(
    packageName: string,
  ): Promise<{ aff: Buffer; dic: Buffer }> {
    const dir = await this.resolveDir(packageName);
    const [aff, dic] = await Promise.all([
      fs.readFile(path.join(dir, 'index.aff')),
      fs.readFile(path.join(dir, 'index.dic')),
    ]);
    return { aff, dic };
  }
}
