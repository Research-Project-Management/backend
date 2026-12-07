/**
 * Interface-Segregated Role Ports for the Library Catalog subsystem.
 *
 * Consumers should depend on the narrowest role port they actually require
 * (ISP / Deep Module seam) rather than the 725-line `ICatalogFacade` God interface.
 * `CatalogFacade` satisfies all of these ports directly.
 */

import type {
  ItemDetail,
  ItemSummary,
  CreateItemData,
  UpdateItemData,
  QualityAuditCandidateItem,
  DuplicateCandidateItem,
  NoteEntity,
} from '../types/bibliographic.types';

export interface ICatalogItemReadPort {
  getItem<T = ItemDetail>(
    userId: string,
    itemId: string,
    projectId?: string,
  ): Promise<T | null>;
  getItemSummary<T = ItemSummary>(
    userId: string,
    itemId: string,
    projectId?: string,
  ): Promise<T | null>;
  itemExists(
    userId: string,
    itemId: string,
    projectId?: string,
  ): Promise<boolean>;
  findByIds<T = ItemDetail>(
    userId: string,
    itemIds: string[],
    projectId?: string,
    options?: { includeContent?: boolean },
  ): Promise<T[]>;
  countItems(
    userId: string,
    options?: Record<string, unknown>,
  ): Promise<number>;
  findMany<T = ItemDetail>(
    userId: string,
    options?: Record<string, unknown>,
  ): Promise<T[]>;
}

export interface ICatalogItemWritePort {
  createItem<T = ItemDetail>(
    userId: string,
    data: CreateItemData | Record<string, unknown>,
    options?: Record<string, unknown>,
    projectId?: string,
  ): Promise<T>;
  updateItem<T = ItemDetail>(
    userId: string,
    itemId: string,
    data: UpdateItemData | Record<string, unknown>,
    options?: { expectedVersion?: number; projectId?: string },
  ): Promise<T>;
}

export interface ICatalogCurationReadPort {
  findQualityAuditItems<T = QualityAuditCandidateItem>(
    userId: string,
    limit?: number,
    projectId?: string,
  ): Promise<T[]>;
  findDuplicateCandidateItems<T = DuplicateCandidateItem>(
    userId: string,
    limit?: number,
    projectId?: string,
  ): Promise<T[]>;
}

export interface ICatalogAttachmentReadPort {
  findAttachmentByFileId(
    fileId: string,
    scope?: { userId?: string; projectId?: string },
  ): Promise<{ id: string; itemId: string; metadata?: unknown } | null>;
}

export interface ICatalogNoteReadPort {
  listNotes?(
    userId: string,
    itemId?: string,
    projectId?: string,
  ): Promise<NoteEntity[]>;
}
