import { HttpException } from '@nestjs/common';
import { DomainError } from './domain-error';

/**
 * Returns the HTTP-compatible status carried by an error, or `undefined` when the error
 * has no status. Works for Nest `HttpException` and framework-free `DomainError`, so
 * boundary code (controllers/services) can branch on status without `instanceof` chains.
 */
export function getErrorStatus(err: unknown): number | undefined {
  if (err instanceof HttpException) return err.getStatus();
  if (err instanceof DomainError) return err.statusCode;
  return undefined;
}