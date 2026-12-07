import { TEPO_RAG_RUNS } from './catalog-tepo-runs-rag';
import { TEPO_SYSTEMS_RUNS } from './catalog-tepo-runs-systems';
import type { SpaceSeedPack } from './seed.types';

export const TEPO_SEED_PACK: SpaceSeedPack = {
  targetKind: 'existing_project',
  projectIdentifier: 'TEPO',
  label: 'Project Tepo (Long-Context RAG, KV-Cache & Neural PDEs)',
  protocols: [
    {
      code: 'PROTO-RAG-128K',
      title: '128K Multi-Hop RAG & Sparse Cross-Chunk Evaluation Protocol',
      version: '2.1',
      doi: '10.5281/zenodo.14089211',
      abstract:
        'Standardized evaluation harness for 128K-token retrieval-augmented generation across HotpotQA, MuSiQue, and LongBench-MultiHop with deterministic vLLM/FlashAttention-3 decoding and latency tail telemetry.',
      steps: [
        {
          stepNumber: 1,
          title:
            'Verify corpus shard checksums & memory-map ColBERTv2/BGE-M3 index',
          duration: '12m',
          commandOrAction:
            'python scripts/verify_shards.py --manifest data/multihop_42m.sha256 --mmap',
          expectedOutput: '64/64 Parquet + HNSW shards verified (SHA-256 OK)',
          isVerified: true,
        },
        {
          stepNumber: 2,
          title:
            'Warm up 8x H100 NCCL ring & compile Triton block-sparse kernels',
          duration: '8m',
          commandOrAction:
            'torchrun --nproc_per_node=8 bench/warmup_kernels.py --seq-len 131072 --dtype bf16',
          expectedOutput: 'Triton autotune cache populated; 0 NaN divergences',
          isVerified: true,
        },
        {
          stepNumber: 3,
          title:
            'Execute 3,200-query multi-hop benchmark with strict tail-latency profiling',
          duration: '45m',
          commandOrAction:
            'torchrun --nproc_per_node=8 eval/run_multihop.py --temperature 0.0 --record-ttft',
          expectedOutput:
            'Summary JSON + step curves pushed to Flux Experiments',
          isVerified: true,
        },
      ],
    },
    {
      code: 'PROTO-KV-FP8',
      title: 'Sub-4-Bit & FP8 FlashDecoding KV-Cache Calibration Protocol',
      version: '1.4',
      doi: '10.5281/zenodo.14089405',
      abstract:
        'Calibration and accuracy-retention protocol for per-channel INT4-AWQ and FP8-E4M3 KV-cache compression on 32K–128K decoding workloads.',
      steps: [
        {
          stepNumber: 1,
          title: 'Collect 512-sample WikiText + LongCode activation scales',
          duration: '15m',
          commandOrAction:
            'python quant/calibrate_kv.py --samples 512 --seq-len 32768 --out scales/kv_amax.pt',
          expectedOutput:
            'Per-head K/V smoothing factors saved (max clip err < 0.4%)',
          isVerified: true,
        },
        {
          stepNumber: 2,
          title: 'Run MMLU 5-shot + Needle-in-a-Haystack + throughput sweep',
          duration: '50m',
          commandOrAction:
            'python bench/eval_flash_decoding.py --batch-size 64 --kv-scales scales/kv_amax.pt',
          expectedOutput:
            'MMLU delta <= 0.5 pt vs BF16 baseline; p99 ITL recorded',
          isVerified: true,
        },
      ],
    },
    {
      code: 'PROTO-FNO-3D',
      title: '3D Fourier Neural Operator Turbulence Rollout Verification',
      version: '1.0',
      abstract:
        'Long-horizon rollout stability and kinetic energy spectrum conservation check for 3D Navier-Stokes (Re=10^4) neural PDE solvers.',
      steps: [
        {
          stepNumber: 1,
          title:
            'Validate spectral dealiasing & divergence-free projection on 128^3 grid',
          duration: '20m',
          commandOrAction:
            'pytest tests/pde/test_incompressibility.py --reynolds 10000',
          expectedOutput: 'Max velocity divergence ||div u||_inf < 1e-6',
          isVerified: true,
        },
        {
          stepNumber: 2,
          title:
            'Zero-shot 256^3 super-resolution rollout over T=50 eddy turnovers',
          duration: '1h 10m',
          commandOrAction:
            'torchrun --nproc_per_node=4 train_fno3d.py --eval-superres 256 --horizon 50',
          expectedOutput:
            'Relative L2 error < 0.035; Kolmogorov -5/3 slope preserved',
          isVerified: false,
        },
      ],
    },
  ],
  artifacts: [
    {
      refKey: 'tepo-ds-multihop',
      kind: 'dataset',
      name: 'multihop-128k-corpus-index',
      version: 'v2.4',
      format: 'parquet+hnsw',
      sizeBytes: 68_719_476_736n,
      sha256:
        '8f4b2e91c7d04a13b6e59f2810a47c3d9e1b6f508c2a4d7e19b3c5f7a0d2e411',
      stage: 'production',
      description:
        '42.8M Wikipedia + ArXiv + Legal chunks indexed with BGE-M3 dense + ColBERTv2.',
      metadata: {
        documents: 42_800_000,
        dim: 1024,
        hnswM: 32,
        license: 'CC-BY-SA-4.0',
      },
    },
    {
      refKey: 'tepo-ckpt-rag-base',
      kind: 'checkpoint',
      name: 'qwen2.5-14b-dense-rag-baseline',
      version: 'v1.0',
      format: 'safetensors',
      sizeBytes: 29_420_519_424n,
      sha256:
        '3a19d4c8e2f60715b8c9d0e4f2a617384950b1c2d3e4f5a6b7c8d9e0f1a2b3c4',
      stage: 'production',
      description:
        'BF16 dense cross-attention RAG baseline checkpoint trained on 128K context.',
      metadata: { paramsB: 14.7, dtype: 'bfloat16', contextLen: 131072 },
    },
    {
      refKey: 'tepo-ckpt-rag-sota',
      kind: 'checkpoint',
      name: 'qwen2.5-14b-blocksparse-colbert-sota',
      version: 'v2.3',
      format: 'safetensors',
      sizeBytes: 29_554_737_152n,
      sha256:
        'c7e91a20f4b83d65e1a90c42b7d8f31652e09a4b7c1d8e3f6a5b2c9d0e4f7a12',
      stage: 'production',
      description:
        'Block-sparse top-k landmark attention + hybrid ColBERTv2 SOTA checkpoint.',
      metadata: {
        paramsB: 14.8,
        blockSize: 64,
        landmarkTokens: 8,
        dtype: 'bfloat16',
      },
    },
    {
      refKey: 'tepo-ckpt-kv-int4',
      kind: 'checkpoint',
      name: 'llama3.1-70b-flashdecode-int4-awq',
      version: 'v1.2',
      format: 'safetensors',
      sizeBytes: 41_875_931_136n,
      sha256:
        '51d2e8a49c7b03f61e8a2d5c9b4f7013e6a8c2d5f9b10473c8e2a6d4f0b91e35',
      stage: 'production',
      description:
        'Group-64 INT4-AWQ KV-cache + FP8 weight checkpoint for high-throughput serving.',
      metadata: { kvBits: 4, groupSize: 64, engine: 'TensorRT-LLM 0.15' },
    },
    {
      refKey: 'tepo-ckpt-medusa',
      kind: 'checkpoint',
      name: 'eagle2-draft-tree-head-5step',
      version: 'v1.1',
      format: 'safetensors',
      sizeBytes: 2_684_354_560n,
      sha256:
        '94b0c3e7d1a58f2640c9e3b7a1d5f82064c1e9b3d7a50824f6c2e8a1b5d90374',
      stage: 'staging',
      description:
        'Lightweight 5-head dynamic speculative draft tree trained on ShareGPT + Code.',
      metadata: { treeDepth: 5, treeNodes: 48, draftParamsM: 640 },
    },
    {
      refKey: 'tepo-ds-navier-stokes',
      kind: 'dataset',
      name: 'navier-stokes-3d-re10k-trajectories',
      version: 'v1.0',
      format: 'zarr',
      sizeBytes: 94_489_280_512n,
      sha256:
        '1e7c4a90b2d68f35a1c7e904b2d8f63159a2c4e8b0d6f13795c3e7a1d4b8026f',
      stage: 'production',
      description:
        'Direct Numerical Simulation (DNS) 3D turbulence trajectories at Re=10,000.',
      metadata: {
        resolution: '256x256x256',
        trajectories: 1200,
        timeSteps: 200,
      },
    },
    {
      refKey: 'tepo-nb-pareto',
      kind: 'notebook',
      name: 'rag-128k-latency-vs-ndcg-pareto-analysis',
      version: 'v2.0',
      format: 'ipynb',
      sizeBytes: 4_821_504n,
      sha256:
        '62f8a1c4e9b03d7518a4c6e2f9b10d3752a8c4e6f0b91d3574e2a8c6b0d4f913',
      stage: 'production',
      description:
        'Interactive Pareto frontier & attention sink visualization for IEEE 2026 submission.',
      metadata: { figures: 11, kernel: 'python-3.11-cuda12.4' },
    },
    {
      refKey: 'tepo-out-eval-table',
      kind: 'output',
      name: 'multihop-3200q-predictions-attribution',
      version: 'v2.3',
      format: 'jsonl.zst',
      sizeBytes: 742_391_808n,
      sha256:
        '7b3d9f15a2c84e06b9d1f3a7c5e2084691b7d3f5a9c2e40862d4f8a0c6e1b937',
      stage: 'production',
      description:
        'Per-query multi-hop answers, citation spans, and calibration logits.',
      metadata: {
        queries: 3200,
        datasets: ['HotpotQA', 'MuSiQue', '2WikiMultihopQA'],
      },
    },
    {
      refKey: 'tepo-ckpt-legacy-dpr',
      kind: 'checkpoint',
      name: 'legacy-dpr-roberta-dual-encoder',
      version: 'v0.8',
      format: 'pt',
      sizeBytes: 1_426_063_360n,
      sha256:
        '09a4e2c7b1f83d5602e9a4c7b1d8f35069a2c4e8b1d7f03592c6e8a4d0b1f723',
      stage: 'archived',
      description:
        'Archived 512-token DPR dual encoder superseded by BGE-M3 + ColBERTv2.',
      metadata: { deprecatedReason: 'Context ceiling 512 tokens' },
    },
  ],
  groups: [
    {
      code: 'RAG-01',
      name: 'Sparse Cross-Chunk Attention for 128K Multi-Hop RAG',
      domain: 'ai-ml',
      hypothesis:
        'Replacing dense cross-chunk attention with block-sparse landmark attention (B=64, k=16) preserves >99.2% multi-hop NDCG@10 and Exact Match while cutting prefill VRAM by 42% and p99 TTFT by 2.4x.',
      paperTitleQuery: 'Attention',
      protocolCode: 'PROTO-RAG-128K',
    },
    {
      code: 'KV-02',
      name: 'Sub-4-Bit FlashDecoding KV-Cache Compression',
      domain: 'systems',
      hypothesis:
        'Per-head outlier-smoothed INT4-AWQ KV-cache quantization with FP8 attention accumulation achieves >3.1x batch decoding throughput at 64K context with <0.35 MMLU degradation.',
      paperTitleQuery: 'Flash',
      protocolCode: 'PROTO-KV-FP8',
    },
    {
      code: 'SPEC-03',
      name: 'Dynamic Eagle-2 Tree Speculative Decoding Draft Heads',
      domain: 'ai-ml',
      hypothesis:
        'Context-aware draft tree expansion (depth=5, 48 nodes) conditioned on top-layer hidden states raises mean token acceptance alpha above 0.81 and yields >2.65x lossless wall-clock speedup.',
      paperTitleQuery: 'Speculative',
    },
    {
      code: 'PDE-04',
      name: '3D Fourier Neural Operator Turbulence Solver (Re=10^4)',
      domain: 'ai-ml',
      hypothesis:
        'Factorized spectral convolutions with divergence-free Helmholtz projection reduce 50-step rollout L2 drift by 38% over standard FNO-3D on 256^3 Navier-Stokes grids.',
      paperTitleQuery: 'Fourier',
      protocolCode: 'PROTO-FNO-3D',
    },
    {
      code: 'RING-05',
      name: 'RoCEv2 All-to-All Compute Overlap in 256K Ring Attention',
      domain: 'networks',
      hypothesis:
        'Double-buffered asynchronous P2P KV-block passing over 400GbE RoCEv2 hides >92% of inter-node communication latency up to 256K sequence length across 4x8 H100 nodes.',
      paperTitleQuery: 'Ring',
    },
    {
      code: 'RAG-00',
      name: 'Legacy BM25 + DPR 512-Token Passage Retrieval (Superseded)',
      domain: 'ai-ml',
      hypothesis:
        'Initial sanity baseline using BM25 top-100 lexical candidates reranked by 512-token DPR bi-encoder; archived after migrating to 128K BGE-M3.',
      isTrashed: true,
    },
  ],
  sweeps: [
    {
      refKey: 'tepo-sweep-rag-bayes',
      groupCode: 'RAG-01',
      name: 'Bayesian Block-Sparse Top-K × Reranker Temperature Sweep',
      method: 'bayesian',
      objectiveKey: 'ndcg_at_10',
      objectiveDirection: 'maximize',
      trialGenerator: {
        count: 10,
        namePrefix: 'bayes-rag128k-trial',
        device: '8x NVIDIA H100 80GB SXM5',
        gitBranch: 'sweep/rag-block-sparse-bo',
        baseDurationMs: 2_640_000,
        baseParams: {
          backbone: 'Qwen2.5-14B',
          retriever: 'colbertv2+bge-m3',
          context_len: 131072,
          chunk_overlap: 64,
        },
        paramGrid: {
          top_k_chunks: [8, 12, 16, 24, 32],
          sparse_block_size: [32, 64, 128],
          reranker_temp: [0.03, 0.05, 0.07, 0.1, 0.15],
          landmark_tokens: [4, 8, 12],
        },
        baseObjective: 0.842,
        paramWeights: {
          top_k_chunks: 0.0014,
          sparse_block_size: -0.00018,
          reranker_temp: -0.19,
          landmark_tokens: 0.0028,
        },
        secondaryMetrics: {
          exact_match: { base: 0.712, slopeOnObjective: 0.85 },
          val_loss: { base: 1.08, slopeOnObjective: -2.4 },
          p99_latency_ms: { base: 64.0, slopeOnObjective: 110.0 },
          vram_gb: { base: 42.5, slopeOnObjective: 28.0 },
        },
        curveSteps: 280,
        logProfile: 'rag_eval',
        inputArtifactRefKey: 'tepo-ds-multihop',
        startedHoursAgoBase: 190,
      },
    },
    {
      refKey: 'tepo-sweep-kv-grid',
      groupCode: 'KV-02',
      name: 'Grid KV Bit-Width × Quantization Group Size Sweep',
      method: 'grid',
      objectiveKey: 'throughput_tok_s',
      objectiveDirection: 'maximize',
      trialGenerator: {
        count: 9,
        namePrefix: 'grid-flashdecode-kv',
        device: '4x NVIDIA H100 80GB SXM5',
        gitBranch: 'sweep/kv-quant-grid',
        baseDurationMs: 1_920_000,
        baseParams: {
          backbone: 'LLaMA-3.1-70B',
          batch_size: 64,
          seq_len: 65536,
          outlier_fp16_pct: 0.01,
        },
        paramGrid: {
          kv_bits: [3, 4, 8],
          group_size: [32, 64, 128],
          smooth_alpha: [0.35, 0.5, 0.65],
        },
        baseObjective: 5980,
        paramWeights: {
          kv_bits: -465,
          group_size: 7.4,
          smooth_alpha: 210,
        },
        secondaryMetrics: {
          mmlu_5shot: { base: 0.818, slopeOnObjective: -0.000014 },
          p99_latency_ms: { base: 48.0, slopeOnObjective: -0.0052 },
          kv_mem_gb: { base: 38.0, slopeOnObjective: -0.0048 },
        },
        curveSteps: 240,
        logProfile: 'llm_distributed',
        startedHoursAgoBase: 145,
      },
    },
  ],
  runs: [...TEPO_RAG_RUNS, ...TEPO_SYSTEMS_RUNS],
  tokens: [
    {
      name: 'tepo-h100-cluster-slurm-runner',
      lastUsedMinutesAgo: 4,
      expiresInDays: 90,
    },
    {
      name: 'tepo-ci-nightly-rag-regression',
      lastUsedMinutesAgo: 185,
      expiresInDays: 180,
    },
    {
      name: 'deprecated-a100-devbox-key',
      lastUsedMinutesAgo: 14_400,
      revokedDaysAgo: 9,
    },
  ],
};
