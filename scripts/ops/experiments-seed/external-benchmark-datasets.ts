// ============================================================================
// Structured Experiment-Management Benchmark Datasets & Platform Environments
// Suites modeled on LCBench (OpenML-CC18), NAS-Bench-201, and GSM8K LoRA Bench
// ============================================================================

export interface ExternalPlatformSpec {
  readonly id: 'google_colab' | 'kaggle' | 'slurm_hpc';
  readonly deviceOverride: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface BenchmarkCurveProfile {
  readonly steps: number;
  readonly metricKeys: readonly string[];
  readonly targets: Readonly<Record<string, number>>;
  readonly initials: Readonly<Record<string, number>>;
}

export interface BenchmarkRunJob {
  readonly name: string;
  readonly isBaseline?: boolean;
  readonly isSota?: boolean;
  readonly tags: readonly string[];
  readonly hyperparameters: Readonly<Record<string, number | string | boolean>>;
  readonly summaryMetrics: Readonly<Record<string, number>>;
  readonly curves: BenchmarkCurveProfile;
  readonly logs: readonly string[];
  readonly artifactCsv?: {
    readonly filename: string;
    readonly content: string;
  };
  readonly includeDiagnostics?: boolean;
}

export interface BenchmarkSuiteSpec {
  readonly groupCode: string;
  readonly groupName: string;
  readonly domain: string;
  readonly benchmarkName: string;
  readonly hypothesis: string;
  readonly platform: ExternalPlatformSpec;
  readonly sweep?: {
    readonly name: string;
    readonly method: 'bayesian' | 'random' | 'grid';
    readonly objectiveKey: string;
    readonly objectiveDirection: 'maximize' | 'minimize';
    readonly maxTrials: number;
    readonly trialCount: number;
    readonly searchSpace: readonly {
      readonly key: string;
      readonly type: 'float' | 'int';
      readonly min: number;
      readonly max: number;
      readonly logScale?: boolean;
    }[];
  };
  readonly runs: readonly BenchmarkRunJob[];
}

export const EXTERNAL_BENCHMARK_SUITES: readonly BenchmarkSuiteSpec[] = [
  {
    groupCode: 'LCBENCH-CC18',
    groupName: 'LCBench-OpenML-CC18 Tabular Funnel-MLP HPO',
    domain: 'ai-ml',
    benchmarkName: 'LCBench-OpenML-189906',
    hypothesis:
      'Cosine-annealed 4-layer Funnel-MLP (max_units=512, wd=3e-4) achieves >0.918 balanced accuracy on OpenML-189906 while maintaining lower cross-entropy than 2-layer baselines under ASHA pruning.',
    platform: {
      id: 'google_colab',
      deviceOverride: 'NVIDIA A100-SXM4-40GB (Google Colab)',
      env: {
        FLUX_SIMULATED_PLATFORM: 'google_colab',
        COLAB_RELEASE_TAG: 'release-colab-20261208-pro',
        COLAB_NOTEBOOK_NAME: 'lcbench_openml_189906_colab.ipynb',
        COLAB_GPU: '1',
      },
    },
    sweep: {
      name: 'LCBench Funnel-MLP ASHA+TPE Sweep',
      method: 'bayesian',
      objectiveKey: 'val_balanced_acc',
      objectiveDirection: 'maximize',
      maxTrials: 12,
      trialCount: 4,
      searchSpace: [
        { key: 'lr', type: 'float', min: 1e-4, max: 1e-2, logScale: true },
        { key: 'max_units', type: 'int', min: 64, max: 512 },
      ],
    },
    runs: [
      {
        name: 'lcbench-mlp2-base-s42',
        isBaseline: true,
        tags: ['google-colab', 'lcbench', 'baseline'],
        hyperparameters: {
          num_layers: 2,
          max_units: 128,
          lr: 0.001,
          weight_decay: 1e-4,
          dropout: 0.1,
          seed: 42,
        },
        summaryMetrics: {
          val_balanced_acc: 0.8612,
          val_cross_entropy: 0.412,
          epoch_time_ms: 142.0,
        },
        curves: {
          steps: 36,
          metricKeys: ['val_balanced_acc', 'val_cross_entropy', 'train_loss'],
          initials: {
            val_balanced_acc: 0.51,
            val_cross_entropy: 1.48,
            train_loss: 1.41,
          },
          targets: {
            val_balanced_acc: 0.8612,
            val_cross_entropy: 0.412,
            train_loss: 0.348,
          },
        },
        logs: [
          '[Colab] Mounted OpenML-CC18 task_id=189906 (45,211 samples, 32 numerical features)',
          '[Epoch 36/36] Completed val_balanced_acc=0.8612 val_cross_entropy=0.4120',
        ],
      },
      {
        name: 'lcbench-funnel4-opt-s42',
        isSota: true,
        tags: ['google-colab', 'lcbench', 'funnel-mlp'],
        hyperparameters: {
          num_layers: 4,
          max_units: 512,
          lr: 0.0005,
          weight_decay: 3e-4,
          dropout: 0.15,
          seed: 42,
        },
        summaryMetrics: {
          val_balanced_acc: 0.9214,
          val_cross_entropy: 0.241,
          epoch_time_ms: 196.4,
        },
        curves: {
          steps: 36,
          metricKeys: ['val_balanced_acc', 'val_cross_entropy', 'train_loss'],
          initials: {
            val_balanced_acc: 0.53,
            val_cross_entropy: 1.42,
            train_loss: 1.36,
          },
          targets: {
            val_balanced_acc: 0.9214,
            val_cross_entropy: 0.241,
            train_loss: 0.192,
          },
        },
        logs: [
          '[Colab] Runtime release-colab-20261208-pro · NVIDIA A100-SXM4-40GB',
          '[Epoch 36/36] Completed val_balanced_acc=0.9214 val_cross_entropy=0.2410',
        ],
      },
      {
        name: 'lcbench-funnel4-opt-s100',
        tags: ['google-colab', 'lcbench', 'funnel-mlp'],
        hyperparameters: {
          num_layers: 4,
          max_units: 512,
          lr: 0.0005,
          weight_decay: 3e-4,
          dropout: 0.15,
          seed: 100,
        },
        summaryMetrics: {
          val_balanced_acc: 0.9188,
          val_cross_entropy: 0.249,
          epoch_time_ms: 197.1,
        },
        curves: {
          steps: 36,
          metricKeys: ['val_balanced_acc', 'val_cross_entropy', 'train_loss'],
          initials: {
            val_balanced_acc: 0.52,
            val_cross_entropy: 1.44,
            train_loss: 1.37,
          },
          targets: {
            val_balanced_acc: 0.9188,
            val_cross_entropy: 0.249,
            train_loss: 0.198,
          },
        },
        logs: ['[Colab] Seed 100 completed val_balanced_acc=0.9188'],
      },
      {
        name: 'lcbench-funnel4-opt-s2026',
        tags: ['google-colab', 'lcbench', 'funnel-mlp'],
        hyperparameters: {
          num_layers: 4,
          max_units: 512,
          lr: 0.0005,
          weight_decay: 3e-4,
          dropout: 0.15,
          seed: 2026,
        },
        summaryMetrics: {
          val_balanced_acc: 0.9241,
          val_cross_entropy: 0.236,
          epoch_time_ms: 195.8,
        },
        curves: {
          steps: 36,
          metricKeys: ['val_balanced_acc', 'val_cross_entropy', 'train_loss'],
          initials: {
            val_balanced_acc: 0.54,
            val_cross_entropy: 1.41,
            train_loss: 1.34,
          },
          targets: {
            val_balanced_acc: 0.9241,
            val_cross_entropy: 0.236,
            train_loss: 0.189,
          },
        },
        logs: ['[Colab] Seed 2026 completed val_balanced_acc=0.9241'],
      },
    ],
  },
  {
    groupCode: 'NAS201-C100',
    groupName: 'NAS-Bench-201-CIFAR100 Cell Topology Pareto Search',
    domain: 'ai-ml',
    benchmarkName: 'NAS-Bench-201-CIFAR100',
    hypothesis:
      'Replacing 1x1 convolutions with nor_conv_3x3 + skip_connect in DARTS/NAS-Bench-201 edges raises CIFAR-100 top-1 accuracy from 66.2% (baseline cell) to 73.5% under <0.16 GFLOPs.',
    platform: {
      id: 'kaggle',
      deviceOverride: '2x NVIDIA Tesla T4 16GB (Kaggle Kernel)',
      env: {
        FLUX_SIMULATED_PLATFORM: 'kaggle',
        KAGGLE_KERNEL_RUN_TYPE: 'Batch',
        KAGGLE_KERNEL_SLUG: 'flux-lab/nasbench201-cifar100-pareto',
        WORLD_SIZE: '2',
        RANK: '0',
        FLUX_DDP_GROUP: 'kaggle-t4-ddp',
      },
    },
    runs: [
      {
        name: 'nas201-conv1x1-cell-s42',
        isBaseline: true,
        tags: ['kaggle', 'nas-bench-201', 'baseline'],
        hyperparameters: {
          op_0_1: 'nor_conv_1x1',
          op_0_2: 'avg_pool_3x3',
          op_1_2: 'nor_conv_1x1',
          flops_g: 0.098,
          params_mb: 0.72,
          seed: 42,
        },
        summaryMetrics: {
          val_top1_acc: 0.6624,
          val_loss: 1.248,
          p95_latency_ms: 8.9,
        },
        curves: {
          steps: 36,
          metricKeys: ['val_top1_acc', 'val_loss'],
          initials: { val_top1_acc: 0.14, val_loss: 3.12 },
          targets: { val_top1_acc: 0.6624, val_loss: 1.248 },
        },
        logs: ['[Kaggle] Executed 2x T4 DDP batch kernel; val_top1_acc=0.6624'],
      },
      {
        name: 'nas201-conv3x3-skip-s42',
        isSota: true,
        tags: ['kaggle', 'nas-bench-201', 'pareto-optimal'],
        hyperparameters: {
          op_0_1: 'nor_conv_3x3',
          op_0_2: 'skip_connect',
          op_1_2: 'nor_conv_3x3',
          flops_g: 0.153,
          params_mb: 1.07,
          seed: 42,
        },
        summaryMetrics: {
          val_top1_acc: 0.7352,
          val_loss: 0.964,
          p95_latency_ms: 10.4,
        },
        curves: {
          steps: 36,
          metricKeys: ['val_top1_acc', 'val_loss'],
          initials: { val_top1_acc: 0.16, val_loss: 3.05 },
          targets: { val_top1_acc: 0.7352, val_loss: 0.964 },
        },
        logs: [
          '[Kaggle] Pareto genotype converged: nor_conv_3x3 + skip_connect (0.7352)',
        ],
        artifactCsv: {
          filename: 'nasbench201_pareto_summary.csv',
          content: [
            'genotype,flops_g,params_mb,cifar100_top1,p95_latency_ms',
            'conv1x1+avgpool,0.098,0.72,0.6624,8.90',
            'conv3x3+skip,0.153,1.07,0.7352,10.40',
            'conv3x3+conv1x1,0.181,1.29,0.7290,12.15',
          ].join('\n'),
        },
      },
      {
        name: 'nas201-conv3x3-skip-s100',
        tags: ['kaggle', 'nas-bench-201', 'pareto-optimal'],
        hyperparameters: {
          op_0_1: 'nor_conv_3x3',
          op_0_2: 'skip_connect',
          op_1_2: 'nor_conv_3x3',
          flops_g: 0.153,
          params_mb: 1.07,
          seed: 100,
        },
        summaryMetrics: {
          val_top1_acc: 0.7318,
          val_loss: 0.978,
          p95_latency_ms: 10.5,
        },
        curves: {
          steps: 36,
          metricKeys: ['val_top1_acc', 'val_loss'],
          initials: { val_top1_acc: 0.15, val_loss: 3.08 },
          targets: { val_top1_acc: 0.7318, val_loss: 0.978 },
        },
        logs: ['[Kaggle] Seed 100 val_top1_acc=0.7318'],
      },
    ],
  },
  {
    groupCode: 'LORA-GSM8K',
    groupName: 'LoRA-LLM-Bench-GSM8K Distributed Adapter Telemetry',
    domain: 'ai-ml',
    benchmarkName: 'GSM8K-ChainOfThought',
    hypothesis:
      'DoRA (rank=32) matches 16-bit Full Fine-Tuning Exact Match (82.4% vs 81.6%) on GSM8K while reducing 4x H100 peak VRAM by 54% (31.4 GB vs 68.2 GB).',
    platform: {
      id: 'slurm_hpc',
      deviceOverride: '4x NVIDIA H100 80GB HBM3 (Slurm)',
      env: {
        FLUX_SIMULATED_PLATFORM: 'slurm_hpc',
        SLURM_JOB_ID: '884219',
        SLURM_JOB_PARTITION: 'gpu-h100',
        SLURM_NODELIST: 'hgx-h100-04',
        SLURM_NTASKS: '4',
        SLURM_PROCID: '0',
        FLUX_DDP_GROUP: 'slurm-hgx-884219',
      },
    },
    runs: [
      {
        name: 'gsm8k-bf16-fullft-s42',
        isBaseline: true,
        tags: ['slurm-hpc', 'gsm8k', 'full-ft'],
        hyperparameters: {
          adapter: 'full_bf16',
          lora_rank: 0,
          lr: 2e-5,
          seq_len: 2048,
          seed: 42,
        },
        summaryMetrics: {
          gsm8k_em: 0.816,
          eval_ppl: 3.42,
          peak_vram_gb: 68.2,
          tok_per_sec: 4120,
        },
        curves: {
          steps: 36,
          metricKeys: ['gsm8k_em', 'eval_ppl', 'train_loss'],
          initials: { gsm8k_em: 0.38, eval_ppl: 7.9, train_loss: 2.05 },
          targets: { gsm8k_em: 0.816, eval_ppl: 3.42, train_loss: 0.64 },
        },
        logs: [
          '[Slurm #884219] BF16 Full-FT converged: gsm8k_em=0.816 peak_vram_gb=68.2',
        ],
      },
      {
        name: 'gsm8k-qlora-nf4-r16-s42',
        tags: ['slurm-hpc', 'gsm8k', 'qlora'],
        hyperparameters: {
          adapter: 'qlora_nf4',
          lora_rank: 16,
          lr: 1.5e-4,
          seq_len: 2048,
          seed: 42,
        },
        summaryMetrics: {
          gsm8k_em: 0.798,
          eval_ppl: 3.68,
          peak_vram_gb: 22.8,
          tok_per_sec: 5340,
        },
        curves: {
          steps: 36,
          metricKeys: ['gsm8k_em', 'eval_ppl', 'train_loss'],
          initials: { gsm8k_em: 0.36, eval_ppl: 8.1, train_loss: 2.12 },
          targets: { gsm8k_em: 0.798, eval_ppl: 3.68, train_loss: 0.72 },
        },
        logs: [
          '[Slurm #884219] QLoRA NF4 r=16 finished: gsm8k_em=0.798 peak_vram_gb=22.8',
        ],
      },
      {
        name: 'gsm8k-dora-r32-s42',
        isSota: true,
        tags: ['slurm-hpc', 'gsm8k', 'dora-sota'],
        hyperparameters: {
          adapter: 'dora_bf16',
          lora_rank: 32,
          lr: 1e-4,
          seq_len: 2048,
          seed: 42,
        },
        summaryMetrics: {
          gsm8k_em: 0.824,
          eval_ppl: 3.31,
          peak_vram_gb: 31.4,
          tok_per_sec: 4980,
        },
        curves: {
          steps: 36,
          metricKeys: ['gsm8k_em', 'eval_ppl', 'train_loss'],
          initials: { gsm8k_em: 0.4, eval_ppl: 7.6, train_loss: 1.98 },
          targets: { gsm8k_em: 0.824, eval_ppl: 3.31, train_loss: 0.59 },
        },
        logs: [
          '[Slurm #884219] DoRA r=32 SOTA achieved: gsm8k_em=0.824 peak_vram_gb=31.4 (-54% VRAM)',
        ],
        includeDiagnostics: true,
      },
    ],
  },
];
