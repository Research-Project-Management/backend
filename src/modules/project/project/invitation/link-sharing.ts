import { randomBytes } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { CACHE_KEYS } from '../core/constants/cache.constant';
import { InvitationRepository } from './invitation.repository';

type LinkSharing = {
  enabled?: boolean;
  editToken?: string;
  readOnlyToken?: string;
};

function readSettings(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readLinkSharing(settings: Record<string, unknown>): LinkSharing {
  const value = settings.linkSharing;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}

/** Read or initialize the two project link-sharing tokens. */
export async function getLinkSharing(
  repository: InvitationRepository,
  projectId: string,
) {
  const project = await repository.findProjectByIdOrIdentifier(projectId);
  if (!project) throw new NotFoundException('Project not found');

  const settings = readSettings(project.settings);
  const current = readLinkSharing(settings);
  if (current.editToken && current.readOnlyToken) {
    return {
      enabled: Boolean(current.enabled),
      editToken: current.editToken,
      readOnlyToken: current.readOnlyToken,
    };
  }

  const enabled = Boolean(current.enabled);
  const editToken = current.editToken || randomBytes(16).toString('hex');
  const readOnlyToken =
    current.readOnlyToken || randomBytes(16).toString('hex');
  await repository.updateProjectSettings(project.id, {
    ...settings,
    linkSharing: {
      enabled,
      editToken,
      readOnlyToken,
      updatedAt: new Date().toISOString(),
    },
  });
  return { enabled, editToken, readOnlyToken };
}

/** Toggle link-sharing access and optionally rotate both tokens. */
export async function toggleLinkSharing(
  repository: InvitationRepository,
  cache: RedisCacheService | undefined,
  projectId: string,
  enabled: boolean,
  regenerate = false,
) {
  const project = await repository.findProjectByIdOrIdentifier(projectId);
  if (!project) throw new NotFoundException('Project not found');

  const settings = readSettings(project.settings);
  const current = readLinkSharing(settings);
  const editToken =
    regenerate || !current.editToken
      ? randomBytes(16).toString('hex')
      : current.editToken;
  const readOnlyToken =
    regenerate || !current.readOnlyToken
      ? randomBytes(16).toString('hex')
      : current.readOnlyToken;
  await repository.updateProjectSettings(project.id, {
    ...settings,
    linkSharing: {
      enabled,
      editToken,
      readOnlyToken,
      updatedAt: new Date().toISOString(),
    },
  });
  if (cache) {
    await cache.del(CACHE_KEYS.detail(project.id)).catch(() => undefined);
  }
  return { enabled, editToken, readOnlyToken };
}
