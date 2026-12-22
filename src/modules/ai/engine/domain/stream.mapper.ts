import {
  EngineChatResponse,
  FluxClientSseEvent,
  TranslatedSseFrame,
} from '../types/engine.type';
import {
  asRecord,
  asStringArray,
  mapArtifactsToWidgets,
  mapCitationToSourceItem,
  normalizeEditorPatch,
  normalizeHitlInterrupts,
  normalizeRawCitations,
  normalizeTodoItems,
  parseErrorSource,
  parseJsonObject,
  parseSpillMeta,
  parseStopReason,
  sanitizeClientErrorMessage,
} from './payload.normalizer';

export {
  mapArtifactsToWidgets,
  mapCitationToSourceItem,
  normalizeRawCitations,
  sanitizeClientErrorMessage,
};

interface RawSseEvent {
  event: string;
  data: string;
}

export function encodeSseEvent(event: FluxClientSseEvent): string {
  const idPrefix = typeof event.seq === 'number' ? `id: ${event.seq}\n` : '';
  return `${idPrefix}data: ${JSON.stringify(event)}\n\n`;
}

export class SseFrameParser {
  private readonly decoder = new TextDecoder('utf-8');
  private buffer = '';

  feed(chunk: Buffer | Uint8Array): RawSseEvent[] {
    const text = this.decoder.decode(chunk, { stream: true });
    return this.extractFrames(text);
  }

  flush(): RawSseEvent[] {
    const remaining = this.decoder.decode();
    return this.extractFrames(remaining, true);
  }

  private extractFrames(input: string, forceFlush = false): RawSseEvent[] {
    const normalized = input.replace(/\r\n/g, '\n');
    this.buffer += normalized;

    const blocks = this.buffer.split('\n\n');
    if (forceFlush) {
      this.buffer = '';
    } else {
      this.buffer = blocks.pop() ?? '';
    }

    const events: RawSseEvent[] = [];
    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed) continue;

      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of trimmed.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim() || 'message';
        } else if (line.startsWith('data:')) {
          const val = line.slice(5);
          dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
        }
      }

      if (dataLines.length > 0) {
        events.push({
          event: eventName,
          data: dataLines.join('\n'),
        });
      }
    }

    return events;
  }
}

export function translateEngineSseFrame(
  eventName: string,
  rawData: string,
): TranslatedSseFrame {
  if (rawData === '[DONE]') {
    return { clientFrames: [encodeSseEvent({ type: 'done' })], finished: true };
  }

  const payload = parseJsonObject(rawData);
  const seqField = typeof payload?.seq === 'number' ? { seq: payload.seq } : {};

  switch (eventName) {
    case 'run.started': {
      const traceId =
        typeof payload?.trace_id === 'string' && payload.trace_id.trim()
          ? payload.trace_id.trim()
          : undefined;
      return {
        clientFrames: traceId
          ? [encodeSseEvent({ type: 'meta', traceId })]
          : [],
      };
    }

    case 'agent.routed': {
      const targets = asStringArray(payload?.targets);
      const mode = typeof payload?.mode === 'string' ? payload.mode : 'direct';
      const routeLabel = targets.join(',');
      const hasHandoff = targets.length > 0;
      const frames = [
        encodeSseEvent({
          type: 'meta',
          agent: routeLabel || mode,
          intent: mode,
          ...(!hasHandoff ? seqField : {}),
        }),
      ];
      if (hasHandoff) {
        frames.push(
          encodeSseEvent({
            type: 'agent-handoff',
            to: routeLabel,
            parallel: targets.length > 1,
            ...seqField,
          }),
        );
      }
      return { clientFrames: frames, route: routeLabel || mode };
    }

    case 'agent.started': {
      const agent =
        typeof payload?.agent === 'string' ? payload.agent : undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'thinking',
            ...(agent ? { agent } : {}),
            ...seqField,
          }),
        ],
      };
    }

    case 'agent.finished': {
      const agent =
        typeof payload?.agent === 'string' ? payload.agent : undefined;
      const isError = payload?.status === 'error';
      const stopReason = parseStopReason(payload?.stop_reason, isError);
      const errorSource = parseErrorSource(payload?.error_source);
      const error =
        typeof payload?.error === 'string' && payload.error.trim()
          ? payload.error.trim()
          : undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'agent-done',
            ...(agent ? { agent } : {}),
            status: isError ? 'error' : 'done',
            stopReason,
            ...(errorSource ? { errorSource } : {}),
            ...(error ? { error } : {}),
            ...seqField,
          }),
        ],
      };
    }

    case 'tool.called': {
      const tool = typeof payload?.tool === 'string' ? payload.tool : 'tool';
      const callId =
        typeof payload?.call_id === 'string' && payload.call_id.trim()
          ? payload.call_id.trim()
          : undefined;
      const agent =
        typeof payload?.agent === 'string' ? payload.agent : undefined;
      const input = asRecord(payload?.input) ?? undefined;
      const seq = typeof payload?.seq === 'number' ? payload.seq : undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'tool-start',
            tool,
            ...(callId ? { callId } : {}),
            ...(agent ? { agent } : {}),
            ...(input ? { input } : {}),
            ...(seq !== undefined ? { seq } : {}),
          }),
        ],
      };
    }

    case 'tool.completed': {
      const tool = typeof payload?.tool === 'string' ? payload.tool : 'tool';
      const callId =
        typeof payload?.call_id === 'string' && payload.call_id.trim()
          ? payload.call_id.trim()
          : undefined;
      const agent =
        typeof payload?.agent === 'string' ? payload.agent : undefined;
      const isError = payload?.status === 'error';
      const error =
        typeof payload?.error === 'string' && payload.error.trim()
          ? payload.error.trim()
          : undefined;
      const spilled = parseSpillMeta(payload?.spilled);
      const advisory =
        typeof payload?.advisory === 'string' && payload.advisory.trim()
          ? payload.advisory.trim()
          : undefined;
      const seq = typeof payload?.seq === 'number' ? payload.seq : undefined;
      const output =
        payload?.output &&
        typeof payload.output === 'object' &&
        !Array.isArray(payload.output)
          ? (payload.output as Record<string, unknown>)
          : undefined;
      const widgets = Array.isArray(payload?.widgets)
        ? payload.widgets
        : undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'tool-end',
            tool,
            ...(callId ? { callId } : {}),
            ...(agent ? { agent } : {}),
            status: isError ? 'error' : 'done',
            ...(error ? { error } : {}),
            ...(output !== undefined ? { output } : {}),
            ...(widgets ? { widgets } : {}),
            ...(spilled ? { spilled } : {}),
            ...(advisory ? { advisory } : {}),
            ...(seq !== undefined ? { seq } : {}),
          }),
        ],
      };
    }

    case 'block.start': {
      const index = typeof payload?.index === 'number' ? payload.index : 0;
      const blockType =
        payload?.block_type === 'reasoning' ? 'reasoning' : 'text';
      const seq = typeof payload?.seq === 'number' ? payload.seq : undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'block-start',
            index,
            blockType,
            ...(seq !== undefined ? { seq } : {}),
          }),
        ],
      };
    }

    case 'block.end': {
      const index = typeof payload?.index === 'number' ? payload.index : 0;
      const blockType =
        payload?.block_type === 'reasoning' ? 'reasoning' : 'text';
      const text = typeof payload?.text === 'string' ? payload.text : undefined;
      const seq = typeof payload?.seq === 'number' ? payload.seq : undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'block-end',
            index,
            blockType,
            ...(text !== undefined ? { text } : {}),
            ...(seq !== undefined ? { seq } : {}),
          }),
        ],
      };
    }

    case 'todo.updated': {
      const todos = normalizeTodoItems(payload?.todos);
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'todo-update',
            todos,
            ...seqField,
          }),
        ],
      };
    }

    case 'editor.patch_preview': {
      const patch = normalizeEditorPatch(payload?.patch, 0);
      if (!patch) return { clientFrames: [] };
      const agent =
        typeof payload?.agent === 'string' ? payload.agent : 'editor_agent';
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'editor-patch-preview',
            agent,
            patch,
            ...(typeof payload?.total_patches === 'number'
              ? { totalPatches: payload.total_patches }
              : {}),
            ...seqField,
          }),
        ],
      };
    }

    case 'reasoning.delta': {
      const delta = typeof payload?.delta === 'string' ? payload.delta : '';
      if (!delta) return { clientFrames: [] };
      const index =
        typeof payload?.index === 'number' ? payload.index : undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'reasoning-delta',
            delta,
            ...(index !== undefined ? { index } : {}),
            ...seqField,
          }),
        ],
      };
    }

    case 'text.delta': {
      const delta = typeof payload?.delta === 'string' ? payload.delta : '';
      if (!delta) return { clientFrames: [] };
      const index =
        typeof payload?.index === 'number' ? payload.index : undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'text-delta',
            delta,
            ...(index !== undefined ? { index } : {}),
            ...seqField,
          }),
        ],
        deltaText: delta,
      };
    }

    case 'hitl.interrupted': {
      const rawInterrupts = Array.isArray(payload?.interrupts)
        ? payload.interrupts
        : [];
      const interrupts = normalizeHitlInterrupts(rawInterrupts);
      const interruptId = interrupts[0]?.id ?? `hitl-${Date.now()}`;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'hitl-interrupt',
            interruptId,
            interrupts,
          }),
          encodeSseEvent({ type: 'done', ...seqField }),
        ],
        interrupts: rawInterrupts,
        finished: true,
      };
    }

    case 'run.finished': {
      const route =
        typeof payload?.route === 'string' ? payload.route : 'direct';
      const traceId =
        typeof payload?.trace_id === 'string' && payload.trace_id.trim()
          ? payload.trace_id.trim()
          : undefined;
      const citations = normalizeRawCitations(payload?.citations);
      const sources = citations.map(mapCitationToSourceItem);
      const rawArtifacts = asRecord(payload?.artifacts) ?? undefined;
      const widgets = mapArtifactsToWidgets(rawArtifacts);
      const response = asRecord(payload?.response) ?? undefined;
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'meta',
            agent: route,
            ...(traceId ? { traceId } : {}),
            sources,
            ...(response ? { response } : {}),
            ...(widgets.length > 0 ? { widgets } : {}),
          }),
          encodeSseEvent({ type: 'done', ...seqField }),
        ],
        route,
        citations,
        ...(rawArtifacts ? { artifacts: rawArtifacts } : {}),
        ...(response ? { response } : {}),
        ...(widgets.length > 0 ? { widgets } : {}),
        finished: true,
      };
    }

    case 'run.cancelled': {
      const rawArtifacts = asRecord(payload?.artifacts) ?? undefined;
      const widgets = mapArtifactsToWidgets(rawArtifacts);
      return {
        clientFrames: [
          ...(widgets.length > 0
            ? [encodeSseEvent({ type: 'meta', widgets })]
            : []),
          encodeSseEvent({ type: 'done', ...seqField }),
        ],
        ...(rawArtifacts ? { artifacts: rawArtifacts } : {}),
        ...(widgets.length > 0 ? { widgets } : {}),
        cancelled: true,
        finished: true,
      };
    }

    case 'run.error': {
      const rawError =
        typeof payload?.message === 'string'
          ? payload.message
          : typeof payload?.error === 'string'
            ? payload.error
            : '';
      const errorMessage = sanitizeClientErrorMessage(
        rawError,
        'AI runtime stream error',
      );
      const errorSource = parseErrorSource(payload?.error_source);
      const stopReason = parseStopReason(payload?.stop_reason, true);
      return {
        clientFrames: [
          encodeSseEvent({
            type: 'agent-done',
            status: 'error',
            stopReason,
            ...(errorSource ? { errorSource } : {}),
            error: errorMessage,
          }),
          encodeSseEvent({ type: 'error', message: errorMessage }),
          encodeSseEvent({ type: 'done', ...seqField }),
        ],
        finished: true,
      };
    }

    default:
      return { clientFrames: [] };
  }
}

export function normalizeEngineChatResponse(
  raw: Record<string, unknown>,
): EngineChatResponse {
  const response = asRecord(raw.response) ?? {};
  const rawBlocks = Array.isArray(response.blocks) ? response.blocks : [];
  const content = rawBlocks
    .map((block) => {
      if (!block || typeof block !== 'object' || Array.isArray(block))
        return '';
      const value = (block as Record<string, unknown>).content;
      return typeof value === 'string' ? value : '';
    })
    .filter(Boolean)
    .join('\n\n');
  const citations = normalizeRawCitations(response.citations);
  const sources = citations.map(mapCitationToSourceItem);
  const artifacts =
    response.artifacts &&
    typeof response.artifacts === 'object' &&
    !Array.isArray(response.artifacts)
      ? (response.artifacts as Record<string, unknown>)
      : undefined;
  const widgets = mapArtifactsToWidgets(artifacts);
  const provenance = asRecord(response.provenance);
  return {
    content,
    route: typeof response.route === 'string' ? response.route : 'direct',
    status: response.status === 'interrupted' ? 'interrupted' : 'completed',
    citations,
    response,
    sources,
    ...(artifacts ? { artifacts } : {}),
    ...(widgets.length > 0 ? { widgets } : {}),
    interrupts: Array.isArray(response.interrupts) ? response.interrupts : [],
    usage:
      response.usage && typeof response.usage === 'object'
        ? (response.usage as Record<string, unknown>)
        : {},
    stateless:
      typeof response.stateless === 'boolean' ? response.stateless : undefined,
    trace_id:
      typeof provenance?.trace_id === 'string' ? provenance.trace_id : '',
  };
}
