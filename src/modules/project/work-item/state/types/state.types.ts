/**
 * Work Item State Domain Types & Interfaces
 *
 * Implements the standard 5 state groups (backlog, unstarted, started, completed, cancelled),
 * group-driven lifecycle progress, and safe WorkItem migration ports.
 */

export type StateGroup =
  'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled';

export const STATE_GROUPS: readonly StateGroup[] = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
] as const;

export interface WorkItemState {
  id: string;
  name: string;
  color: string;
  icon?: string | null;
  group: string;
  description?: string | null;
  sequence: number;
  isDefault: boolean;
}

export const STATE_GROUP_DEFAULT_ICONS: Readonly<Record<StateGroup, string>> = {
  backlog: 'circle-dashed',
  unstarted: 'circle',
  started: 'circle-dot',
  completed: 'check-circle',
  cancelled: 'x-circle',
};

export function getStateDefaultIcon(group: string): string {
  return (
    STATE_GROUP_DEFAULT_ICONS[group as StateGroup] ||
    STATE_GROUP_DEFAULT_ICONS.unstarted
  );
}

export const DEFAULT_WORK_ITEM_STATES: WorkItemState[] = [
  {
    id: 'backlog',
    name: 'Backlog',
    group: 'backlog',
    color: '#6B7280',
    icon: 'circle-dashed',
    sequence: 1000,
    isDefault: true,
    description: 'Items awaiting prioritization and scheduling',
  },
  {
    id: 'todo',
    name: 'Todo',
    group: 'unstarted',
    color: '#94A3B8',
    icon: 'circle',
    sequence: 2000,
    isDefault: false,
    description: 'Items ready to be worked on',
  },
  {
    id: 'in_progress',
    name: 'In Progress',
    group: 'started',
    color: '#D97706',
    icon: 'circle-dot',
    sequence: 3000,
    isDefault: false,
    description: 'Items actively being worked on by assignees',
  },
  {
    id: 'done',
    name: 'Done',
    group: 'completed',
    color: '#1A7F37',
    icon: 'check-circle',
    sequence: 4000,
    isDefault: false,
    description: 'Items completed and accepted',
  },
  {
    id: 'cancelled',
    name: 'Cancelled',
    group: 'cancelled',
    color: '#EF4444',
    icon: 'x-circle',
    sequence: 5000,
    isDefault: false,
    description: 'Items abandoned, duplicate, or rejected',
  },
];
