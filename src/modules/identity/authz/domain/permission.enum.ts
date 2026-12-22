/**
 * Granular Domain Permissions
 * Evaluated at the Project/Space level across all 11 Flux functional domains.
 */
export enum Permission {
  // ─── 1. Project Management ──────────────────────────────────────────────────
  PROJECT_READ = 'project:read',
  PROJECT_CREATE = 'project:create',
  PROJECT_UPDATE = 'project:update',
  PROJECT_DELETE = 'project:delete',
  PROJECT_MANAGE_SETTINGS = 'project:manage_settings',
  PROJECT_MANAGE_MEMBERS = 'project:manage_members',

  // ─── 2. Work Items ──────────────────────────────────────────────────────────
  WORK_ITEM_READ = 'work_item:read',
  WORK_ITEM_CREATE = 'work_item:create',
  WORK_ITEM_UPDATE = 'work_item:update',
  WORK_ITEM_DELETE = 'work_item:delete',
  WORK_ITEM_ASSIGN = 'work_item:assign',
  WORK_ITEM_CHANGE_STATE = 'work_item:change_state',
  WORK_ITEM_MANAGE_LABELS = 'work_item:manage_labels',

  // ─── 3. Milestones ──────────────────────────────────────────────────────────
  MILESTONE_READ = 'milestone:read',
  MILESTONE_CREATE = 'milestone:create',
  MILESTONE_UPDATE = 'milestone:update',
  MILESTONE_DELETE = 'milestone:delete',

  // ─── 4. Documents & Pages (LaTeX) ──────────────────────────────────────────
  DOCUMENT_READ = 'document:read',
  DOCUMENT_CREATE = 'document:create',
  DOCUMENT_UPDATE = 'document:update',
  DOCUMENT_DELETE = 'document:delete',
  DOCUMENT_COMPILE = 'document:compile',
  DOCUMENT_COMMENT = 'document:comment',

  // ─── 5. Git Bridge & Templates ─────────────────────────────────────────────
  GIT_BRIDGE_PULL = 'git_bridge:pull',
  GIT_BRIDGE_PUSH = 'git_bridge:push',
  TEMPLATE_READ = 'template:read',
  TEMPLATE_MANAGE = 'template:manage',

  // ─── 6. Academic Library & Literature ──────────────────────────────────────
  LIBRARY_READ = 'library:read',
  LIBRARY_UPLOAD = 'library:upload',
  LIBRARY_UPDATE = 'library:update',
  LIBRARY_DELETE = 'library:delete',
  LIBRARY_ANNOTATE = 'library:annotate',
  LIBRARY_EXPORT = 'library:export',
  LIBRARY_SYNC = 'library:sync',

  // ─── 7. Comments & Peer Review ─────────────────────────────────────────────
  COMMENT_READ = 'comment:read',
  COMMENT_CREATE = 'comment:create',
  COMMENT_UPDATE_OWN = 'comment:update_own',
  COMMENT_DELETE_OWN = 'comment:delete_own',
  COMMENT_DELETE_ANY = 'comment:delete_any',

  // ─── 8. Storage & Research Assets ──────────────────────────────────────────
  FILE_READ = 'file:read',
  FILE_UPLOAD = 'file:upload',
  FILE_DOWNLOAD = 'file:download',
  FILE_DELETE = 'file:delete',

  // ─── 9. Stickies & Brainstorming Canvas ─────────────────────────────────────
  STICKY_READ = 'sticky:read',
  STICKY_CREATE = 'sticky:create',
  STICKY_UPDATE = 'sticky:update',
  STICKY_DELETE = 'sticky:delete',

  // ─── 10. Experiments ────────────────────────────────────────────────────────
  EXPERIMENT_READ = 'experiment:read',
  EXPERIMENT_CREATE = 'experiment:create',
  EXPERIMENT_UPDATE = 'experiment:update',
  EXPERIMENT_RUN = 'experiment:run',
  EXPERIMENT_DELETE = 'experiment:delete',

  // ─── 11. Chat & AI Research Assistant ──────────────────────────────────────
  CHAT_READ = 'chat:read',
  CHAT_SEND = 'chat:send',
  CHAT_MANAGE = 'chat:manage',
  AI_EXECUTE = 'ai:execute',
  AI_RAG_SEARCH = 'ai:rag_search',
  AI_MANAGE_PROMPTS = 'ai:manage_prompts',

  // Approval is a review decision, not direct Work Item mutation.
  WORK_ITEM_APPROVE = 'work_item:approve',
}
