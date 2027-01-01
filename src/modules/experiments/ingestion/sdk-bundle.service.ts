import { NotFoundException } from '@nestjs/common';
import { LRUCache } from 'lru-cache';
import {
  buildPythonFluxSdkSource,
  buildTypeScriptFluxSdkSource,
} from './domain/sdk-bundle.domain';
import { buildInstallablePythonSdkZipBuffer } from './domain/sdk-package.domain';

const sdkZipCache = new LRUCache<string, Buffer>({ max: 32 });

export function getSdkBundle(filename: string, baseUrl: string) {
  const clean = filename.trim().toLowerCase();
  if (clean === 'flux-exp-sdk-python.zip') {
    let cached = sdkZipCache.get(baseUrl);
    if (!cached) {
      cached = buildInstallablePythonSdkZipBuffer(baseUrl);
      sdkZipCache.set(baseUrl, cached);
    }
    return { filename: clean, contentType: 'application/zip', source: cached };
  }
  if (clean === 'flux-exp-sdk-typescript.ts') {
    return {
      filename: clean,
      contentType: 'text/typescript; charset=utf-8',
      source: buildTypeScriptFluxSdkSource(baseUrl),
    };
  }
  if (clean === 'flux-exp-sdk-python.py') {
    return {
      filename: clean,
      contentType: 'text/x-python; charset=utf-8',
      source: buildPythonFluxSdkSource(baseUrl),
    };
  }
  throw new NotFoundException(`Unknown SDK bundle: ${filename}`);
}
