import type { Logger } from '@nestjs/common';
import { MessageType } from '@prisma/client';
import type { ChatService } from '@/modules/project/chat/services/chat.service';
import type { CachedMessage } from '@/modules/project/chat/services/chat-cache.service';
import {
  buildCallLogAttachment,
  formatCallLogContent,
} from '../domain/call-state.domain';
import type { ActiveCallState } from '../domain/call.types';

/**
 * Posts a system call-log message into the conversation chat and swallows
 * non-critical delivery errors so session finalization still completes cleanly.
 */
export async function sendCallLogMessage(
  chatService: ChatService,
  logger: Logger,
  state: ActiveCallState,
  durationSeconds: number,
  endReason?: string,
): Promise<CachedMessage | undefined> {
  const content = formatCallLogContent(
    state.callType,
    state.status,
    durationSeconds,
  );
  const attachment = buildCallLogAttachment({
    callId: state.callId,
    callType: state.callType,
    mode: state.mode,
    status: state.status,
    durationSeconds,
    endReason,
  });
  try {
    return await chatService.sendMessage(
      state.conversationId,
      state.initiatorId,
      {
        content,
        type: MessageType.call,
        attachments: [attachment],
      },
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(`Failed to post call log message for ${state.callId}: ${msg}`);
    return undefined;
  }
}
