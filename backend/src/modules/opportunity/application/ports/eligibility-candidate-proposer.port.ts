import type {
  DocumentEvidenceRef,
  RequirementCandidate,
} from '../../domain/value-objects/liquidity-assessment';
import type { Result } from '../../../shared/domain/result';

export const CANDIDATE_INDICATORS = [
  'liquidity',
  'indebtedness',
  'interest_coverage',
  'profitability',
] as const;
export const CITATION_PURPOSES = [
  'threshold',
  'period',
  'exception',
  'supersession',
] as const;

export interface CandidatePage {
  readonly page: number;
  readonly text: string;
}

export interface CandidateDraft {
  readonly indicator: (typeof CANDIDATE_INDICATORS)[number];
  readonly citations: readonly {
    readonly page: number;
    readonly quote: string;
    readonly purpose: (typeof CITATION_PURPOSES)[number];
  }[];
}

export type ProposalProviderError =
  | 'provider_timeout'
  | 'provider_unavailable'
  | 'invalid_provider_response';

export interface EligibilityCandidateProposer {
  readonly version: string;
  propose(
    pages: readonly CandidatePage[],
  ): Promise<Result<readonly CandidateDraft[], ProposalProviderError>>;
}

export interface EligibilityProposalCandidate {
  readonly indicator: string;
  readonly rule: RequirementCandidate['rule'] | null;
  readonly applicantKind: string | null;
  readonly evidence: readonly Omit<DocumentEvidenceRef, 'opportunityId'>[];
  readonly proposerVersion: string;
}

export interface EligibilityProposalRecord {
  readonly proposalId: string;
  readonly status: 'pending' | 'approved' | 'rejected';
  readonly indicator: string;
  readonly supported: boolean;
}
