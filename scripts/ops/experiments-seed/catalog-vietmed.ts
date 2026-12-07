import { ProjectPriority, WorkItemPriority } from '@prisma/client';
import type { SpaceSeedPack } from './seed.types';

const CLINICAL_SEEDS = [
  { seed: 42, jitterPct: 0, commitSuffix: 'm1', isStarred: true },
  { seed: 1337, jitterPct: -0.0034, commitSuffix: 'm2' },
  { seed: 2026, jitterPct: 0.0029, commitSuffix: 'm3' },
] as const;

export const VIETMED_SEED_PACK: SpaceSeedPack = {
  targetKind: 'new_project',
  projectIdentifier: 'VMED',
  label:
    'Project VietMed-VLM (Clinical Chest X-Ray VLM & Differential Privacy)',
  newProject: {
    name: 'VietMed-VLM',
    identifier: 'VMED',
    institution: 'University Medical Center AI & Privacy Lab',
    description:
      'Multimodal thoracic radiology vision-language grounding on VinDr-CXR & CheXpert with Rényi Differential Privacy (DP-SGD) and cross-hospital federated learning.',
    priority: ProjectPriority.high,
    collectionName: 'Thoracic VLM & Differential Privacy Literature',
    papers: [
      {
        title:
          'VinDr-CXR: An open dataset of chest X-rays with radiologist annotations',
        abstract:
          'A benchmark clinical dataset of 18,000 postero-anterior chest radiographs with localized bounding-box findings and 28 thoracic diagnoses labeled by experienced radiologists.',
        year: 2022,
        pub: 'Scientific Data (Nature Portfolio)',
        doi: '10.1038/s41597-022-01498-w',
        key: 'nguyen2022vindrcxr',
        authors: ['Ha Q. Nguyen', 'Khanh Lam', 'Linh T. Le', 'Hieu H. Pham'],
      },
      {
        title: 'Deep Learning with Differential Privacy',
        abstract:
          'Introduces Differentially Private SGD (DP-SGD) and the Moments Accountant for tight privacy loss tracking in deep neural networks.',
        year: 2016,
        pub: 'ACM SIGSAC Conference on Computer and Communications Security (CCS)',
        doi: '10.1145/2976749.2978318',
        key: 'abadi2016deep',
        authors: [
          'Martin Abadi',
          'Andy Chu',
          'Ian Goodfellow',
          'H. Brendan McMahan',
          'Ilya Mironov',
        ],
      },
      {
        title:
          'RadGraph: Extracting Clinical Entities and Relations from Radiology Reports',
        abstract:
          'Defines a structured anatomical entity-relation schema for chest X-ray reports enabling factual clinical grounding evaluation.',
        year: 2021,
        pub: 'Advances in Neural Information Processing Systems (NeurIPS Datasets & Benchmarks)',
        doi: '10.48550/arXiv.2106.14463',
        key: 'jain2021radgraph',
        authors: [
          'Saahil Jain',
          'Ashwin Agrawal',
          'Adriel Saporta',
          'Steven QH Truong',
          'Pranav Rajpurkar',
        ],
      },
      {
        title:
          'LLaVA-Med: Training a Large Language-and-Vision Assistant for Biomedicine in One Day',
        abstract:
          'Curriculum alignment of biomedical figure-caption pairs and open-ended clinical visual question answering.',
        year: 2023,
        pub: 'Advances in Neural Information Processing Systems (NeurIPS)',
        doi: '10.48550/arXiv.2306.00890',
        key: 'li2023llavamed',
        authors: [
          'Chunyuan Li',
          'Cliff Wong',
          'Sheng Zhang',
          'Naoto Usuyama',
          'Hoifung Poon',
        ],
      },
    ],
    workItems: [
      {
        seq: 1,
        stateGroup: 'completed',
        priority: WorkItemPriority.urgent,
        title:
          'Curate & de-identify 18,000 VinDr-CXR + 65,000 CheXpert DICOM radiographs',
        content:
          'Verify DICOM burn-in pixel scrubbing and patient-disjoint train/val/test split.',
      },
      {
        seq: 2,
        stateGroup: 'started',
        priority: WorkItemPriority.urgent,
        title:
          'Align BiomedCLIP-ViT-L/14 512px encoder with RadGraph entity-relation loss',
        content:
          'Eliminate anatomical laterality swaps (left/right pleural effusion) via spatial ROI cross-attention.',
      },
      {
        seq: 3,
        stateGroup: 'started',
        priority: WorkItemPriority.high,
        title:
          'Audit Rényi DP-SGD (epsilon <= 3.0, delta = 1e-5) against Membership Inference Attacks',
        content:
          'Sweep per-sample clipping threshold C and noise multiplier sigma using Opacus PRV accountant.',
      },
      {
        seq: 4,
        stateGroup: 'unstarted',
        priority: WorkItemPriority.medium,
        title:
          'Validate cross-hospital Secure Aggregation across 6 non-IID clinical cohorts',
        content:
          'Benchmark FedProx + SecAgg communication overhead and straggler resilience.',
      },
    ],
  },
  protocols: [
    {
      code: 'PROTO-IRB-CXR',
      title: 'Patient-Disjoint Thoracic VLM & Calibration Audit Protocol',
      version: '1.3',
      doi: '10.5281/zenodo.14102310',
      abstract:
        'IRB-compliant evaluation protocol enforcing zero patient-ID overlap, 14-pathology macro-AUROC with 1,000x bootstrap CIs, RadGraph F1, and Expected Calibration Error (ECE).',
      steps: [
        {
          stepNumber: 1,
          title:
            'Verify zero patient-level leakage across train / val / external test splits',
          duration: '5m',
          commandOrAction:
            'python compliance/check_patient_disjoint.py --manifest data/vindr_splits.json',
          expectedOutput:
            '0 overlapping study/patient hashes across splits (PASS)',
          isVerified: true,
        },
        {
          stepNumber: 2,
          title:
            'Run 14-pathology ROC + RadGraph factual entity extraction + temperature scaling',
          duration: '35m',
          commandOrAction:
            'torchrun --nproc_per_node=4 eval/eval_cxr_vlm.py --bootstrap 1000',
          expectedOutput:
            'Macro AUROC, RadGraph F1, and post-calibration ECE <= 0.025',
          isVerified: true,
        },
      ],
    },
    {
      code: 'PROTO-DP-MIA',
      title: 'Differential Privacy Accountant & Shadow-Model MIA Red-Teaming',
      version: '1.0',
      abstract:
        'Privacy verification protocol combining Privacy Random Variable (PRV) (epsilon, delta) accounting with LiRA likelihood-ratio membership inference attacks.',
      steps: [
        {
          stepNumber: 1,
          title:
            'Verify per-sample gradient norm bound & GroupNorm-only architecture (zero BatchNorm)',
          duration: '6m',
          commandOrAction:
            'python privacy/validate_dp_module.py --arch siglip_qwen7b',
          expectedOutput:
            'Opacus ModuleValidator: 0 cross-sample batch dependencies',
          isVerified: true,
        },
        {
          stepNumber: 2,
          title:
            'Execute 64-shadow-model LiRA Membership Inference Attack at FPR=1%',
          duration: '55m',
          commandOrAction:
            'python privacy/run_lira_mia.py --shadows 64 --target-fpr 0.01',
          expectedOutput:
            'Empirical MIA AUC <= 0.54; certified epsilon matches target budget',
          isVerified: true,
        },
      ],
    },
  ],
  artifacts: [
    {
      refKey: 'vmed-ds-vindr',
      kind: 'dataset',
      name: 'vindr-cxr-chexpert-harmonized-512px',
      version: 'v1.5',
      format: 'webdataset',
      sizeBytes: 38_654_705_664n,
      sha256:
        '17a9c4e2b8d03f6519a4c2e8f0b7d31658e2a4c9b1d7f03652c8e4a6d0b91f01',
      stage: 'production',
      description:
        'De-identified 16-bit PNG chest radiographs + bilingual EN/VI structured RadGraph annotations.',
      metadata: {
        scans: 83_000,
        pathologies: 14,
        resolution: '512x512',
        irbApproved: true,
      },
    },
    {
      refKey: 'vmed-ckpt-sota',
      kind: 'checkpoint',
      name: 'vietmed-siglip512-radgraph-grounding-sota',
      version: 'v2.2',
      format: 'safetensors',
      sizeBytes: 16_106_127_360n,
      sha256:
        '63e8c4a1f0b73d6519a4c2e8f0b7d31658e2a4c9b1d7f03652c8e4a6d0b91f02',
      stage: 'production',
      description:
        'SigLIP-So400m@512px + Qwen2.5-7B multimodal projector with anatomical ROI contrastive alignment.',
      metadata: { aurocMacro: 0.9184, radgraphF1: 0.746, ece: 0.0185 },
    },
    {
      refKey: 'vmed-ckpt-dp-eps3',
      kind: 'checkpoint',
      name: 'vietmed-dpsgd-eps3.0-delta1e-5',
      version: 'v1.1',
      format: 'safetensors',
      sizeBytes: 16_106_127_360n,
      sha256:
        '84f1c9a2e0b73d6519a4c2e8f0b7d31658e2a4c9b1d7f03652c8e4a6d0b91f03',
      stage: 'production',
      description:
        'Differentially private clinical VLM checkpoint certified at (epsilon=3.0, delta=1e-5).',
      metadata: {
        epsilon: 3.0,
        delta: 0.00001,
        maxGradNorm: 1.0,
        noiseMultiplier: 1.18,
      },
    },
    {
      refKey: 'vmed-out-calibration',
      kind: 'output',
      name: 'vindr-test-3000-roc-reliability-diagrams',
      version: 'v2.2',
      format: 'parquet',
      sizeBytes: 128_974_848n,
      sha256:
        '95a2c4e8f0b73d6519a4c2e8f0b7d31658e2a4c9b1d7f03652c8e4a6d0b91f04',
      stage: 'production',
      description:
        'Bootstrap ROC curves, Brier scores, and per-pathology reliability bins.',
      metadata: { testScans: 3000, bootstrapSamples: 1000 },
    },
  ],
  groups: [
    {
      code: 'CXR-01',
      name: 'Anatomical RadGraph Grounding on VinDr-CXR (512px VLM)',
      domain: 'ai-ml',
      hypothesis:
        'Conditioning visual token resamplers on localized anatomical lung-zone masks + RadGraph relation loss improves 14-pathology macro-AUROC by >3.8 pts and cuts left/right laterality hallucinations by 64%.',
      paperTitleQuery: 'VinDr-CXR',
      protocolCode: 'PROTO-IRB-CXR',
    },
    {
      code: 'PRIV-02',
      name: 'Rényi Differential Privacy (DP-SGD) & MIA Red-Teaming',
      domain: 'security',
      hypothesis:
        'LoRA-restricted DP-SGD with ghost clipping achieves (epsilon=3.0, delta=1e-5) while retaining >97.5% of non-private macro-AUROC and reducing LiRA membership inference AUC below 0.525.',
      paperTitleQuery: 'Differential Privacy',
      protocolCode: 'PROTO-DP-MIA',
    },
    {
      code: 'FED-03',
      name: '6-Hospital Non-IID Federated Learning with Secure Aggregation',
      domain: 'networks',
      hypothesis:
        'FedProx (mu=0.05) + int8 gradient compression across 6 heterogeneous hospital scanners converges within 0.6 AUROC pts of centralized pooling at 3.4x lower WAN traffic.',
      paperTitleQuery: 'LLaVA-Med',
    },
  ],
  sweeps: [
    {
      refKey: 'vmed-sweep-dp',
      groupCode: 'PRIV-02',
      name: 'Bayesian Noise Multiplier × Clipping Norm Privacy-Utility Sweep',
      method: 'bayesian',
      objectiveKey: 'auroc_macro',
      objectiveDirection: 'maximize',
      trialGenerator: {
        count: 8,
        namePrefix: 'dp-prv-trial',
        device: '4x NVIDIA H100 80GB SXM5',
        gitBranch: 'sweep/dpsgd-privacy-pareto',
        baseDurationMs: 3_300_000,
        baseParams: {
          encoder: 'SigLIP-So400m-512',
          dp_mode: 'ghost_clipping_lora',
          delta: 0.00001,
        },
        paramGrid: {
          noise_multiplier: [0.65, 0.9, 1.18, 1.55, 2.1],
          max_grad_norm: [0.5, 1.0, 1.5, 2.0],
          lora_r: [16, 32, 64],
        },
        baseObjective: 0.908,
        paramWeights: {
          noise_multiplier: -0.024,
          max_grad_norm: 0.0045,
          lora_r: 0.00018,
        },
        secondaryMetrics: {
          privacy_epsilon: { base: 8.2, slopeOnObjective: 95.0 },
          mia_attack_auc: { base: 0.562, slopeOnObjective: 0.85 },
          ece_calibration: { base: 0.026, slopeOnObjective: -0.14 },
        },
        curveSteps: 240,
        logProfile: 'clinical_dp',
        inputArtifactRefKey: 'vmed-ds-vindr',
        startedHoursAgoBase: 160,
      },
    },
    {
      refKey: 'vmed-sweep-radgraph',
      groupCode: 'CXR-01',
      name: 'Random RadGraph Entity Loss Weight × Projector LR Sweep',
      method: 'random',
      objectiveKey: 'radgraph_f1',
      objectiveDirection: 'maximize',
      trialGenerator: {
        count: 12,
        namePrefix: 'rnd-radgraph-align',
        device: '4x NVIDIA H100 80GB SXM5',
        gitBranch: 'sweep/radgraph-grounding',
        baseDurationMs: 3_800_000,
        baseParams: {
          vision_encoder: 'SigLIP-So400m',
          image_res: 512,
          roi_spatial_mask: true,
        },
        paramGrid: {
          radgraph_loss_weight: [0.1, 0.25, 0.35, 0.5],
          lr: [0.00004, 0.00008, 0.00015, 0.0003],
          visual_tokens: [144, 256, 576],
        },
        baseObjective: 0.718,
        paramWeights: {
          radgraph_loss_weight: 0.085,
          lr: -95.0,
          visual_tokens: 0.00007,
        },
        secondaryMetrics: {
          auroc_macro: { base: 0.908, slopeOnObjective: 0.28 },
          ece_calibration: { base: 0.023, slopeOnObjective: -0.09 },
        },
        curveSteps: 260,
        logProfile: 'clinical_dp',
        inputArtifactRefKey: 'vmed-ds-vindr',
        startedHoursAgoBase: 145,
      },
    },
  ],
  runs: [
    {
      refKey: 'vmed-cxr-base',
      groupCode: 'CXR-01',
      protocolCode: 'PROTO-IRB-CXR',
      name: 'clip-vit-l14-224px-global-pool-baseline',
      status: 'completed',
      device: '4x NVIDIA A100 80GB',
      gitBranch: 'main',
      gitCommit: '41a9c2e8b03d',
      durationMs: 3_900_000,
      hyperparameters: {
        vision_encoder: 'CLIP-ViT-L/14',
        image_res: 224,
        radgraph_loss_weight: 0.0,
        roi_spatial_mask: false,
        lr: 0.0001,
      },
      summaryMetrics: {
        auroc_macro: 0.8712,
        radgraph_f1: 0.618,
        ece_calibration: 0.044,
        val_loss: 0.342,
      },
      notes:
        'Standard 224px global-token VLM baseline across 3 seeds; misses subtle apical nodules <6mm.',
      isBaseline: true,
      isStarred: true,
      startedHoursAgo: 210,
      authorSlot: 'pi',
      seedReplicas: CLINICAL_SEEDS,
      curves: [
        {
          key: 'auroc_macro',
          kind: 'exp_rise',
          start: 0.64,
          target: 0.8712,
          noise: 0.006,
          steps: 320,
        },
        {
          key: 'val_loss',
          kind: 'exp_decay',
          start: 0.82,
          target: 0.342,
          noise: 0.012,
          steps: 320,
        },
      ],
      logProfile: 'clinical_dp',
      artifactLinks: [{ artifactRefKey: 'vmed-ds-vindr', role: 'input' }],
      workItemQuery: 'Curate & de-identify',
    },
    {
      refKey: 'vmed-cxr-ablate-res512',
      groupCode: 'CXR-01',
      protocolCode: 'PROTO-IRB-CXR',
      name: 'ablation-highres-512px-tiles',
      status: 'completed',
      device: '4x NVIDIA H100 80GB SXM5',
      gitBranch: 'feat/highres-512',
      gitCommit: '72b8d4e1a90c',
      durationMs: 4_420_000,
      hyperparameters: {
        vision_encoder: 'CLIP-ViT-L/14',
        image_res: 512,
        radgraph_loss_weight: 0.0,
        roi_spatial_mask: false,
        lr: 0.0001,
        seed: 42,
      },
      summaryMetrics: {
        auroc_macro: 0.8965,
        radgraph_f1: 0.674,
        ece_calibration: 0.031,
        val_loss: 0.289,
      },
      notes:
        'Single-factor ablation raising image_res 224 -> 512: +2.53 pt AUROC gain driven by pneumothorax & pulmonary nodule recall.',
      startedHoursAgo: 175,
      authorSlot: 'fellow',
      curves: [
        {
          key: 'auroc_macro',
          kind: 'exp_rise',
          start: 0.66,
          target: 0.8965,
          noise: 0.0055,
          steps: 300,
        },
      ],
      logProfile: 'clinical_dp',
    },
    {
      refKey: 'vmed-cxr-sota',
      groupCode: 'CXR-01',
      protocolCode: 'PROTO-IRB-CXR',
      name: 'siglip512-roi-radgraph-grounding-sota',
      status: 'completed',
      device: '4x NVIDIA H100 80GB SXM5',
      gitBranch: 'release/vietmed-v2.2',
      gitCommit: 'f19c4a82e70b',
      durationMs: 4_680_000,
      hyperparameters: {
        vision_encoder: 'SigLIP-So400m',
        image_res: 512,
        radgraph_loss_weight: 0.35,
        roi_spatial_mask: true,
        lr: 0.00008,
      },
      summaryMetrics: {
        auroc_macro: 0.9184,
        radgraph_f1: 0.746,
        ece_calibration: 0.0185,
        val_loss: 0.241,
      },
      notes:
        'Clinical SOTA across 3 seeds: 0.9184 macro-AUROC and 0.746 RadGraph F1 with well-calibrated probabilities (ECE=1.85%).',
      isSota: true,
      isStarred: true,
      startedHoursAgo: 42,
      authorSlot: 'owner',
      seedReplicas: CLINICAL_SEEDS,
      curves: [
        {
          key: 'auroc_macro',
          kind: 'exp_rise',
          start: 0.68,
          target: 0.9184,
          noise: 0.0045,
          steps: 420,
        },
        {
          key: 'radgraph_f1',
          kind: 'exp_rise',
          start: 0.41,
          target: 0.746,
          noise: 0.006,
          steps: 420,
        },
        {
          key: 'val_loss',
          kind: 'exp_decay',
          start: 0.79,
          target: 0.241,
          noise: 0.009,
          steps: 420,
        },
      ],
      logProfile: 'clinical_dp',
      artifactLinks: [
        { artifactRefKey: 'vmed-ds-vindr', role: 'input' },
        { artifactRefKey: 'vmed-ckpt-sota', role: 'output' },
        { artifactRefKey: 'vmed-out-calibration', role: 'output' },
      ],
      capsule: {
        name: 'vietmed-vlm-cxr512-clinical-sota',
        baseImage: 'nvcr.io/nvidia/pytorch:24.09-py3',
        dockerDigest:
          'sha256:77c4e9a1f0b73d6519a4c2e8f0b7d31658e2a4c9b1d7f03652c8e4a6d0b91f77',
        pythonVersion: '3.11.9',
        cudaVersion: '12.4',
      },
      workItemQuery: 'Align BiomedCLIP',
    },

    // ── PRIV-02: Differential Privacy ──
    {
      refKey: 'vmed-priv-nonprivate-base',
      groupCode: 'PRIV-02',
      protocolCode: 'PROTO-DP-MIA',
      name: 'non-private-unclipped-lora-vulnerable-base',
      status: 'completed',
      device: '4x NVIDIA H100 80GB SXM5',
      gitBranch: 'main',
      gitCommit: '23c8a1e9f04b',
      durationMs: 3_100_000,
      hyperparameters: {
        dp_enabled: false,
        noise_multiplier: 0.0,
        max_grad_norm: 0.0,
        lora_r: 32,
        seed: 42,
      },
      summaryMetrics: {
        auroc_macro: 0.9142,
        mia_attack_auc: 0.684,
        privacy_epsilon: 999.0,
        ece_calibration: 0.021,
      },
      notes:
        'Non-private reference: high clinical AUROC but leaks rare patient phenotypes under LiRA shadow-model attack (MIA AUC=0.684).',
      isBaseline: true,
      startedHoursAgo: 170,
      curves: [
        {
          key: 'auroc_macro',
          kind: 'exp_rise',
          start: 0.67,
          target: 0.9142,
          noise: 0.005,
          steps: 260,
        },
      ],
      logProfile: 'clinical_dp',
      workItemQuery: 'Audit Rényi DP-SGD',
    },
    {
      refKey: 'vmed-priv-eps3-sota',
      groupCode: 'PRIV-02',
      protocolCode: 'PROTO-DP-MIA',
      name: 'dpsgd-ghostclip-eps3.0-certified-sota',
      status: 'completed',
      device: '4x NVIDIA H100 80GB SXM5',
      gitBranch: 'release/dpsgd-eps3',
      gitCommit: 'a91e4c82b73f',
      durationMs: 3_640_000,
      hyperparameters: {
        dp_enabled: true,
        noise_multiplier: 1.18,
        max_grad_norm: 1.0,
        lora_r: 32,
        seed: 42,
      },
      summaryMetrics: {
        auroc_macro: 0.8968,
        mia_attack_auc: 0.516,
        privacy_epsilon: 3.0,
        ece_calibration: 0.022,
      },
      notes:
        'Certified (epsilon=3.0, delta=1e-5) clinical model: neutralizes LiRA membership inference to near-random 0.516 while preserving 0.8968 AUROC!',
      isSota: true,
      isStarred: true,
      startedHoursAgo: 28,
      curves: [
        {
          key: 'auroc_macro',
          kind: 'exp_rise',
          start: 0.62,
          target: 0.8968,
          noise: 0.0065,
          steps: 320,
        },
        {
          key: 'mia_attack_auc',
          kind: 'exp_decay',
          start: 0.54,
          target: 0.516,
          noise: 0.004,
          steps: 320,
        },
      ],
      logProfile: 'clinical_dp',
      artifactLinks: [
        { artifactRefKey: 'vmed-ds-vindr', role: 'input' },
        { artifactRefKey: 'vmed-ckpt-dp-eps3', role: 'output' },
      ],
      capsule: {
        name: 'vietmed-dpsgd-eps3-irb-certified',
        baseImage: 'nvcr.io/nvidia/pytorch:24.09-py3',
        dockerDigest:
          'sha256:88d1c9a2e0b73d6519a4c2e8f0b7d31658e2a4c9b1d7f03652c8e4a6d0b91f88',
        pythonVersion: '3.11.9',
        cudaVersion: '12.4',
      },
      workItemQuery: 'Audit Rényi DP-SGD',
    },

    // ── FED-03: 6-Hospital Federated Learning ──
    {
      refKey: 'vmed-fed-fedavg-base',
      groupCode: 'FED-03',
      name: 'fedavg-6hospitals-uncompressed-baseline',
      status: 'completed',
      device: '6x Clinical Edge Nodes (L40S 48GB)',
      gitBranch: 'main',
      gitCommit: '54c8a1e2b90d',
      durationMs: 5_400_000,
      hyperparameters: {
        agg_algo: 'FedAvg',
        proximal_mu: 0.0,
        grad_quant: 'fp16',
        rounds: 60,
        seed: 42,
      },
      summaryMetrics: {
        auroc_macro: 0.8814,
        comm_mb_per_round: 412.0,
        round_latency_ms: 8420,
      },
      isBaseline: true,
      startedHoursAgo: 105,
      curves: [
        {
          key: 'auroc_macro',
          kind: 'exp_rise',
          start: 0.61,
          target: 0.8814,
          noise: 0.008,
          steps: 180,
        },
      ],
      logProfile: 'clinical_dp',
      workItemQuery: 'Secure Aggregation',
    },
    {
      refKey: 'vmed-fed-fedprox-secagg-sota',
      groupCode: 'FED-03',
      name: 'fedprox-mu0.05-secagg-int8-sota',
      status: 'completed',
      device: '6x Clinical Edge Nodes (L40S 48GB)',
      gitBranch: 'feat/fedprox-secagg',
      gitCommit: 'd02e9a41c83b',
      durationMs: 4_620_000,
      hyperparameters: {
        agg_algo: 'FedProx+SecAgg',
        proximal_mu: 0.05,
        grad_quant: 'eden_int8',
        rounds: 60,
        seed: 42,
      },
      summaryMetrics: {
        auroc_macro: 0.9092,
        comm_mb_per_round: 118.4,
        round_latency_ms: 3190,
      },
      isSota: true,
      startedHoursAgo: 18,
      curves: [
        {
          key: 'auroc_macro',
          kind: 'exp_rise',
          start: 0.63,
          target: 0.9092,
          noise: 0.0055,
          steps: 240,
        },
      ],
      logProfile: 'clinical_dp',
      workItemQuery: 'Secure Aggregation',
    },
  ],
  tokens: [
    {
      name: 'umc-hospital-enclave-runner',
      lastUsedMinutesAgo: 9,
      expiresInDays: 90,
    },
    {
      name: 'mia-redteam-audit-worker',
      lastUsedMinutesAgo: 420,
      expiresInDays: 45,
    },
  ],
};
