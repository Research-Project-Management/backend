import {
  AgentErrorSource,
  AgentStopReason,
  ClarificationOptionDto,
  ClarificationQuestionDto,
  EngineCitation,
  FrontendEditorPatchItem,
  FrontendHitlInterrupt,
  FrontendProvenanceItem,
  FrontendResponseWidget,
  FrontendSourceItem,
  HitlInterruptKind,
  TodoItemDto,
  ToolSpillMeta,
} from '../types/engine.type';

const VALID_STOP_REASONS = new Set<AgentStopReason>([
  'completed',
  'timed_out',
  'cancelled',
  'max_steps',
  'interrupted',
  'error',
]);

const VALID_ERROR_SOURCES = new Set<AgentErrorSource>([
  'upstream_llm',
  'backend_api',
  'tool',
  'internal',
]);

export function parseStopReason(
  raw: unknown,
  isError: boolean,
): AgentStopReason {
  if (
    typeof raw === 'string' &&
    VALID_STOP_REASONS.has(raw as AgentStopReason)
  ) {
    return raw as AgentStopReason;
  }
  return isError ? 'error' : 'completed';
}

export function parseErrorSource(raw: unknown): AgentErrorSource | undefined {
  if (
    typeof raw === 'string' &&
    VALID_ERROR_SOURCES.has(raw as AgentErrorSource)
  ) {
    return raw as AgentErrorSource;
  }
  return undefined;
}

const UNSAFE_CLIENT_ERROR_PATTERNS = [
  /[\r\n]/,
  /https?:\/\//i,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
  /\b(?:traceback|file\s+"|errno|prisma|sqlstate|stack\s*trace)\b/i,
  /\bat\s+\S+\s*\(/,
  /[{<]/,
];

export function sanitizeClientErrorMessage(
  raw: unknown,
  fallback = 'AI service encountered an unexpected error. Please try again.',
): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  if (/timeout|timed\s*out/i.test(trimmed)) {
    return 'AI request timed out. Please try again.';
  }
  if (/token[_-\s]*budget|quota/i.test(trimmed)) {
    if (
      trimmed.length <= 160 &&
      !UNSAFE_CLIENT_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed)) &&
      /\s/.test(trimmed)
    ) {
      return trimmed;
    }
    return 'Space AI token quota exhausted. Please try again later.';
  }
  if (/rate[_-\s]*limit|too many requests|\b429\b/i.test(trimmed)) {
    if (
      trimmed.length <= 160 &&
      !UNSAFE_CLIENT_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed)) &&
      /\s/.test(trimmed) &&
      !/^http\s+429$/i.test(trimmed)
    ) {
      return trimmed;
    }
    return 'AI service is temporarily rate-limited. Please try again shortly.';
  }
  if (
    /circuit breaker|econnrefused|econnreset|enotfound|fetch failed|unavailable|\b50[234]\b/i.test(
      trimmed,
    )
  ) {
    return 'AI service is temporarily unavailable. Please try again shortly.';
  }

  if (
    trimmed.length > 160 ||
    UNSAFE_CLIENT_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed))
  ) {
    return fallback;
  }

  return trimmed;
}

export function parseSpillMeta(raw: unknown): ToolSpillMeta | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const spillId = typeof rec.spill_id === 'string' ? rec.spill_id.trim() : '';
  const totalChars = typeof rec.total_chars === 'number' ? rec.total_chars : 0;
  const omittedChars =
    typeof rec.omitted_chars === 'number' ? rec.omitted_chars : 0;
  if (!spillId || totalChars <= 0 || omittedChars <= 0) return undefined;
  return { spillId, totalChars, omittedChars };
}

export function parseJsonObject(raw: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (_err) {
    // Non-JSON payload handled as null by caller.
    return null;
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return null;
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function mapCitationToSourceItem(
  cite: EngineCitation,
): FrontendSourceItem {
  const sourceLabel =
    typeof cite.page === 'number'
      ? `${cite.source_id} (p.${cite.page})`
      : cite.source_id;

  const item: FrontendSourceItem = {
    source: sourceLabel,
  };
  if (cite.evidence_id) item.evidence_id = cite.evidence_id;
  if (cite.source_version) item.source_version = cite.source_version;
  if (cite.locator) item.locator = cite.locator;
  if (cite.evidence_type) item.evidence_type = cite.evidence_type;
  if (
    typeof cite.index === 'number' &&
    Number.isInteger(cite.index) &&
    cite.index > 0
  ) {
    item.index = cite.index;
  }
  if (typeof cite.title === 'string' && cite.title.trim()) {
    item.title = cite.title;
  }
  if (typeof cite.snippet === 'string' && cite.snippet.trim()) {
    item.snippet = cite.snippet;
  }
  if (typeof cite.url === 'string' && cite.url.trim()) {
    item.url = cite.url;
  }
  if (typeof cite.page === 'number') {
    item.page = cite.page;
  }
  return item;
}

export function normalizeRawCitations(raw: unknown): EngineCitation[] {
  if (!Array.isArray(raw)) return [];
  const citations: EngineCitation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const sourceId =
      typeof record.source_id === 'string' && record.source_id.trim()
        ? record.source_id
        : typeof record.source === 'string'
          ? record.source
          : '';
    if (!sourceId) continue;

    citations.push({
      index:
        typeof record.index === 'number' &&
        Number.isInteger(record.index) &&
        record.index > 0
          ? record.index
          : undefined,
      source_id: sourceId,
      evidence_id:
        typeof record.evidence_id === 'string' ? record.evidence_id : undefined,
      source_version:
        typeof record.source_version === 'string'
          ? record.source_version
          : undefined,
      locator: typeof record.locator === 'string' ? record.locator : undefined,
      evidence_type:
        typeof record.evidence_type === 'string'
          ? record.evidence_type
          : undefined,
      source_type:
        typeof record.source_type === 'string' ? record.source_type : undefined,
      title: typeof record.title === 'string' ? record.title : undefined,
      url: typeof record.url === 'string' ? record.url : undefined,
      page: typeof record.page === 'number' ? record.page : undefined,
      snippet: typeof record.snippet === 'string' ? record.snippet : undefined,
    });
  }
  return citations;
}

export function normalizeEditorPatch(
  raw: unknown,
  idx: number,
): FrontendEditorPatchItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const filePath =
    typeof rec.file_path === 'string' && rec.file_path.trim()
      ? rec.file_path.trim()
      : typeof rec.filePath === 'string' && rec.filePath.trim()
        ? rec.filePath.trim()
        : '';
  const searchText =
    typeof rec.search_text === 'string'
      ? rec.search_text
      : typeof rec.searchText === 'string'
        ? rec.searchText
        : '';
  const replaceText =
    typeof rec.replace_text === 'string'
      ? rec.replace_text
      : typeof rec.replaceText === 'string'
        ? rec.replaceText
        : '';
  if (!filePath) return null;

  const warnings = Array.isArray(rec.warnings)
    ? rec.warnings.filter(
        (w): w is string => typeof w === 'string' && w.trim().length > 0,
      )
    : undefined;

  return {
    id:
      typeof rec.id === 'string' && rec.id.trim() ? rec.id : `patch-${idx + 1}`,
    fileId:
      typeof rec.file_id === 'string' && rec.file_id.trim()
        ? rec.file_id
        : typeof rec.fileId === 'string' && rec.fileId.trim()
          ? rec.fileId
          : null,
    filePath,
    kind: typeof rec.kind === 'string' ? rec.kind : 'replace',
    title:
      typeof rec.title === 'string' && rec.title.trim()
        ? rec.title.trim()
        : 'LaTeX Edit',
    ...(typeof rec.rationale === 'string' && rec.rationale.trim()
      ? { rationale: rec.rationale.trim() }
      : {}),
    searchText,
    replaceText,
    ...(typeof rec.from_line === 'number'
      ? { fromLine: rec.from_line }
      : typeof rec.fromLine === 'number'
        ? { fromLine: rec.fromLine }
        : {}),
    ...(typeof rec.to_line === 'number'
      ? { toLine: rec.to_line }
      : typeof rec.toLine === 'number'
        ? { toLine: rec.toLine }
        : {}),
    ...(typeof rec.match_strategy === 'string'
      ? { matchStrategy: rec.match_strategy }
      : typeof rec.matchStrategy === 'string'
        ? { matchStrategy: rec.matchStrategy }
        : {}),
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
  };
}

function normalizeProvenanceList(raw: unknown): FrontendProvenanceItem[] {
  if (!Array.isArray(raw)) return [];
  const items: FrontendProvenanceItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const repo = typeof rec.repo === 'string' ? rec.repo.trim() : '';
    const path = typeof rec.path === 'string' ? rec.path.trim() : '';
    const commitSha =
      typeof rec.commit_sha === 'string' && rec.commit_sha.trim()
        ? rec.commit_sha.trim()
        : typeof rec.commitSha === 'string' && rec.commitSha.trim()
          ? rec.commitSha.trim()
          : '';
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (
      !repo ||
      !path ||
      !commitSha ||
      (!url.startsWith('https://') && !url.startsWith('http://'))
    ) {
      continue;
    }
    items.push({ repo, path, commitSha, url });
  }
  return items;
}

export function mapArtifactsToWidgets(
  rawArtifacts: unknown,
): FrontendResponseWidget[] {
  if (
    !rawArtifacts ||
    typeof rawArtifacts !== 'object' ||
    Array.isArray(rawArtifacts)
  ) {
    return [];
  }
  const artifacts = rawArtifacts as Record<string, unknown>;
  const widgets: FrontendResponseWidget[] = [];

  if (
    Array.isArray(artifacts.editor_patches) &&
    artifacts.editor_patches.length > 0
  ) {
    const patches = artifacts.editor_patches
      .map((item, idx) => normalizeEditorPatch(item, idx))
      .filter((p): p is FrontendEditorPatchItem => p !== null);
    const provenance = normalizeProvenanceList(artifacts.provenance);
    if (patches.length > 0) {
      widgets.push({
        type: 'editor_patches',
        title:
          patches.length === 1 ? 'Proposed LaTeX Edit' : 'Proposed LaTeX Edits',
        patches,
        ...(provenance.length > 0 ? { provenance } : {}),
      });
    }
  }

  if (Array.isArray(artifacts.widgets)) {
    for (const rawWidget of artifacts.widgets) {
      if (
        !rawWidget ||
        typeof rawWidget !== 'object' ||
        Array.isArray(rawWidget)
      ) {
        continue;
      }
      const rec = rawWidget as Record<string, unknown>;
      const wType = typeof rec.type === 'string' ? rec.type : '';
      const wTitle = typeof rec.title === 'string' ? rec.title.trim() : '';
      if (
        wTitle &&
        (wType === 'work_item_overview' ||
          wType === 'metric_summary' ||
          wType === 'editor_patches')
      ) {
        widgets.push(rec);
      }
    }
  }

  if (
    artifacts.revertible_turn &&
    typeof artifacts.revertible_turn === 'object' &&
    !Array.isArray(artifacts.revertible_turn)
  ) {
    const rt = artifacts.revertible_turn as Record<string, unknown>;
    const traceId = typeof rt.trace_id === 'string' ? rt.trace_id.trim() : '';
    const count = typeof rt.count === 'number' ? rt.count : 0;
    const items = Array.isArray(rt.items) ? rt.items : [];
    const spaceId = typeof rt.space_id === 'string' ? rt.space_id.trim() : '';
    if (traceId && count > 0) {
      widgets.push({
        type: 'revertible_turn',
        title: 'Undo AI changes',
        data: {
          traceId,
          ...(spaceId ? { spaceId } : {}),
          count,
          items,
        },
      });
    }
  }

  return widgets;
}

const VALID_TODO_STATUSES = new Set<TodoItemDto['status']>([
  'pending',
  'in_progress',
  'completed',
]);

export function normalizeTodoItems(raw: unknown): TodoItemDto[] {
  if (!Array.isArray(raw)) return [];
  const items: TodoItemDto[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const content = typeof rec.content === 'string' ? rec.content.trim() : '';
    const status =
      typeof rec.status === 'string' &&
      VALID_TODO_STATUSES.has(rec.status as TodoItemDto['status'])
        ? (rec.status as TodoItemDto['status'])
        : 'pending';
    if (content) {
      items.push({ content, status });
    }
  }
  return items;
}

function normalizeClarificationQuestions(
  raw: unknown,
): ClarificationQuestionDto[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ClarificationQuestionDto[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const rec = asRecord(raw[i]);
    if (!rec) continue;
    const question =
      typeof rec.question === 'string' ? rec.question.trim() : '';
    if (!question) continue;
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : `q-${i + 1}`;
    const header =
      typeof rec.header === 'string' && rec.header.trim()
        ? rec.header.trim()
        : undefined;
    const options: ClarificationOptionDto[] = Array.isArray(rec.options)
      ? rec.options
          .map((o): ClarificationOptionDto | null => {
            const oRec = asRecord(o);
            if (!oRec || typeof oRec.label !== 'string' || !oRec.label.trim()) {
              return null;
            }
            return {
              label: oRec.label.trim(),
              ...(typeof oRec.description === 'string' &&
              oRec.description.trim()
                ? { description: oRec.description.trim() }
                : {}),
            };
          })
          .filter((o): o is ClarificationOptionDto => o !== null)
      : [];
    out.push({
      id,
      question,
      ...(header ? { header } : {}),
      ...(options.length > 0 ? { options } : {}),
      ...(rec.multi_select === true || rec.multiSelect === true
        ? { multiSelect: true }
        : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeHitlInterrupts(
  rawInterrupts: unknown[],
): FrontendHitlInterrupt[] {
  return rawInterrupts.map((entry, idx) => {
    const rec = asRecord(entry) ?? {};
    const rawKind = typeof rec.kind === 'string' ? rec.kind : '';
    const kind: HitlInterruptKind =
      rawKind === 'clarification' || rawKind === 'plan_review'
        ? rawKind
        : 'approval';
    const questions = normalizeClarificationQuestions(rec.questions);
    const plan =
      typeof rec.plan === 'string' && rec.plan.trim()
        ? rec.plan.trim()
        : undefined;
    const nestedRequests = Array.isArray(rec.action_requests)
      ? rec.action_requests
      : null;
    const firstReq = nestedRequests ? asRecord(nestedRequests[0]) : null;

    const tool =
      (typeof rec.tool === 'string' && rec.tool) ||
      (typeof rec.name === 'string' && rec.name) ||
      (typeof firstReq?.name === 'string' && firstReq.name) ||
      undefined;

    const args =
      asRecord(rec.args) ||
      asRecord(rec.arguments) ||
      asRecord(firstReq?.args) ||
      asRecord(firstReq?.arguments) ||
      undefined;

    const description =
      (typeof rec.description === 'string' && rec.description) ||
      (typeof firstReq?.description === 'string' && firstReq.description) ||
      undefined;

    const rawAllowed = Array.isArray(rec.allowedDecisions)
      ? rec.allowedDecisions
      : Array.isArray(rec.allowed_decisions)
        ? rec.allowed_decisions
        : ['approve', 'reject'];

    const allowedDecisions = rawAllowed.filter(
      (d): d is 'approve' | 'reject' | 'edit' =>
        d === 'approve' || d === 'reject' || d === 'edit',
    );

    const id =
      (typeof rec.id === 'string' && rec.id) ||
      (typeof rec.interrupt_id === 'string' && rec.interrupt_id) ||
      `hitl-${idx}-${tool ?? kind}`;

    return {
      id,
      kind,
      ...(tool ? { tool } : {}),
      ...(description ? { description } : {}),
      ...(args ? { args } : {}),
      ...(questions ? { questions } : {}),
      ...(plan ? { plan } : {}),
      allowedDecisions:
        allowedDecisions.length > 0 ? allowedDecisions : ['approve', 'reject'],
    };
  });
}
