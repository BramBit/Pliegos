import {
  AlertNotFoundError,
  OpportunityNotFoundError,
  ProfileNotFoundError,
  RecommendationNotFoundError,
  SourceUnavailableError,
  ValidationError,
} from './errors';

export type DomainError =
  | ValidationError
  | ProfileNotFoundError
  | OpportunityNotFoundError
  | RecommendationNotFoundError
  | AlertNotFoundError
  | SourceUnavailableError;

export class DomainErrorException extends Error {
  constructor(public readonly domainError: DomainError) {
    super(
      'message' in domainError && domainError.message
        ? domainError.message
        : domainError.type,
    );
    this.name = 'DomainErrorException';
  }
}
