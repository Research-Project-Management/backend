import { mapCitationToSourceItem } from './stream.mapper';
import type {
  EngineCitation,
  FrontendResponseWidget,
  StreamCompletionResult,
  TranslatedSseFrame,
} from '../types/engine.type';

/**
 * Pure O(N) accumulator collecting translated SSE frames into a final
 * StreamCompletionResult without string-concatenation GC churn.
 */
export class StreamResultAccumulator {
  private readonly textChunks: string[] = [];
  private route = 'direct';
  private citations: EngineCitation[] = [];
  private artifacts: Record<string, unknown> = {};
  private widgets: FrontendResponseWidget[] = [];
  private aiResponse: StreamCompletionResult['response'];
  private interrupts: unknown[] = [];
  private sawTerminalFrame = false;
  private cancelled = false;

  apply(frame: TranslatedSseFrame): void {
    if (frame.deltaText) {
      this.textChunks.push(frame.deltaText);
    }
    if (frame.route) {
      this.route = frame.route;
    }
    if (frame.citations) {
      this.citations = frame.citations;
    }
    if (frame.artifacts) {
      this.artifacts = frame.artifacts;
    }
    if (frame.widgets) {
      this.widgets = frame.widgets;
    }
    if (frame.response) {
      this.aiResponse = frame.response;
    }
    if (frame.interrupts) {
      this.interrupts = frame.interrupts;
    }
    if (frame.cancelled) {
      this.cancelled = true;
    }
    if (frame.finished) {
      this.sawTerminalFrame = true;
    }
  }

  hasTerminalFrame(): boolean {
    return this.sawTerminalFrame;
  }

  toCompletionResult(): StreamCompletionResult {
    return {
      content: this.textChunks.join(''),
      route: this.route,
      citations: this.citations,
      sources: this.citations.map(mapCitationToSourceItem),
      artifacts: this.artifacts,
      widgets: this.widgets,
      ...(this.aiResponse ? { response: this.aiResponse } : {}),
      interrupts: this.interrupts,
      cancelled: this.cancelled,
    };
  }
}
