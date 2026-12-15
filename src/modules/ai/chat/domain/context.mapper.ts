import type {
  EngineChatRequest,
  EngineMessage,
  EngineResumeRequest,
} from '../../engine/types/engine.type';
import { AI_CONTEXT_CHAR_LIMITS } from '../../ai.constant';
import type {
  EnrichedAttachedSource,
  LlmOverridePayload,
  UserProfileContext,
} from '../../access/types/access.type';
import type {
  ClientTurnContextDto,
  QueryDto,
  ResumeDto,
} from '../dto/query.dto';
import {
  sanitizeMessageContent,
  sanitizeMessageRole,
} from '../mappers/session.mapper';
import { sanitizeReaderContext } from './reader-context.mapper';
import { isSafeExternalUrl } from './url.validator';

export { isSafeExternalUrl, isSafeExternalUrl as isSafeByokBaseUrl };

export function resolveRequestedModelId(
  modelId?: string | null,
): string | undefined {
  if (typeof modelId !== 'string') return undefined;
  const trimmed = modelId.trim();
  return trimmed && trimmed !== 'auto' ? trimmed : undefined;
}

export function sanitizeLlmOverride(
  override?: LlmOverridePayload | null,
): LlmOverridePayload | null {
  if (!override || typeof override.api_key !== 'string') {
    return null;
  }
  const apiKey = override.api_key.trim();
  if (!apiKey) return null;

  const model =
    typeof override.model === 'string' && override.model.trim()
      ? override.model.trim()
      : undefined;
  const rawBaseUrl =
    typeof override.base_url === 'string' ? override.base_url.trim() : '';

  if (rawBaseUrl && !isSafeExternalUrl(rawBaseUrl)) {
    return null;
  }

  return {
    api_key: apiKey,
    ...(typeof override.credential_id === 'string' &&
    override.credential_id.trim()
      ? { credential_id: override.credential_id.trim() }
      : {}),
    ...(model ? { model } : {}),
    ...(rawBaseUrl ? { base_url: rawBaseUrl } : {}),
  };
}

function cleanStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const MAX_TURN_IMAGES = 4;

function cleanImageAttachments(
  value: unknown,
): Array<{ name: string; data_url: string }> | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Array<{ name: string; data_url: string }> = [];
  for (const item of value) {
    if (out.length >= MAX_TURN_IMAGES) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawUrl = typeof rec.data_url === 'string' ? rec.data_url.trim() : '';
    if (!rawUrl || rawUrl.length > 4_000_000) continue;
    if (!SAFE_IMAGE_DATA_URL_RE.test(rawUrl) && !isSafeExternalUrl(rawUrl)) {
      continue;
    }
    const name =
      typeof rec.name === 'string' && rec.name.trim()
        ? rec.name.trim().slice(0, 120)
        : `image-${out.length + 1}`;
    out.push({ name, data_url: rawUrl });
  }
  return out.length > 0 ? out : undefined;
}

export function extractClientTurnOptions(
  raw?: ClientTurnContextDto | null,
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  const autonomy =
    typeof raw.autonomy_level === 'string'
      ? raw.autonomy_level.trim().toLowerCase()
      : '';
  if (
    autonomy === 'supervised' ||
    autonomy === 'balanced' ||
    autonomy === 'autonomous'
  ) {
    out.autonomy_level = autonomy;
  }
  if (typeof raw.plan_mode === 'boolean') {
    out.plan_mode = raw.plan_mode;
  }
  if (typeof raw.preset_id === 'string' && raw.preset_id.trim()) {
    out.preset_id = raw.preset_id.trim();
  }
  if (typeof raw.search_mode === 'string' && raw.search_mode.trim()) {
    out.search_mode = raw.search_mode.trim();
  }
  if (typeof raw.scope_type === 'string' && raw.scope_type.trim()) {
    out.scope_type = raw.scope_type.trim();
  }
  const sourceTypes = cleanStringList(raw.source_types);
  if (sourceTypes) out.source_types = sourceTypes;
  const allowedDomains = cleanStringList(raw.allowed_domains);
  if (allowedDomains) out.allowed_domains = allowedDomains;
  const blockedDomains = cleanStringList(raw.blocked_domains);
  if (blockedDomains) out.blocked_domains = blockedDomains;
  const targetUrls = cleanStringList(raw.target_urls);
  if (targetUrls) out.target_urls = targetUrls;
  const images = cleanImageAttachments(raw.images);
  if (images) out.images = images;
  if (typeof raw.active_module === 'string' && raw.active_module.trim()) {
    out.active_module = raw.active_module.trim().slice(0, 64);
  }
  if (
    raw.experiments &&
    typeof raw.experiments === 'object' &&
    !Array.isArray(raw.experiments)
  ) {
    const exp = raw.experiments as Record<string, unknown>;
    const sanitizedExp: Record<string, unknown> = {};
    if (typeof exp.active_view === 'string' && exp.active_view.trim()) {
      sanitizedExp.active_view = exp.active_view.trim().slice(0, 64);
    }
    if (
      typeof exp.selected_group_id === 'string' &&
      exp.selected_group_id.trim()
    ) {
      sanitizedExp.selected_group_id = exp.selected_group_id
        .trim()
        .slice(0, 64);
    }
    if (typeof exp.active_run_id === 'string' && exp.active_run_id.trim()) {
      sanitizedExp.active_run_id = exp.active_run_id.trim().slice(0, 64);
    }
    const selectedRunIds = cleanStringList(exp.selected_run_ids);
    if (selectedRunIds) {
      sanitizedExp.selected_run_ids = selectedRunIds.slice(0, 30);
    }
    if (Object.keys(sanitizedExp).length > 0) {
      out.experiments = sanitizedExp;
    }
  }
  const readerContext = sanitizeReaderContext(raw.reader_context);
  if (readerContext) {
    out.reader_context = readerContext;
  }
  return out;
}

interface NormalizedUserMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: unknown;
  sources?: unknown;
}

export function extractNormalizedMessages(
  dto: QueryDto,
): NormalizedUserMessage[] {
  if (Array.isArray(dto.messages) && dto.messages.length > 0) {
    return dto.messages.map((m) => ({
      role: sanitizeMessageRole(m.role),
      content: sanitizeMessageContent(m.content),
      ...(m.attachments !== undefined ? { attachments: m.attachments } : {}),
      ...(m.sources !== undefined ? { sources: m.sources } : {}),
    }));
  }
  if (dto.query && dto.query.trim()) {
    return [
      {
        role: 'user',
        content: sanitizeMessageContent(dto.query),
      },
    ];
  }
  return [{ role: 'user', content: '' }];
}

export function normalizeIntentHint(
  rawHint: string | undefined,
  hasDocuments: boolean,
  hasAllowedDomains: boolean,
): string | null {
  const hint = (rawHint || '').trim().toLowerCase();
  if (!hint) return null;
  if (hint === 'rag' || hint === 'paper_rag_qa' || hint === 'rag_agent') {
    return 'rag_agent';
  }
  if (hint === 'web_search' || hint === 'web_search_agent') {
    return 'web_search_agent';
  }
  if (hint === 'library' || hint === 'library_agent') {
    return 'library_agent';
  }
  if (hint === 'editor' || hint === 'editor_agent' || hint === 'latex_editor') {
    return 'editor_agent';
  }
  if (hint === 'project_agent') {
    return 'project_agent';
  }
  if (hint === 'experiment_agent') {
    return 'experiment_agent';
  }
  if (hint === 'experiment' || hint === 'experiments') {
    return !hasDocuments && !hasAllowedDomains ? 'experiment_agent' : null;
  }
  if (
    hint === 'project' ||
    hint === 'work_item' ||
    hint === 'work_item_agent' ||
    hint === 'workspace_agent'
  ) {
    return !hasDocuments && !hasAllowedDomains ? 'project_agent' : null;
  }
  if (hint === 'latex') {
    return !hasDocuments && !hasAllowedDomains ? 'editor_agent' : null;
  }
  if (hint === 'direct' || hint === 'chat') {
    return !hasDocuments && !hasAllowedDomains ? 'direct' : null;
  }
  return null;
}

export function buildEngineChatRequest(params: {
  userId: string;
  spaceId: string;
  projectId?: string | null;
  chatId?: string | null;
  pageId?: string | null;
  documentIds?: string[];
  enrichedSources?: EnrichedAttachedSource[];
  dto: QueryDto;
  prependSystemMessage?: string;
  delegationToken?: string;
  llmOverride?: LlmOverridePayload | null;
  userProfile?: UserProfileContext | null;
}): EngineChatRequest {
  const { dto } = params;
  const normalizedMsgs = extractNormalizedMessages(dto);
  const engineMessages: EngineMessage[] = normalizedMsgs.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  if (params.prependSystemMessage) {
    engineMessages.unshift({
      role: 'system',
      content: params.prependSystemMessage,
    });
  }

  const documentIds = params.documentIds ?? dto.documentIds ?? [];
  const pageId = params.pageId ?? dto.pageId ?? null;
  const webSearchSites = dto.webSearchSites ?? [];
  const clientTurnOptions = extractClientTurnOptions(dto.context);

  const rawDocStructure = dto.documentStructure;
  const documentStructure = (
    typeof rawDocStructure === 'string'
      ? rawDocStructure
      : Array.isArray(rawDocStructure) ||
          (rawDocStructure && typeof rawDocStructure === 'object')
        ? JSON.stringify(rawDocStructure)
        : ''
  ).slice(0, AI_CONTEXT_CHAR_LIMITS.DOCUMENT_STRUCTURE);

  const fileContent = (dto.fileContent || '').slice(
    0,
    AI_CONTEXT_CHAR_LIMITS.FILE_CONTENT,
  );
  const selection = (dto.selection || '').slice(
    0,
    AI_CONTEXT_CHAR_LIMITS.SELECTION,
  );
  const cursorContext = (dto.cursorContext || '').slice(
    0,
    AI_CONTEXT_CHAR_LIMITS.CURSOR_CONTEXT,
  );
  const contextBefore = (dto.contextBefore || '').slice(
    0,
    AI_CONTEXT_CHAR_LIMITS.CONTEXT_BEFORE,
  );
  const contextAfter = (dto.contextAfter || '').slice(
    0,
    AI_CONTEXT_CHAR_LIMITS.CONTEXT_AFTER,
  );
  const currentSection = (dto.currentSection || '').slice(
    0,
    AI_CONTEXT_CHAR_LIMITS.CURRENT_SECTION,
  );
  const currentEnvironment = (dto.currentEnvironment || '').slice(
    0,
    AI_CONTEXT_CHAR_LIMITS.CURRENT_ENVIRONMENT,
  );
  const documentStructureSummary = (dto.documentStructureSummary || '').slice(
    0,
    AI_CONTEXT_CHAR_LIMITS.DOCUMENT_STRUCTURE_SUMMARY,
  );

  const context: Record<string, unknown> = {
    ...clientTurnOptions,
    user_id: params.userId,
    scope_type:
      clientTurnOptions.scope_type ??
      (params.projectId ? 'project' : 'personal'),
  };
  if (params.enrichedSources && params.enrichedSources.length > 0) {
    context.attached_sources = params.enrichedSources;
  }
  if (pageId) context.page_id = pageId;
  if (params.projectId) context.project_id = params.projectId;
  if (documentIds.length > 0) context.document_ids = documentIds;
  if (webSearchSites.length > 0 && !context.allowed_domains) {
    context.allowed_domains = webSearchSites;
  }
  if (dto.filename) context.filename = dto.filename;
  if (dto.activeFileId) context.active_file_id = dto.activeFileId;
  if (dto.activeFilePath) context.active_file_path = dto.activeFilePath;
  if (dto.cursorLine !== undefined) context.cursor_line = dto.cursorLine;
  if (dto.cursorColumn !== undefined) context.cursor_column = dto.cursorColumn;
  if (fileContent) context.file_content = fileContent;
  if (selection) context.selection = selection;
  if (dto.userSelection !== undefined && dto.userSelection !== null) {
    context.user_selection = dto.userSelection;
  }
  if (cursorContext) context.cursor_context = cursorContext;
  if (dto.selectionStartLine !== undefined) {
    context.selection_start_line = dto.selectionStartLine;
  }
  if (dto.selectionStartColumn !== undefined) {
    context.selection_start_column = dto.selectionStartColumn;
  }
  if (dto.selectionEndLine !== undefined) {
    context.selection_end_line = dto.selectionEndLine;
  }
  if (dto.selectionEndColumn !== undefined) {
    context.selection_end_column = dto.selectionEndColumn;
  }
  if (contextBefore) context.context_before = contextBefore;
  if (contextAfter) context.context_after = contextAfter;
  if (currentSection) context.current_section = currentSection;
  if (currentEnvironment) context.current_environment = currentEnvironment;
  if (documentStructureSummary) {
    context.document_structure_summary = documentStructureSummary;
  }
  if (dto.compileErrors !== undefined && dto.compileErrors !== null) {
    context.compile_errors = dto.compileErrors;
  }
  if (documentStructure) context.document_structure = documentStructure;
  if (dto.useRag !== undefined) context.use_rag = dto.useRag;

  const safeLlmOverride = sanitizeLlmOverride(params.llmOverride);
  if (safeLlmOverride) {
    context.llm_override = safeLlmOverride;
  }
  if (params.userProfile) {
    context.user_profile = params.userProfile;
  }

  const allowedDomains = Array.isArray(context.allowed_domains)
    ? context.allowed_domains
    : [];
  const hasExternalSearch =
    allowedDomains.length > 0 ||
    (typeof context.search_mode === 'string' &&
      context.search_mode.trim().length > 0);
  const resolvedIntent = normalizeIntentHint(
    dto.intentHint,
    documentIds.length > 0,
    hasExternalSearch,
  );
  const requestedModelId = resolveRequestedModelId(dto.modelId);

  return {
    messages: engineMessages,
    space_id: params.spaceId,
    chat_id: params.chatId || null,
    stateless: !params.chatId,
    page_id: pageId,
    document_ids: documentIds,
    intent_hint: resolvedIntent,
    ...(requestedModelId ? { model_id: requestedModelId } : {}),
    context,
    ...(params.delegationToken
      ? { delegation_token: params.delegationToken }
      : {}),
  };
}

export function buildEngineResumeRequest(params: {
  userId: string;
  spaceId: string;
  projectId?: string | null;
  chatId: string;
  pageId?: string | null;
  documentIds: string[];
  dto: ResumeDto;
  delegationToken?: string;
  llmOverride?: LlmOverridePayload | null;
  userProfile?: UserProfileContext | null;
}): EngineResumeRequest {
  const context: Record<string, unknown> = {
    user_id: params.userId,
    ...(params.dto.autonomyLevel
      ? { autonomy_level: params.dto.autonomyLevel }
      : {}),
  };
  if (params.projectId) {
    context.project_id = params.projectId;
  }
  const safeLlmOverride = sanitizeLlmOverride(params.llmOverride);
  if (safeLlmOverride) {
    context.llm_override = safeLlmOverride;
  }
  if (params.userProfile) {
    context.user_profile = params.userProfile;
  }
  const requestedModelId = resolveRequestedModelId(params.dto.modelId);

  return {
    decision: params.dto.decision,
    space_id: params.spaceId,
    chat_id: params.chatId,
    page_id: params.pageId ?? null,
    document_ids: params.documentIds,
    ...(requestedModelId ? { model_id: requestedModelId } : {}),
    context,
    ...(params.delegationToken
      ? { delegation_token: params.delegationToken }
      : {}),
  };
}

export function formatPaperGroundingPrompt(paper: {
  title?: string;
  authors?: string[] | string;
  year?: number | string;
  doi?: string;
  arxivId?: string;
  venue?: string;
  pageCount?: number;
  citationCount?: number;
  abstract?: string;
}): string {
  const authorsStr = Array.isArray(paper.authors)
    ? paper.authors.join(', ')
    : paper.authors || '';
  const fields: string[] = [
    `Title: "${paper.title || 'Untitled'}"`,
    `Authors: "${authorsStr}"`,
    `Year: ${paper.year || 'N/A'}`,
    `DOI: ${paper.doi || 'N/A'}`,
  ];
  if (paper.arxivId) fields.push(`arXiv: ${paper.arxivId}`);
  if (paper.venue) fields.push(`Venue: "${paper.venue}"`);
  if (typeof paper.pageCount === 'number' && paper.pageCount > 0) {
    fields.push(`Total Pages: ${paper.pageCount}`);
  }
  if (typeof paper.citationCount === 'number' && paper.citationCount >= 0) {
    fields.push(`Recorded Citation Count: ${paper.citationCount}`);
  }
  return `Paper Context: ${fields.join(', ')}.\nAbstract: ${paper.abstract || 'N/A'}`;
}
