import { CoreRepository } from './core.repository';
import { deriveProjectPrefix } from './utils/identifier.util';

export async function checkIdentifierAvailability(
  repository: CoreRepository,
  userId: string,
  identifier?: string,
  name?: string,
): Promise<{ available: boolean; identifier: string; suggested: string }> {
  const raw =
    identifier?.trim().toUpperCase() ||
    deriveProjectPrefix(null, name) ||
    'PROJ';
  const clean =
    raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 10) || 'PROJ';
  const isTaken = await repository.isIdentifierTaken(clean, userId);
  return {
    available: !isTaken,
    identifier: clean,
    suggested: isTaken
      ? await repository.findAvailableIdentifier(clean, userId)
      : clean,
  };
}
