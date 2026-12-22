import { Permission } from './permission.enum';
import { Role } from './role.enum';

/**
 * Canonical Role-to-Permission Baseline Matrix (Single Source of Truth)
 * Mapped across 4 canonical project-level roles and 12 functional domains:
 * - OWNER: Project Leader / Principal Investigator (exclusive delete & project creation authority)
 * - COORDINATOR: Project Admin (member/settings/milestone/moderation/template/experiment management)
 * - CONTRIBUTOR: Research Member (active research, work items, pages, git push, library uploads, experiments)
 * - REVIEWER: Advisor / Peer Reviewer (read-only with annotations, review comments, AI/RAG, chat)
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  // ─── 1. OWNER (Project Leader / PI) ────────────────────────────────────────
  [Role.OWNER]: [
    // Project Management (Full Control & Exclusive Delete/Creation Authority)
    Permission.PROJECT_READ,
    Permission.PROJECT_CREATE,
    Permission.PROJECT_UPDATE,
    Permission.PROJECT_DELETE,
    Permission.PROJECT_MANAGE_SETTINGS,
    Permission.PROJECT_MANAGE_MEMBERS,

    // Work Items
    Permission.WORK_ITEM_READ,
    Permission.WORK_ITEM_CREATE,
    Permission.WORK_ITEM_UPDATE,
    Permission.WORK_ITEM_DELETE,
    Permission.WORK_ITEM_ASSIGN,
    Permission.WORK_ITEM_CHANGE_STATE,
    Permission.WORK_ITEM_MANAGE_LABELS,
    Permission.WORK_ITEM_APPROVE,

    // Milestones
    Permission.MILESTONE_READ,
    Permission.MILESTONE_CREATE,
    Permission.MILESTONE_UPDATE,
    Permission.MILESTONE_DELETE,

    // Pages & LaTeX Documents
    Permission.DOCUMENT_READ,
    Permission.DOCUMENT_CREATE,
    Permission.DOCUMENT_UPDATE,
    Permission.DOCUMENT_DELETE,
    Permission.DOCUMENT_COMPILE,
    Permission.DOCUMENT_COMMENT,

    // Git Bridge & Templates
    Permission.GIT_BRIDGE_PULL,
    Permission.GIT_BRIDGE_PUSH,
    Permission.TEMPLATE_READ,
    Permission.TEMPLATE_MANAGE,

    // Academic Library & Literature
    Permission.LIBRARY_READ,
    Permission.LIBRARY_UPLOAD,
    Permission.LIBRARY_UPDATE,
    Permission.LIBRARY_DELETE,
    Permission.LIBRARY_ANNOTATE,
    Permission.LIBRARY_EXPORT,
    Permission.LIBRARY_SYNC,

    // Comments & Review
    Permission.COMMENT_READ,
    Permission.COMMENT_CREATE,
    Permission.COMMENT_UPDATE_OWN,
    Permission.COMMENT_DELETE_OWN,
    Permission.COMMENT_DELETE_ANY,

    // Storage & Research Datasets
    Permission.FILE_READ,
    Permission.FILE_UPLOAD,
    Permission.FILE_DOWNLOAD,
    Permission.FILE_DELETE,

    // Brainstorming Stickies
    Permission.STICKY_READ,
    Permission.STICKY_CREATE,
    Permission.STICKY_UPDATE,
    Permission.STICKY_DELETE,

    // Experiments
    Permission.EXPERIMENT_READ,
    Permission.EXPERIMENT_CREATE,
    Permission.EXPERIMENT_UPDATE,
    Permission.EXPERIMENT_RUN,
    Permission.EXPERIMENT_DELETE,

    // Chat & AI Research Assistant
    Permission.CHAT_READ,
    Permission.CHAT_SEND,
    Permission.CHAT_MANAGE,
    Permission.AI_EXECUTE,
    Permission.AI_RAG_SEARCH,
    Permission.AI_MANAGE_PROMPTS,
  ],

  // ─── 2. COORDINATOR (Project Admin) ────────────────────────────────────────
  [Role.COORDINATOR]: [
    // Project Management (Operational & member admin, no delete/create project)
    Permission.PROJECT_READ,
    Permission.PROJECT_UPDATE,
    Permission.PROJECT_MANAGE_SETTINGS,
    Permission.PROJECT_MANAGE_MEMBERS,

    // Work Items (Full Work Management & Assignment)
    Permission.WORK_ITEM_READ,
    Permission.WORK_ITEM_CREATE,
    Permission.WORK_ITEM_UPDATE,
    Permission.WORK_ITEM_DELETE,
    Permission.WORK_ITEM_ASSIGN,
    Permission.WORK_ITEM_CHANGE_STATE,
    Permission.WORK_ITEM_MANAGE_LABELS,
    Permission.WORK_ITEM_APPROVE,

    // Milestones
    Permission.MILESTONE_READ,
    Permission.MILESTONE_CREATE,
    Permission.MILESTONE_UPDATE,
    Permission.MILESTONE_DELETE,

    // Pages & LaTeX Documents (Full authoring, deletion & review)
    Permission.DOCUMENT_READ,
    Permission.DOCUMENT_CREATE,
    Permission.DOCUMENT_UPDATE,
    Permission.DOCUMENT_DELETE,
    Permission.DOCUMENT_COMPILE,
    Permission.DOCUMENT_COMMENT,

    // Git Bridge & Templates
    Permission.GIT_BRIDGE_PULL,
    Permission.GIT_BRIDGE_PUSH,
    Permission.TEMPLATE_READ,
    Permission.TEMPLATE_MANAGE,

    // Academic Library & Literature (Full curation & deletion)
    Permission.LIBRARY_READ,
    Permission.LIBRARY_UPLOAD,
    Permission.LIBRARY_UPDATE,
    Permission.LIBRARY_DELETE,
    Permission.LIBRARY_ANNOTATE,
    Permission.LIBRARY_EXPORT,
    Permission.LIBRARY_SYNC,

    // Comments & Review (Including moderation)
    Permission.COMMENT_READ,
    Permission.COMMENT_CREATE,
    Permission.COMMENT_UPDATE_OWN,
    Permission.COMMENT_DELETE_OWN,
    Permission.COMMENT_DELETE_ANY,

    // Storage & Research Datasets (Upload, download & delete)
    Permission.FILE_READ,
    Permission.FILE_UPLOAD,
    Permission.FILE_DOWNLOAD,
    Permission.FILE_DELETE,

    // Brainstorming Stickies
    Permission.STICKY_READ,
    Permission.STICKY_CREATE,
    Permission.STICKY_UPDATE,
    Permission.STICKY_DELETE,

    // Experiments (Full lifecycle & deletion)
    Permission.EXPERIMENT_READ,
    Permission.EXPERIMENT_CREATE,
    Permission.EXPERIMENT_UPDATE,
    Permission.EXPERIMENT_RUN,
    Permission.EXPERIMENT_DELETE,

    // Chat & AI Research Assistant
    Permission.CHAT_READ,
    Permission.CHAT_SEND,
    Permission.CHAT_MANAGE,
    Permission.AI_EXECUTE,
    Permission.AI_RAG_SEARCH,
    Permission.AI_MANAGE_PROMPTS,
  ],

  // ─── 3. CONTRIBUTOR (Research Member) ──────────────────────────────────────
  [Role.CONTRIBUTOR]: [
    // Project Management (Read-only)
    Permission.PROJECT_READ,

    // Work Items (Create, edit, assign, progress)
    Permission.WORK_ITEM_READ,
    Permission.WORK_ITEM_CREATE,
    Permission.WORK_ITEM_UPDATE,
    Permission.WORK_ITEM_DELETE,
    Permission.WORK_ITEM_ASSIGN,
    Permission.WORK_ITEM_CHANGE_STATE,
    Permission.WORK_ITEM_MANAGE_LABELS,

    // Milestones (Read-only)
    Permission.MILESTONE_READ,

    // Pages & LaTeX Documents (Authoring, no document deletion)
    Permission.DOCUMENT_READ,
    Permission.DOCUMENT_CREATE,
    Permission.DOCUMENT_UPDATE,
    Permission.DOCUMENT_COMPILE,
    Permission.DOCUMENT_COMMENT,

    // Git Bridge & Templates
    Permission.GIT_BRIDGE_PULL,
    Permission.GIT_BRIDGE_PUSH,
    Permission.TEMPLATE_READ,

    // Academic Library & Literature (Upload papers, annotate, sync; no library deletion)
    Permission.LIBRARY_READ,
    Permission.LIBRARY_UPLOAD,
    Permission.LIBRARY_UPDATE,
    Permission.LIBRARY_ANNOTATE,
    Permission.LIBRARY_EXPORT,
    Permission.LIBRARY_SYNC,

    // Comments & Review
    Permission.COMMENT_READ,
    Permission.COMMENT_CREATE,
    Permission.COMMENT_UPDATE_OWN,
    Permission.COMMENT_DELETE_OWN,

    // Storage & Research Datasets (Upload & download, no file deletion)
    Permission.FILE_READ,
    Permission.FILE_UPLOAD,
    Permission.FILE_DOWNLOAD,

    // Brainstorming Stickies
    Permission.STICKY_READ,
    Permission.STICKY_CREATE,
    Permission.STICKY_UPDATE,
    Permission.STICKY_DELETE,

    // Experiments (Create, update, run; no experiment deletion)
    Permission.EXPERIMENT_READ,
    Permission.EXPERIMENT_CREATE,
    Permission.EXPERIMENT_UPDATE,
    Permission.EXPERIMENT_RUN,

    // Chat & AI Research Assistant
    Permission.CHAT_READ,
    Permission.CHAT_SEND,
    Permission.AI_EXECUTE,
    Permission.AI_RAG_SEARCH,
  ],

  // ─── 4. REVIEWER (Advisor / Peer Reviewer) ─────────────────────────────────
  [Role.REVIEWER]: [
    // Project & Work Items (Read-only)
    Permission.PROJECT_READ,
    Permission.WORK_ITEM_READ,
    Permission.WORK_ITEM_APPROVE,
    Permission.MILESTONE_READ,

    // Pages & Documents (Read & Comment)
    Permission.DOCUMENT_READ,
    Permission.DOCUMENT_COMMENT,

    // Git Bridge & Templates (Read/Pull only)
    Permission.GIT_BRIDGE_PULL,
    Permission.TEMPLATE_READ,

    // Academic Library & Literature (Read, Annotate, Export citations)
    Permission.LIBRARY_READ,
    Permission.LIBRARY_ANNOTATE,
    Permission.LIBRARY_EXPORT,

    // Comments & Review (Create & manage own comments)
    Permission.COMMENT_READ,
    Permission.COMMENT_CREATE,
    Permission.COMMENT_UPDATE_OWN,
    Permission.COMMENT_DELETE_OWN,

    // Storage & Research Assets (Read & download)
    Permission.FILE_READ,
    Permission.FILE_DOWNLOAD,

    // Brainstorming Stickies & Experiments (Read-only)
    Permission.STICKY_READ,
    Permission.EXPERIMENT_READ,

    // Chat & AI Research Assistant (Chat, Execute queries, RAG search)
    Permission.CHAT_READ,
    Permission.CHAT_SEND,
    Permission.AI_EXECUTE,
    Permission.AI_RAG_SEARCH,
  ],
};

const ROLE_PERMISSION_SETS: Record<Role, ReadonlySet<Permission>> = {
  [Role.OWNER]: new Set(ROLE_PERMISSIONS[Role.OWNER]),
  [Role.COORDINATOR]: new Set(ROLE_PERMISSIONS[Role.COORDINATOR]),
  [Role.CONTRIBUTOR]: new Set(ROLE_PERMISSIONS[Role.CONTRIBUTOR]),
  [Role.REVIEWER]: new Set(ROLE_PERMISSIONS[Role.REVIEWER]),
};

// ─── Core Helper Functions ───────────────────────────────────────────────────

export function getPermissionsForRole(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role] || [];
}

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSION_SETS[role]?.has(permission) ?? false;
}
