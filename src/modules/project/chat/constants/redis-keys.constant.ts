export const CHAT_REDIS_KEYS = {
  projectChannelsTtlSeconds: 20,
  projectChannels: (projectId: string, userId: string) =>
    `flux:chat:channels:v1:${projectId}:${userId}`,
  projectChannelsPattern: (projectId: string) =>
    `flux:chat:channels:v1:${projectId}:*`,
} as const;
