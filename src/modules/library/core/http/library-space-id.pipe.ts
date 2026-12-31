import {
  BadRequestException,
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import { isUuid } from '@/core';

/**
 * Validates the only two legal URL representations of a Library scope.
 * Keeping this at the HTTP seam prevents malformed route segments from
 * reaching UUID-backed repositories and producing database-level errors.
 */
@Injectable()
export class LibrarySpaceIdPipe implements PipeTransform<unknown, string> {
  transform(value: unknown, _metadata: ArgumentMetadata): string {
    if (
      typeof value === 'string' &&
      (isUuid(value) || value.toLowerCase() === 'user')
    ) {
      return value;
    }
    throw new BadRequestException('spaceId must be a UUID or user');
  }
}
