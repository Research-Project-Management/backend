/** Canonical project-space module keys. `pages` is displayed as Writing. */
export const DEFAULT_PROJECT_MODULES = [
  'overview',
  'analytics',
  'work-items',
  'milestones',
  'pages',
  'chat',
] as const;

export const ALLOWED_PROJECT_MODULES = new Set([
  ...DEFAULT_PROJECT_MODULES,
  'experiments',
  'review',
  'closeout',
  'archives',
  'trash',
]);
