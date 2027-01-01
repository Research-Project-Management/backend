import type { EvaluationKind } from '../types/experiments.type';

export type EvaluationCapabilityStatus = 'available' | 'planned';
export type EvaluationSignalType = 'labeled_samples' | 'metric' | 'artifact';

export interface EvaluationCapability {
  readonly id: EvaluationKind;
  readonly label: string;
  readonly description: string;
  readonly acceptedSignalTypes: readonly EvaluationSignalType[];
  readonly manualInputSupported: boolean;
  readonly rendererAvailable: boolean;
  readonly status: EvaluationCapabilityStatus;
}

/**
 * Product capability registry. This is deliberately independent of ACM
 * domains: a domain classifies a group, while a capability declares the input
 * contract and UI support for an observation/evaluation.
 */
export const EVALUATION_CAPABILITIES: readonly EvaluationCapability[] = [
  {
    id: 'confusion_matrix',
    label: 'Confusion matrix',
    description: 'Compare predicted and actual class counts.',
    acceptedSignalTypes: ['labeled_samples'],
    manualInputSupported: true,
    rendererAvailable: true,
    status: 'available',
  },
  {
    id: 'pr_curve',
    label: 'Precision–recall curve',
    description: 'Inspect precision and recall across thresholds.',
    acceptedSignalTypes: ['labeled_samples'],
    manualInputSupported: true,
    rendererAvailable: true,
    status: 'available',
  },
  {
    id: 'roc_curve',
    label: 'ROC curve',
    description: 'Inspect true-positive and false-positive trade-offs.',
    acceptedSignalTypes: ['labeled_samples'],
    manualInputSupported: true,
    rendererAvailable: true,
    status: 'available',
  },
  {
    id: 'calibration',
    label: 'Calibration curve',
    description: 'Compare predicted confidence with observed frequency.',
    acceptedSignalTypes: ['labeled_samples'],
    manualInputSupported: true,
    rendererAvailable: true,
    status: 'available',
  },
  {
    id: 'histogram',
    label: 'Histogram',
    description: 'Inspect the distribution of a numeric observation.',
    acceptedSignalTypes: ['metric'],
    manualInputSupported: true,
    rendererAvailable: true,
    status: 'available',
  },
  {
    id: 'media_step',
    label: 'Media at step',
    description: 'Attach media to a run step for later inspection.',
    acceptedSignalTypes: ['artifact'],
    manualInputSupported: false,
    rendererAvailable: true,
    status: 'available',
  },
  {
    id: 'eval_samples',
    label: 'Evaluation samples',
    description: 'Inspect labeled input, target, prediction, and slice data.',
    acceptedSignalTypes: ['labeled_samples'],
    manualInputSupported: true,
    rendererAvailable: true,
    status: 'available',
  },
];
