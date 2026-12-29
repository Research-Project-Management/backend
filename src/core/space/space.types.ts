/** Canonical workspace scope shared by every backend domain. */
export type SpaceType = 'personal' | 'project';

export interface SpaceContext {
  /** Canonical identifier: always Space.id, never Project.id. */
  spaceId: string;
  spaceType: SpaceType;
  /** Present only for project spaces; metadata, never a route scope. */
  projectId?: string;
}
