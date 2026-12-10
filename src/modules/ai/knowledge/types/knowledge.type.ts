export interface KnowledgeFileJobData {
  fileId: string;
  authorId: string;
  filename: string;
  mimeType: string;
  projectId?: string | null;
}

export interface KnowledgeDocumentItem {
  id: string;
  file_id?: string;
  name: string;
  title: string;
  size: number;
  chunk_count: number;
  tags: string[];
  type?: string;
  created_at?: string;
  user_id?: string;
  status?: string;
  kb_indexed?: boolean;
  kind?: 'document' | 'image';
}

export interface KnowledgeUploadResult {
  id: string;
  docId: string;
  file_id?: string;
  name: string;
  title: string;
  size: number;
  chunk_count: number;
  pages_parsed: number;
  status: string;
  kb_indexed?: boolean;
  kind?: 'document' | 'image';
  space_id: string;
}

export interface KnowledgeUploadOptions {
  spaceId?: string;
  chatId?: string;
  title?: string;
  tags?: string;
  promoteToKb?: boolean;
}

export interface KnowledgeQuotaSummary {
  spaceId: string;
  scope: 'personal' | 'project';
  storageUsedBytes: number;
  storageMaxBytes: number;
  storageUsagePercent: number;
  kbDocsUsed: number;
  kbDocsMax: number;
  kbChunksUsed: number;
  kbChunksMax: number;
  kbVectorRamUsedBytes: number;
  kbVectorRamMaxBytes: number;
  kbUsagePercent: number;
  maxSingleUploadBytes: number;
  maxChatSessionFiles: number;
  maxActiveTurnFiles: number;
}
