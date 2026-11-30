/**
 * modules/pages/clsi/services/compile-capacity.helper.ts
 * Hardware-adaptive LaTeX compile concurrency and live cgroup/OS memory backpressure.
 */

import { getDefaultResourceGovernor } from '@/core/infrastructure/resource/system-resource-governor';

const AVG_LOCAL_TEX_SUBPROCESS_MEMORY_BYTES = 112 * 1024 * 1024;
const AVG_REMOTE_PROXY_COMPILE_MEMORY_BYTES = 32 * 1024 * 1024;
const NODE_BASE_OVERHEAD_BYTES = 128 * 1024 * 1024;
const SYSTEM_MEMORY_HIGH_WATERMARK_RATIO = 0.85;
const CPU_OVERSUBSCRIPTION_FACTOR = 2;
const MIN_LIVE_FREE_MEMORY_FOR_NEW_COMPILE_BYTES = 96 * 1024 * 1024;

export interface ResolveCompileConcurrencyOptions {
  isRemoteProxy?: boolean;
}

export interface LiveCompileCapacityAssessment {
  readonly maxConcurrency: number;
  readonly hasLiveMemoryHeadroom: boolean;
  readonly liveFreeMemoryBytes: number;
  readonly effectiveMemoryLimitBytes: number;
}

export function hasRemoteClsiConfig(
  clsiUrl?: string,
  clsiUrls?: string,
): boolean {
  if ((clsiUrl || '').trim().length > 0) return true;
  if (!clsiUrls) return false;
  return clsiUrls.split(',').some((entry) => entry.trim().length > 0);
}

export function resolveHardwareCompileConcurrencyLimit(
  options?: ResolveCompileConcurrencyOptions,
): number {
  const snap = getDefaultResourceGovernor().readHardwareSnapshot();
  const cpuCount = Math.max(1, snap.cpuCount || 1);

  const effectiveSystemMemoryBytes =
    snap.cgroupMemLimitBytes !== null && snap.cgroupMemLimitBytes > 0
      ? Math.min(snap.cgroupMemLimitBytes, snap.osTotalMemBytes)
      : snap.osTotalMemBytes;

  const isRemoteProxy =
    options?.isRemoteProxy ??
    hasRemoteClsiConfig(process.env.CLSI_URL, process.env.CLSI_URLS);
  const perCompileMemoryBytes = isRemoteProxy
    ? AVG_REMOTE_PROXY_COMPILE_MEMORY_BYTES
    : AVG_LOCAL_TEX_SUBPROCESS_MEMORY_BYTES;

  const usableForCompilesBytes = Math.max(
    perCompileMemoryBytes,
    Math.floor(
      effectiveSystemMemoryBytes * SYSTEM_MEMORY_HIGH_WATERMARK_RATIO -
        NODE_BASE_OVERHEAD_BYTES,
    ),
  );

  const maxByCpu = Math.max(2, cpuCount * CPU_OVERSUBSCRIPTION_FACTOR);
  const maxByMemory = Math.max(
    1,
    Math.floor(usableForCompilesBytes / perCompileMemoryBytes),
  );

  return Math.max(1, Math.min(maxByCpu, maxByMemory));
}

export function assessLiveCompileCapacity(
  options?: ResolveCompileConcurrencyOptions,
): LiveCompileCapacityAssessment {
  const snap = getDefaultResourceGovernor().readHardwareSnapshot();
  const maxConcurrency = resolveHardwareCompileConcurrencyLimit(options);

  if (snap.cgroupMemLimitBytes !== null && snap.cgroupMemLimitBytes > 0) {
    const effectiveLimit = Math.min(
      snap.cgroupMemLimitBytes,
      snap.osTotalMemBytes,
    );
    const liveUsed =
      snap.cgroupMemUsedBytes !== null && snap.cgroupMemUsedBytes !== undefined
        ? snap.cgroupMemUsedBytes
        : snap.rssBytes;
    const liveFree = Math.max(0, effectiveLimit - liveUsed);
    const usageRatio = effectiveLimit > 0 ? liveUsed / effectiveLimit : 0;
    return {
      maxConcurrency,
      hasLiveMemoryHeadroom:
        liveFree >= MIN_LIVE_FREE_MEMORY_FOR_NEW_COMPILE_BYTES &&
        usageRatio < 0.88,
      liveFreeMemoryBytes: liveFree,
      effectiveMemoryLimitBytes: effectiveLimit,
    };
  }

  const liveFree =
    snap.osFreeMemBytes !== undefined
      ? snap.osFreeMemBytes
      : Math.max(0, snap.osTotalMemBytes - snap.rssBytes);
  return {
    maxConcurrency,
    hasLiveMemoryHeadroom:
      liveFree >= MIN_LIVE_FREE_MEMORY_FOR_NEW_COMPILE_BYTES,
    liveFreeMemoryBytes: liveFree,
    effectiveMemoryLimitBytes: snap.osTotalMemBytes,
  };
}
