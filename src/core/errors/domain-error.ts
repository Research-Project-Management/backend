/**
 * Framework-free domain errors.
 *
 * `domain/` code must not import `@nestjs/*`. These errors carry an HTTP-compatible
 * `statusCode` and a stable `code`, which `GlobalExceptionFilter` maps to the same API
 * error envelope that the equivalent Nest `HttpException` subclasses produced.
 */

export interface DomainErrorOptions {
  code: string;
  statusCode: number;
  details?: unknown;
}

export class DomainError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(message: string, options: DomainErrorOptions) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = new.target.name;
    this.code = options.code;
    this.statusCode = options.statusCode;
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}

export class DomainBadRequestError extends DomainError {
  constructor(message: string, details?: unknown) {
    super(message, { code: 'BAD_REQUEST', statusCode: 400, details });
  }
}

export class DomainForbiddenError extends DomainError {
  constructor(message: string, code: string = 'FORBIDDEN') {
    super(message, { code, statusCode: 403 });
  }
}

export class DomainNotFoundError extends DomainError {
  constructor(message: string) {
    super(message, { code: 'NOT_FOUND', statusCode: 404 });
  }
}

export class DomainConflictError extends DomainError {
  constructor(message: string, details?: unknown) {
    super(message, { code: 'CONFLICT', statusCode: 409, details });
  }
}