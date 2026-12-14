import * as fs from 'node:fs';
import * as path from 'node:path';

const REALTIME_ROOT = path.resolve(process.cwd(), 'src/modules/realtime');

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(fullPath));
    } else if (entry.name.endsWith('.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractModuleSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const regex =
    /^\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    specs.push(match[1]);
  }
  return specs;
}

describe('Realtime Architecture Import Boundaries', () => {
  describe('Module import boundaries', () => {
    it('keeps core, ports, and domain-extracted channels decoupled from domain implementations', () => {
      const violations: string[] = [];

      for (const dirName of ['core', 'ports']) {
        for (const filePath of collectTsFiles(
          path.join(REALTIME_ROOT, dirName),
        )) {
          const rel = path
            .relative(REALTIME_ROOT, filePath)
            .replace(/\\/g, '/');
          for (const spec of extractModuleSpecifiers(
            fs.readFileSync(filePath, 'utf8'),
          )) {
            if (
              /^(\.\.\/)+(pages|channels|adapters)(\/|$)/.test(spec) ||
              /^@\/modules\/(pages|project|chat|experiments)(\/|$)/.test(spec)
            ) {
              violations.push(`${rel} -> ${spec}`);
            }
          }
        }
      }

      for (const channelName of ['chat', 'work-items', 'call', 'experiments']) {
        for (const filePath of collectTsFiles(
          path.join(REALTIME_ROOT, 'channels', channelName),
        )) {
          const rel = path
            .relative(REALTIME_ROOT, filePath)
            .replace(/\\/g, '/');
          for (const spec of extractModuleSpecifiers(
            fs.readFileSync(filePath, 'utf8'),
          )) {
            if (
              /^(\.\.\/)+adapters(\/|$)/.test(spec) ||
              /^@\/modules\/(pages|project|chat|experiments)(\/|$)/.test(spec)
            ) {
              violations.push(`${rel} -> ${spec}`);
            }
          }
        }
      }

      expect(violations).toEqual([]);
    });
  });
});
