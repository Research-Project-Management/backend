import type { Prisma, RunStatus } from '@prisma/client';
import type { CurveSpec, LogProfile } from './seed.types';

export function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianNoise(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function roundMetric(val: number): number {
  return Number(val.toFixed(6));
}

export function generateMetricRows(
  runId: string,
  curves: readonly CurveSpec[],
  startedAt: Date,
  durationMs: number,
  seedText: string,
): Prisma.ExperimentMetricCreateManyInput[] {
  const rng = createRng(hashSeed(seedText));
  const rows: Prisma.ExperimentMetricCreateManyInput[] = [];
  const spanMs = Math.max(60_000, durationMs);

  for (const curve of curves) {
    const totalSteps = Math.max(12, curve.steps);
    let smoothNoise = 0;

    for (let i = 0; i < totalSteps; i++) {
      const progress = totalSteps > 1 ? i / (totalSteps - 1) : 1;
      const stepNumber = (i + 1) * 10;
      smoothNoise =
        0.68 * smoothNoise + 0.32 * gaussianNoise(rng) * curve.noise;

      let value = curve.target;
      switch (curve.kind) {
        case 'exp_decay': {
          const decay = Math.exp(-4.1 * progress);
          const damping = 1 - 0.55 * progress;
          value =
            curve.target +
            (curve.start - curve.target) * decay +
            smoothNoise * damping;
          break;
        }
        case 'exp_rise': {
          const warmup = progress < 0.08 ? progress / 0.08 : 1;
          const rise = 1 - Math.exp(-4.4 * progress);
          const damping = 1 - 0.6 * progress;
          value =
            curve.start +
            (curve.target - curve.start) * rise * warmup +
            smoothNoise * damping;
          break;
        }
        case 'cosine_lr': {
          const warmupFrac = 0.08;
          if (progress < warmupFrac) {
            value =
              curve.start +
              (curve.target - curve.start) * (progress / warmupFrac);
          } else {
            const cosPhase = (progress - warmupFrac) / (1 - warmupFrac);
            const minLr = curve.target * 0.1;
            value =
              minLr +
              0.5 * (curve.target - minLr) * (1 + Math.cos(Math.PI * cosPhase));
          }
          break;
        }
        case 'throughput_sat': {
          const ramp = 1 - Math.exp(-9.0 * progress);
          value =
            curve.start +
            (curve.target - curve.start) * ramp +
            smoothNoise * 0.85;
          break;
        }
        case 'latency_tail': {
          const settle = Math.exp(-5.0 * progress);
          const burst =
            i % 37 === 19
              ? Math.abs(gaussianNoise(rng)) * curve.noise * 2.4
              : 0;
          value =
            curve.target +
            (curve.start - curve.target) * settle +
            Math.abs(smoothNoise) * 0.7 +
            burst;
          break;
        }
        case 'oom_spike': {
          if (progress < 0.78) {
            const normalDecay = Math.exp(-3.2 * (progress / 0.78));
            value =
              curve.target +
              (curve.start - curve.target) * normalDecay +
              smoothNoise;
          } else {
            const spike = (progress - 0.78) / 0.22;
            value = curve.target + Math.pow(spike, 2.3) * (curve.start * 2.85);
          }
          break;
        }
      }

      if (curve.kind !== 'oom_spike' && curve.target >= 0 && curve.start >= 0) {
        value = Math.max(0, value);
      }

      rows.push({
        runId,
        key: curve.key,
        step: stepNumber,
        value: roundMetric(value),
        recordedAt: new Date(
          startedAt.getTime() + Math.round(spanMs * progress),
        ),
      });
    }
  }

  return rows;
}

export function generateLogRows(
  runId: string,
  runName: string,
  device: string,
  profile: LogProfile,
  status: RunStatus,
  startedAt: Date,
  durationMs: number,
  seedText: string,
): Prisma.ExperimentLogCreateManyInput[] {
  const rng = createRng(hashSeed(`${seedText}:logs`));
  const spanMs = Math.max(60_000, durationMs);
  const lines: Array<{ level: 'info' | 'warn' | 'error'; message: string }> = [
    {
      level: 'info',
      message: `[init] Bootstrapping run "${runName}" on ${device} (seed=${1000 + Math.floor(rng() * 8999)})`,
    },
  ];

  switch (profile) {
    case 'llm_distributed':
      lines.push(
        {
          level: 'info',
          message:
            '[nccl] Initialized NCCL 2.21.5 NVLink + RoCEv2 ring topology (world_size=8, bf16_mixed=true)',
        },
        {
          level: 'info',
          message:
            '[triton] Autotuned FlashAttention-3 fwd/bwd kernels (BLOCK_M=128, BLOCK_N=64, stages=3) in 1.42s',
        },
        {
          level: 'info',
          message: `[step 500] train_loss=${(2.15 + rng() * 0.2).toFixed(4)} | grad_norm=${(0.82 + rng() * 0.25).toFixed(3)} | mfu=${(51.2 + rng() * 6.5).toFixed(1)}%`,
        },
        {
          level: 'info',
          message: `[step 1500] train_loss=${(1.68 + rng() * 0.14).toFixed(4)} | val_ppl=${(6.4 + rng() * 0.9).toFixed(2)} | tok/s=${Math.round(118_000 + rng() * 42_000)}`,
        },
        {
          level: 'warn',
          message:
            '[dataloader] Shard #14 prefetch queue dipped below 15% watermark; pinned host ring buffer expanded to 4 GiB',
        },
        {
          level: 'info',
          message: `[eval] Zero-shot & 5-shot harness finished; persisted safetensors shards + SHA-256 manifest`,
        },
      );
      break;

    case 'rag_eval':
      lines.push(
        {
          level: 'info',
          message:
            '[index] Memory-mapped 42.8M dense + late-interaction passage chunks (HNSW M=32, efConstruction=200)',
        },
        {
          level: 'info',
          message:
            '[retriever] Hybrid reciprocal-rank fusion + sparse block cross-attention active (context_window=131072)',
        },
        {
          level: 'info',
          message: `[bench] HotpotQA + MuSiQue + PopQA batch 1600/3200 | ndcg@10=${(0.81 + rng() * 0.08).toFixed(4)} | p99=${(68 + rng() * 34).toFixed(1)}ms`,
        },
        {
          level: 'warn',
          message:
            '[kv-cache] 3 ultra-long legal documents (>118K tokens) triggered dynamic sliding-sink eviction',
        },
        {
          level: 'info',
          message:
            '[eval] Completed full multi-hop evaluation; exported per-query attribution & calibration report',
        },
      );
      break;

    case 'systems_storage':
      lines.push(
        {
          level: 'info',
          message:
            '[io_uring] Registered 64 fixed DMA buffers (O_DIRECT, SQPOLL, QD=256) on 4x PCIe Gen5 NVMe namespaces',
        },
        {
          level: 'info',
          message:
            '[raft] Partition group #0..#31 elected leader leases; hybrid vector + MVCC WAL replay verified in 312ms',
        },
        {
          level: 'info',
          message: `[workload] Sustained mixed HTAP + ANN probe: qps=${Math.round(48_000 + rng() * 65_000)} | p99_us=${Math.round(820 + rng() * 950)}`,
        },
        {
          level: 'warn',
          message:
            '[compaction] L2->L3 tiered compaction write-amplification peaked at 3.18x during skew burst; throttled bg threads',
        },
        {
          level: 'info',
          message:
            '[jepsen] Linearizability & crash-recovery invariant checker passed 100,000 history operations',
        },
      );
      break;

    case 'clinical_dp':
      lines.push(
        {
          level: 'info',
          message:
            '[irb-audit] Verified de-identified DICOM manifest (VinDr-CXR + CheXpert, 18,000 radiographs, 14 pathologies)',
        },
        {
          level: 'info',
          message:
            '[opacus] Attached Rényi DP accountant (delta=1e-5, max_grad_norm=1.0, Poisson subsampling enabled)',
        },
        {
          level: 'info',
          message: `[epoch 12/24] val_auroc_macro=${(0.875 + rng() * 0.045).toFixed(4)} | radgraph_f1=${(0.69 + rng() * 0.06).toFixed(4)} | ece=${(0.021 + rng() * 0.015).toFixed(4)}`,
        },
        {
          level: 'warn',
          message:
            '[calibration] Rare finding class "Pneumothorax" prevalence < 3.4%; temperature scaling T=1.14 applied on validation split',
        },
        {
          level: 'info',
          message:
            '[privacy] Empirical Membership Inference Attack AUC=0.518 (near random guess); DP budget within target envelope',
        },
      );
      break;

    case 'cuda_oom':
      lines.push(
        {
          level: 'info',
          message:
            '[nccl] Initialized 8x H100 80GB HBM3 process group; activation checkpointing DISABLED for ablation',
        },
        {
          level: 'warn',
          message:
            '[allocator] CUDA caching allocator reserved 76.84 GiB / 79.15 GiB (97.1%); segment fragmentation=19.4%',
        },
        {
          level: 'error',
          message:
            'torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 4.50 GiB on GPU 0 (78.91 GiB already allocated; 184.00 MiB free)',
        },
        {
          level: 'error',
          message:
            '  at flash_attn_varlen_qkvpacked_backward (csrc/flash_attn/flash_api.cpp:614) -> watchdog SIGTERM rank 0..7',
        },
      );
      break;

    case 'nan_divergence':
      lines.push(
        {
          level: 'info',
          message:
            '[optim] Configured aggressive unclipped learning rate warmup; FP8 E4M3fn delayed-scaling amax history=16',
        },
        {
          level: 'warn',
          message:
            '[fp8-amax] Tensor blocks.19.mlp.down_proj overflowed E4M3 max (448.0); dynamic scale underflowed twice in 10 steps',
        },
        {
          level: 'error',
          message:
            '[nan-guard] Non-finite loss (NaN) and grad_norm=inf detected at step 1840; rolling back & aborting trial',
        },
      );
      break;
  }

  if (status === 'running') {
    lines.push({
      level: 'info',
      message:
        '[heartbeat] Worker rank-0 healthy; streaming live step telemetry via Flux Ingestion SDK',
    });
  } else if (status === 'cancelled') {
    lines.push({
      level: 'warn',
      message:
        '[slurm] Preempted by user SIGINT (early stopping triggered after plateau on validation objective)',
    });
  } else if (status === 'completed') {
    lines.push({
      level: 'info',
      message: `[done] Run finalized cleanly in ${(durationMs / 60_000).toFixed(1)} min; summary metrics committed`,
    });
  }

  return lines.map((entry, idx) => ({
    runId,
    seq: idx + 1,
    level: entry.level,
    message: entry.message,
    createdAt: new Date(
      startedAt.getTime() +
        Math.round((spanMs * (idx + 1)) / (lines.length + 1)),
    ),
  }));
}
