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
import { sanitizeMessageContent, sanitizeMessageRole } from '../mappers/session.mapper';

export function resolveRequestedModelId(
  modelId?: string | null,
): string | undefined {
  if (typeof modelId !== 'string') return undefined;
  const trimmed = modelId.trim();
  return trimmed && trimmed !== 'auto' ? trimmed : undefined;
}

const RESERVED_NON_PUBLIC_TLDS = new Set([
  'local',
  'localhost',
  'internal',
  'lan',
  'home',
  'corp',
  'intranet',
  'localdomain',
  'docker',
  'cluster',
  'svc',
  'invalid',
  'test',
  'example',
  'onion',
]);

function isPrivateOrReservedIpv4(octets: number[]): boolean {
  if (octets.length !== 4) return true;
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isUnsafeIpv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase().split('%')[0];
  if (host === '::' || host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '0:0:0:0:0:0:0:0') {
    return true;
  }
  // Unique local fc00::/7 (fc.. or fd..) and link-local fe80::/10 (fe8.. - feb..)
  if (/^f[cd][0-9a-f]{0,2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) {
    return true;
  }
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or normalized ::ffff:7f00:1)
  if (host.startsWith('::ffff:')) {
    const tail = host.slice('::ffff:'.length);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) {
      return isPrivateOrReservedIpv4(tail.split('.').map(Number));
    }
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      return isPrivateOrReservedIpv4([
        (hi >> 8) & 0xff,
        hi & 0xff,
        (lo >> 8) & 0xff,
        lo & 0xff,
      ]);
    }
    return true;
  }
  return false;
}

export function isSafeByokBaseUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (_err) {
    // Malformed URL cannot be used as BYOK endpoint
    return false;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }

  const rawHostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!rawHostname) return false;

  // Bracketed IPv6 literal from URL.hostname
  if (rawHostname.startsWith('[') && rawHostname.endsWith(']')) {
    const ipv6 = rawHostname.slice(1, -1);
    return !isUnsafeIpv6(ipv6);
  }
  if (rawHostname.includes(':')) {
    return !isUnsafeIpv6(rawHostname);
  }

  if (
    rawHostname === 'localhost' ||
    rawHostname.endsWith('.localhost') ||
    rawHostname === 'host.docker.internal' ||
    rawHostname.endsWith('.docker.internal')
  ) {
    return false;
  }

  // IPv4 literal check
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(rawHostname)) {
    const octets = rawHostname.split('.').map(Number);
    return !isPrivateOrReservedIpv4(octets);
  }
  // Reject partially numeric / octal-like hostnames whose final label is numeric
  const labels = rawHostname.split('.');
  if (labels.length < 2 || labels.some((label) => !label)) {
    return false;
  }

  const tld = labels[labels.length - 1];
  if (RESERVED_NON_PUBLIC_TLDS.has(tld)) {
    return false;
  }
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld)) {
    return false;
  }

  return true;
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

  if (rawBaseUrl && !isSafeByokBaseUrl(rawBaseUrl)) {
    return null;
  }

  return {
    api_key: apiKey,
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
      clientTurnOptions.scope_type ?? (params.projectId ? 'project' : 'personal'),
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
  const resolvedIntent = normalizeIntentHint(
    dto.intentHint,
    documentIds.length > 0,
    allowedDomains.length > 0,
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
