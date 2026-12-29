import type { ProfileId, OpportunityId } from '../../../shared/domain/typed-id';

export interface DeadlineCandidate {
  readonly profileId: ProfileId;
  readonly opportunityId: OpportunityId;
  readonly closingDate: Date;
}

export interface DeadlineCandidates {
  withCandidates<T>(
    now: Date,
    includeRecommendations: boolean,
    process: (candidates: readonly DeadlineCandidate[]) => Promise<T>,
  ): Promise<
    { executed: true; result: T } | { executed: false; reason: 'busy' }
  >;
}
