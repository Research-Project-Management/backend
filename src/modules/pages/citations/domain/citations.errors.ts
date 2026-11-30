import { PagesDomainError } from '@/modules/pages/core';

/**
 * citations/domain/exceptions/identifier-not-found.exception.ts
 * Thrown when an academic DOI or arXiv ID cannot be resolved by external catalogs.
 */

export class IdentifierNotFoundException extends PagesDomainError {
  constructor(public readonly identifier: string) {
    super(
      `Academic identifier '${identifier}' could not be resolved from CrossRef or arXiv`,
      {
        code: 'CITATION_IDENTIFIER_NOT_FOUND',
        statusCode: 404,
      },
    );
  }
}

/**
 * citations/domain/exceptions/invalid-bibtex.exception.ts
 * Thrown when raw BibTeX text has syntax errors or malformed structure.
 */

export class InvalidBibtexException extends PagesDomainError {
  constructor(
    message = 'The provided BibTeX content contains syntax errors or unclosed delimiters',
  ) {
    super(message, {
      code: 'INVALID_BIBTEX',
      statusCode: 400,
    });
  }
}

/**
 * Thrown when concurrent bibliography mutations contend past the distributed lock retry budget.
 */
export class BibConcurrencyConflictException extends PagesDomainError {
  constructor(public readonly filePath: string) {
    super(
      `Concurrent bibliography update in progress for '${filePath}'; please retry.`,
      {
        code: 'BIB_CONCURRENCY_CONFLICT',
        statusCode: 409,
      },
    );
  }
}
