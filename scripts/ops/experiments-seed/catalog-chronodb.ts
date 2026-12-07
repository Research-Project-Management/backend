import { ProjectPriority, WorkItemPriority } from '@prisma/client';
import type { SpaceSeedPack } from './seed.types';

const SYSTEMS_SEEDS = [
  { seed: 42, jitterPct: 0, commitSuffix: 'd1', isStarred: true },
  { seed: 1337, jitterPct: 0.0041, commitSuffix: 'd2' },
  { seed: 2026, jitterPct: -0.0036, commitSuffix: 'd3' },
] as const;

export const CHRONODB_SEED_PACK: SpaceSeedPack = {
  targetKind: 'new_project',
  projectIdentifier: 'CHDB',
  label: 'Project ChronoDB-HTAP (NVMe-oF Hybrid Vector + Transactional Engine)',
  newProject: {
    name: 'ChronoDB-HTAP',
    identifier: 'CHDB',
    institution: 'Distributed Systems & Storage Architecture Lab',
    description:
      'PCIe Gen5 NVMe-oF storage engine unifying snapshot-isolated MVCC transactions with billion-scale DiskANN filtered vector search over io_uring and Raft.',
    priority: ProjectPriority.urgent,
    collectionName: 'Storage Engines, NVMe io_uring & Vector Indexing',
    papers: [
      {
        title:
          'DiskANN: Fast Accurate Billion-point Nearest Neighbor Search on a Single Node',
        abstract:
          'Introduces Vamana graph indexing and compressed PQ in-RAM routing to achieve <5ms 95%-recall search on 1B vectors stored on NVMe SSDs.',
        year: 2019,
        pub: 'Advances in Neural Information Processing Systems (NeurIPS)',
        doi: '10.5555/3454287.3455520',
        key: 'subramanya2019diskann',
        authors: [
          'Suhas Jayaram Subramanya',
          'Devvrit',
          'Rohan Kadekodi',
          'Ravishankar Krishnaswamy',
          'Harsha Vardhan Simhadri',
        ],
      },
      {
        title:
          'Efficient and Robust Approximate Nearest Neighbor Search Using Hierarchical Navigable Small World Graphs (HNSW)',
        abstract:
          'Multi-layer proximity graph index providing logarithmic complexity scaling on high-dimensional embeddings.',
        year: 2018,
        pub: 'IEEE Transactions on Pattern Analysis and Machine Intelligence (TPAMI)',
        doi: '10.1109/TPAMI.2018.2889473',
        key: 'malkov2018hnsw',
        authors: ['Yu A. Malkov', 'D. A. Yashunin'],
      },
      {
        title: 'In Search of an Understandable Consensus Algorithm (Raft)',
        abstract:
          'Decomposes replicated state machine consensus into leader election, log replication, and safety invariants.',
        year: 2014,
        pub: 'USENIX Annual Technical Conference (ATC)',
        doi: '10.5555/2643634.2643666',
        key: 'ongaro2014raft',
        authors: ['Diego Ongaro', 'John Ousterhout'],
      },
    ],
    workItems: [
      {
        seq: 1,
        stateGroup: 'completed',
        priority: WorkItemPriority.urgent,
        title:
          'Implement registered DMA buffer pool over Linux io_uring SQPOLL + IOPOLL',
        content:
          'Eliminate kernel-user page copies during 4KiB random Vamana graph node fetches.',
      },
      {
        seq: 2,
        stateGroup: 'started',
        priority: WorkItemPriority.urgent,
        title:
          'Benchmark Filtered DiskANN + PQ-64 against in-RAM HNSW on 100M Cohere-1024 vectors',
        content:
          'Measure recall@10, QPS, p99 tail latency, and DRAM footprint under 5%–50% MVCC predicate selectivity.',
      },
      {
        seq: 3,
        stateGroup: 'started',
        priority: WorkItemPriority.high,
        title:
          'Run Jepsen network-partition & NVMe power-loss linearizability nemesis suite',
        content:
          'Verify Raft leader lease handoff and group-commit WAL torn-write recovery.',
      },
      {
        seq: 4,
        stateGroup: 'unstarted',
        priority: WorkItemPriority.medium,
        title:
          'Integrate learned Ribbon/Bloom filters into L1–L3 LSM compaction tiers',
        content:
          'Target <1.8x read amplification on Zipfian point-lookup + vector hybrid queries.',
      },
    ],
  },
  protocols: [
    {
      code: 'PROTO-YCSB-ANN',
      title: '100M Cohere-1024 Hybrid MVCC + Filtered ANN Benchmark Protocol',
      version: '1.5',
      doi: '10.5281/zenodo.14115900',
      abstract:
        'Reproducible storage benchmark running concurrent YCSB-A transactional updates (20% writes) alongside filtered top-10 vector queries on cgroup-isolated DRAM (64 GiB cap) and 4x PCIe Gen5 NVMe RAID-0.',
      steps: [
        {
          stepNumber: 1,
          title:
            'Precondition NVMe namespaces to steady-state WAF & drop OS page cache',
          duration: '25m',
          commandOrAction:
            'sudo fio bench/nvme_precond.fio && echo 3 | sudo tee /proc/sys/vm/drop_caches',
          expectedOutput:
            'Steady-state 4KiB randread IOPS stabilized within +/-2%',
          isVerified: true,
        },
        {
          stepNumber: 2,
          title:
            'Execute 60-minute closed-loop + open-loop Poisson arrival QPS sweep under 64 GiB cgroup',
          duration: '1h 00m',
          commandOrAction:
            'systemd-run --scope -p MemoryMax=64G ./build/chronodb_bench --dataset cohere100m --duration 3600',
          expectedOutput:
            'HDRHistogram p50/p95/p99/p99.9 latencies + recall@10 verified against ground truth',
          isVerified: true,
        },
      ],
    },
    {
      code: 'PROTO-JEPSEN-RAFT',
      title: 'Deterministic Simulation & Jepsen Nemesis Fault-Injection Suite',
      version: '1.1',
      abstract:
        'Chaos testing protocol injecting asymmetric network partitions, clock skew (+/-350ms), and NVMe FUA flush stalls across 5-node Raft clusters.',
      steps: [
        {
          stepNumber: 1,
          title:
            'Run 5,000 deterministic simulation seeds + 200 live Jepsen nemesis schedules',
          duration: '40m',
          commandOrAction:
            'cargo test --release -p chronodb-sim -- --seeds 5000 && lein run test-all',
          expectedOutput:
            'Knossos/Elle strict-serializable checker: 0 anomalies',
          isVerified: true,
        },
      ],
    },
  ],
  artifacts: [
    {
      refKey: 'chdb-ds-cohere100m',
      kind: 'dataset',
      name: 'cohere-wiki-100m-1024d-mvcc-trace',
      version: 'v1.0',
      format: 'fbin+parquet',
      sizeBytes: 419_833_020_416n,
      sha256:
        'a1c4e9f0b73d6519a4c2e8f0b7d31658e2a4c9b1d7f03652c8e4a6d0b91f1001',
      stage: 'production',
      description:
        '100M 1024-d float32 embeddings + timestamped tenant/category filter predicates + exact ground-truth top-100.',
      metadata: { vectors: 100_000_000, dim: 1024, metric: 'cosine' },
    },
    {
      refKey: 'chdb-ckpt-vamana-pq64',
      kind: 'checkpoint',
      name: 'chronodb-vamana-r64-pq64-ssd-index',
      version: 'v2.0',
      format: 'cdb-idx',
      sizeBytes: 78_383_153_152n,
      sha256:
        'b2d5f0a1c83e7620b5d3f9a1c8e42769f3b5d0c2e8f14763d9f5b7e1c0a21002',
      stage: 'production',
      description:
        '4KiB sector-aligned Vamana SSD graph + 64-subspace Product Quantization routing table (7.8 GB DRAM).',
      metadata: { degreeR: 64, alpha: 1.2, pqBytes: 64, dramGb: 7.8 },
    },
    {
      refKey: 'chdb-out-hdrhist',
      kind: 'output',
      name: 'nvme-gen5-iouring-hdrhistogram-traces',
      version: 'v2.0',
      format: 'parquet',
      sizeBytes: 314_572_800n,
      sha256:
        'c3e6a1b2d94f8731c6e4a0b2d9f53870a4c6e1d3f9a25874e0a6c8f2d1b31003',
      stage: 'production',
      description:
        'Per-microsecond latency histograms, NVMe queue-depth telemetry, and WAF counters.',
      metadata: { nvmeDrives: '4x Micron 9550 PRO Gen5', kernel: 'Linux 6.11' },
    },
  ],
  groups: [
    {
      code: 'VEC-01',
      name: 'Filtered DiskANN + PQ-64 vs. HNSW on 100M Vectors',
      domain: 'databases',
      hypothesis:
        'Co-locating inline MVCC visibility bitmaps inside 4KiB sector-aligned Vamana SSD pages achieves >0.965 recall@10 at <2.2ms p99 latency while cutting DRAM footprint from 428 GB (HNSW) down to <12 GB.',
      paperTitleQuery: 'DiskANN',
      protocolCode: 'PROTO-YCSB-ANN',
    },
    {
      code: 'WAL-02',
      name: 'Zero-Copy io_uring SQPOLL Group-Commit NVMe WAL',
      domain: 'systems',
      hypothesis:
        'Registered DMA buffers + adaptive 80us group-commit coalescing over io_uring SQPOLL+IOPOLL saturates PCIe Gen5 NVMe at >420K ACID tx/s with sub-450us p99 commit latency.',
      protocolCode: 'PROTO-YCSB-ANN',
    },
    {
      code: 'JEPSEN-04',
      name: 'Deterministic Simulation & Jepsen Linearizability Nemesis Suite',
      domain: 'software-eng',
      hypothesis:
        'Monotonic hardware-clock-independent quorum read leases eliminate stale-leader split-brain reads under +/-350ms NTP skew and asymmetric packet drop.',
      paperTitleQuery: 'Raft',
      protocolCode: 'PROTO-JEPSEN-RAFT',
    },
  ],
  sweeps: [
    {
      refKey: 'chdb-sweep-beam-pq',
      groupCode: 'VEC-01',
      name: 'Grid Beam Width (L_search) × PQ Subspaces Recall-Latency Sweep',
      method: 'grid',
      objectiveKey: 'qps',
      objectiveDirection: 'maximize',
      trialGenerator: {
        count: 9,
        namePrefix: 'grid-vamana-beam-pq',
        device: '2x EPYC 9654 + 4x Gen5 NVMe (64GB cgroup)',
        gitBranch: 'sweep/vamana-beam-pq',
        baseDurationMs: 3_600_000,
        baseParams: {
          index_type: 'Filtered-Vamana-SSD',
          degree_r: 64,
          io_engine: 'io_uring_iopoll',
        },
        paramGrid: {
          beam_width_l: [48, 96, 144],
          pq_bytes: [64, 96, 128],
          io_pipeline_width: [4, 8],
        },
        baseObjective: 54_200,
        paramWeights: {
          beam_width_l: -245,
          pq_bytes: -110,
          io_pipeline_width: 1_850,
        },
        secondaryMetrics: {
          recall_at_10: { base: 0.992, slopeOnObjective: -0.0000014 },
          p99_latency_ms: { base: 4.1, slopeOnObjective: -0.000048 },
          dram_gb: { base: 14.5, slopeOnObjective: -0.00008 },
        },
        curveSteps: 250,
        logProfile: 'systems_storage',
        inputArtifactRefKey: 'chdb-ds-cohere100m',
        startedHoursAgoBase: 180,
      },
    },
    {
      refKey: 'chdb-sweep-wal-uring',
      groupCode: 'WAL-02',
      name: 'Manual io_uring Queue Depth × Group-Commit Window Tuning',
      method: 'manual',
      objectiveKey: 'tps',
      objectiveDirection: 'maximize',
      trialGenerator: {
        count: 12,
        namePrefix: 'uring-wal-tune',
        device: '2x EPYC 9654 + 4x Gen5 NVMe',
        gitBranch: 'sweep/uring-wal-coalesce',
        baseDurationMs: 1_800_000,
        baseParams: { io_backend: 'io_uring_sqpoll_iopoll', direct_io: true },
        paramGrid: {
          ring_qd: [64, 128, 256, 512],
          group_commit_us: [25, 50, 80, 150],
          nvme_namespaces: [2, 4],
        },
        baseObjective: 368_000,
        paramWeights: {
          ring_qd: 195,
          group_commit_us: 340,
          nvme_namespaces: 28_000,
        },
        secondaryMetrics: {
          p99_latency_ms: { base: 0.58, slopeOnObjective: -0.0000018 },
          cpu_util_pct: { base: 46.0, slopeOnObjective: 0.00004 },
        },
        curveSteps: 240,
        logProfile: 'systems_storage',
        startedHoursAgoBase: 110,
      },
    },
  ],
  runs: [
    {
      refKey: 'chdb-vec-hnsw-mmap-base',
      groupCode: 'VEC-01',
      protocolCode: 'PROTO-YCSB-ANN',
      name: 'hnsw-m32-mmap-pagecache-thrash-baseline',
      status: 'completed',
      device: '2x EPYC 9654 + 4x Gen5 NVMe (64GB cgroup)',
      gitBranch: 'main',
      gitCommit: '12f8a4c9e03b',
      durationMs: 3_600_000,
      hyperparameters: {
        index_type: 'HNSW-mmap',
        beam_width_l: 96,
        pq_bytes: 0,
        inline_mvcc_bitmap: false,
        io_pipeline_width: 4,
      },
      summaryMetrics: {
        recall_at_10: 0.9584,
        qps: 6_840,
        p99_latency_ms: 19.8,
        dram_gb: 63.8,
      },
      notes:
        'Memory-mapped HNSW under 64 GiB DRAM cap suffers severe OS page-fault thrashing (19.8ms p99, 6.8K QPS).',
      isBaseline: true,
      isStarred: true,
      startedHoursAgo: 215,
      authorSlot: 'owner',
      seedReplicas: SYSTEMS_SEEDS,
      curves: [
        {
          key: 'qps',
          kind: 'throughput_sat',
          start: 2100,
          target: 6840,
          noise: 180,
          steps: 320,
        },
        {
          key: 'p99_latency_ms',
          kind: 'latency_tail',
          start: 42.0,
          target: 19.8,
          noise: 1.4,
          steps: 320,
        },
      ],
      logProfile: 'systems_storage',
      artifactLinks: [{ artifactRefKey: 'chdb-ds-cohere100m', role: 'input' }],
      workItemQuery: 'Benchmark Filtered DiskANN',
    },
    {
      refKey: 'chdb-vec-diskann-postfilter',
      groupCode: 'VEC-01',
      protocolCode: 'PROTO-YCSB-ANN',
      name: 'vamana-pq64-naive-postfilter',
      status: 'completed',
      device: '2x EPYC 9654 + 4x Gen5 NVMe (64GB cgroup)',
      gitBranch: 'feat/vamana-ssd',
      gitCommit: '58c2e1a9d40f',
      durationMs: 3_600_000,
      hyperparameters: {
        index_type: 'Vamana-SSD',
        beam_width_l: 96,
        pq_bytes: 64,
        inline_mvcc_bitmap: false,
        io_pipeline_width: 8,
        seed: 42,
      },
      summaryMetrics: {
        recall_at_10: 0.8912,
        qps: 38_400,
        p99_latency_ms: 2.95,
        dram_gb: 9.4,
      },
      notes:
        'Pareto fast point: 5.6x QPS over mmap-HNSW in 9.4 GB RAM, but naive post-filtering drops recall@10 to 0.891 under selective MVCC predicates.',
      startedHoursAgo: 168,
      authorSlot: 'fellow',
      curves: [
        {
          key: 'qps',
          kind: 'throughput_sat',
          start: 12_000,
          target: 38_400,
          noise: 620,
          steps: 280,
        },
      ],
      logProfile: 'systems_storage',
    },
    {
      refKey: 'chdb-vec-inline-mvcc-sota',
      groupCode: 'VEC-01',
      protocolCode: 'PROTO-YCSB-ANN',
      name: 'vamana-pq64-inline-mvcc-4k-iouring-sota',
      status: 'completed',
      device: '2x EPYC 9654 + 4x Gen5 NVMe (64GB cgroup)',
      gitBranch: 'release/chronodb-v2',
      gitCommit: 'e91a4c82b73d',
      durationMs: 3_600_000,
      hyperparameters: {
        index_type: 'Filtered-Vamana-SSD',
        beam_width_l: 96,
        pq_bytes: 64,
        inline_mvcc_bitmap: true,
        io_pipeline_width: 8,
      },
      summaryMetrics: {
        recall_at_10: 0.9718,
        qps: 46_920,
        p99_latency_ms: 1.84,
        dram_gb: 10.6,
      },
      notes:
        'SOTA across 3 seeds: 6.86x higher QPS (46.9K), 10.7x lower p99 tail latency (1.84ms), and 6x smaller RAM footprint than HNSW-mmap while reaching 97.18% filtered recall@10!',
      isSota: true,
      isStarred: true,
      startedHoursAgo: 34,
      authorSlot: 'owner',
      seedReplicas: SYSTEMS_SEEDS,
      curves: [
        {
          key: 'qps',
          kind: 'throughput_sat',
          start: 15_000,
          target: 46_920,
          noise: 540,
          steps: 450,
        },
        {
          key: 'p99_latency_ms',
          kind: 'latency_tail',
          start: 6.4,
          target: 1.84,
          noise: 0.09,
          steps: 450,
        },
        {
          key: 'recall_at_10',
          kind: 'exp_rise',
          start: 0.91,
          target: 0.9718,
          noise: 0.0018,
          steps: 450,
        },
      ],
      logProfile: 'systems_storage',
      artifactLinks: [
        { artifactRefKey: 'chdb-ds-cohere100m', role: 'input' },
        { artifactRefKey: 'chdb-ckpt-vamana-pq64', role: 'output' },
        { artifactRefKey: 'chdb-out-hdrhist', role: 'output' },
      ],
      capsule: {
        name: 'chronodb-100m-filtered-vamana-gen5-sota',
        baseImage: 'ubuntu:24.04-linux-6.11-uring',
        dockerDigest:
          'sha256:44e8c4a1f0b73d6519a4c2e8f0b7d31658e2a4c9b1d7f03652c8e4a6d0b91f44',
        pythonVersion: '3.12.3',
      },
      workItemQuery: 'Benchmark Filtered DiskANN',
    },

    // ── WAL-02: io_uring Group-Commit WAL ──
    {
      refKey: 'chdb-wal-pwritev-base',
      groupCode: 'WAL-02',
      name: 'posix-pwritev2-fdatasync-baseline',
      status: 'completed',
      device: '2x EPYC 9654 + 4x Gen5 NVMe',
      gitBranch: 'main',
      gitCommit: '29c8a1e4d02b',
      durationMs: 1_800_000,
      hyperparameters: {
        io_backend: 'pwritev2_fdatasync',
        ring_qd: 64,
        group_commit_us: 100,
        direct_io: true,
        seed: 42,
      },
      summaryMetrics: {
        tps: 148_500,
        p99_latency_ms: 1.42,
        cpu_util_pct: 78.4,
      },
      isBaseline: true,
      startedHoursAgo: 125,
      curves: [
        {
          key: 'tps',
          kind: 'throughput_sat',
          start: 65_000,
          target: 148_500,
          noise: 2400,
          steps: 220,
        },
      ],
      logProfile: 'systems_storage',
      workItemQuery: 'io_uring SQPOLL',
    },
    {
      refKey: 'chdb-wal-uring-sota',
      groupCode: 'WAL-02',
      name: 'iouring-sqpoll-iopoll-fixedbuf-qd256-sota',
      status: 'completed',
      device: '2x EPYC 9654 + 4x Gen5 NVMe',
      gitBranch: 'feat/uring-fixed-dma',
      gitCommit: '88e2c4a9b10f',
      durationMs: 1_800_000,
      hyperparameters: {
        io_backend: 'io_uring_sqpoll_iopoll',
        ring_qd: 256,
        group_commit_us: 80,
        direct_io: true,
        seed: 42,
      },
      summaryMetrics: {
        tps: 438_200,
        p99_latency_ms: 0.39,
        cpu_util_pct: 41.2,
      },
      notes:
        'Zero-syscall SQPOLL+IOPOLL hits 438.2K durable tx/s (2.95x baseline) at 390us p99 commit latency.',
      isSota: true,
      isStarred: true,
      startedHoursAgo: 22,
      curves: [
        {
          key: 'tps',
          kind: 'throughput_sat',
          start: 140_000,
          target: 438_200,
          noise: 4100,
          steps: 300,
        },
        {
          key: 'p99_latency_ms',
          kind: 'latency_tail',
          start: 0.95,
          target: 0.39,
          noise: 0.02,
          steps: 300,
        },
      ],
      logProfile: 'systems_storage',
      workItemQuery: 'io_uring SQPOLL',
    },

    // ── JEPSEN-04: Consensus Fault-Injection ──
    {
      refKey: 'chdb-jepsen-wallclock-failed',
      groupCode: 'JEPSEN-04',
      protocolCode: 'PROTO-JEPSEN-RAFT',
      name: 'wallclock-lease-skew350ms-splitbrain-bug',
      status: 'failed',
      device: '5-Node Jepsen Chaos Cluster + Deterministic Sim',
      gitBranch: 'bugfix/raft-read-index',
      gitCommit: '07a4e2c1b93d',
      durationMs: 940_000,
      hyperparameters: {
        read_mode: 'wallclock_lease',
        clock_skew_ms: 350,
        packet_drop_pct: 12,
        seed: 1984,
      },
      summaryMetrics: { pass_rate_pct: 94.2, p99_recovery_ms: 610 },
      notes:
        'Elle detected G1c stale-leader read anomaly under +350ms clock jump during asymmetric partition.',
      startedHoursAgo: 88,
      curves: [
        {
          key: 'pass_rate_pct',
          kind: 'exp_decay',
          start: 100.0,
          target: 94.2,
          noise: 0.3,
          steps: 140,
        },
      ],
      logProfile: 'systems_storage',
      workItemQuery: 'Jepsen network-partition',
    },
    {
      refKey: 'chdb-jepsen-quorum-sota',
      groupCode: 'JEPSEN-04',
      protocolCode: 'PROTO-JEPSEN-RAFT',
      name: 'monotonic-quorum-readindex-5000seeds-sota',
      status: 'completed',
      device: '5-Node Jepsen Chaos Cluster + Deterministic Sim',
      gitBranch: 'release/chronodb-v2',
      gitCommit: 'f42e8a91c07b',
      durationMs: 2_460_000,
      hyperparameters: {
        read_mode: 'quorum_read_index_batch',
        clock_skew_ms: 500,
        packet_drop_pct: 20,
        seed: 42,
      },
      summaryMetrics: { pass_rate_pct: 100.0, p99_recovery_ms: 184 },
      notes:
        '5,000/5,000 deterministic simulation seeds + 200 live Jepsen schedules passed with 0 Elle anomalies.',
      isBaseline: true,
      isSota: true,
      isStarred: true,
      startedHoursAgo: 12,
      curves: [
        {
          key: 'p99_recovery_ms',
          kind: 'latency_tail',
          start: 340,
          target: 184,
          noise: 6.5,
          steps: 220,
        },
      ],
      logProfile: 'systems_storage',
      workItemQuery: 'Jepsen network-partition',
    },
  ],
  tokens: [
    {
      name: 'epyc-gen5-nvme-bench-rig',
      lastUsedMinutesAgo: 2,
      expiresInDays: 180,
    },
    {
      name: 'jepsen-nemesis-nightly-ci',
      lastUsedMinutesAgo: 95,
      expiresInDays: 90,
    },
  ],
};
