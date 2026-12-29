import type { EligibilityProposalCandidate } from './eligibility-candidate-proposer.port';
import type { OpportunityId, ProfileId } from '../../../shared/domain/typed-id';
import type { RequirementCandidate } from '../../domain/value-objects/liquidity-assessment';
import type {
  EligibilityDocument,
  LiquidityDeclaration,
} from './eligibility-repository.port';

export const ELIGIBILITY_REVIEW_OPERATIONS = [
  'rule_review',
  'fact_review',
] as const;
export type EligibilityReviewOperation =
  (typeof ELIGIBILITY_REVIEW_OPERATIONS)[number];

export type { EligibilityProposalCandidate } from './eligibility-candidate-proposer.port';

export type ProposalStatus = 'pending' | 'approved' | 'rejected';
export type AccreditationStatus = ProposalStatus | 'revoked';

export interface EligibilityProposal {
  readonly id: string;
  readonly candidate: EligibilityProposalCandidate;
  readonly status: ProposalStatus;
  readonly requirementId: string | null;
  readonly revision: string | null;
}

export interface AccreditationEvidence {
  readonly fileId: string;
  readonly page: number;
  readonly start: number;
  readonly end: number;
}

export interface AccreditationSource extends AccreditationEvidence {
  readonly sha256: string;
  readonly quoteSha256: string;
  readonly extractorVersion: string | null;
}

export interface AccreditationSubmission {
  readonly id: string;
  readonly declaration: LiquidityDeclaration;
  readonly evidence: AccreditationSource;
  readonly status: AccreditationStatus;
  readonly factId: string | null;
}

export interface ReviewActorScope {
  readonly actorId: string;
  readonly profileId: ProfileId;
  readonly opportunityId: OpportunityId;
}

export type ReviewError =
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'invalid_evidence'
  | 'unsupported_rule';
export type ReviewResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ReviewError };

export type ReviewAccess = 'owner' | 'read' | EligibilityReviewOperation;

export interface DecisionInput {
  readonly reason: string;
}
export type RuleReviewDecision =
  | ({ readonly decision: 'reject' } & DecisionInput)
  | ({
      readonly decision: 'approve';
      readonly applicantKind: 'individual_colombian_company';
      readonly documentIdentityConfirmed: true;
      readonly coverageConfirmed: true;
      readonly ocrConfirmed?: boolean;
      readonly replacesProposalId?: string;
    } & DecisionInput);

export type AccreditationReviewDecision =
  | ({ readonly decision: 'reject' | 'revoke' } & DecisionInput)
  | ({
      readonly decision: 'approve';
      readonly validOn: string;
      readonly validThrough: string | null;
      readonly rupFinal: true;
      readonly latestFiscalPeriodInRup: boolean;
    } & DecisionInput);

export type ReviewTarget =
  | { readonly kind: 'rule_review'; readonly id: string }
  | { readonly kind: 'fact_review'; readonly id: string };

export interface AuditDecision {
  readonly id: string;
  readonly actorId: string;
  readonly decision: 'approve' | 'reject' | 'revoke';
  readonly reason: string;
  readonly decidedAt: string;
}

export interface ReviewRevision {
  readonly requirementId: string;
  readonly revision: string;
}

export type ApprovedRulePayload = Omit<
  RequirementCandidate,
  'id' | 'revision' | 'opportunityId' | 'review' | 'evidence'
> & {
  readonly evidence: EligibilityProposalCandidate['evidence'];
  readonly visuallyConfirmedPages: readonly {
    readonly fileId: string;
    readonly page: number;
  }[];
};

export interface ReviewedFactPayload extends LiquidityDeclaration {
  readonly source: {
    readonly fileId: string;
    readonly sha256: string;
    readonly page: number;
    readonly quote: string;
  };
  readonly validOn: string;
  readonly validThrough: string | null;
  readonly rupFinal: true;
  readonly latestFiscalPeriodInRup: boolean;
}

export interface EligibilityReviewSession {
  readonly operations: readonly EligibilityReviewOperation[];
  listProposals(page: number): Promise<readonly EligibilityProposal[]>;
  listSubmissions(page: number): Promise<readonly AccreditationSubmission[]>;
  proposal(id: string): Promise<EligibilityProposal | null>;
  submission(id: string): Promise<AccreditationSubmission | null>;
  loadDocuments(
    ids: readonly string[],
  ): Promise<readonly EligibilityDocument[]>;
  addSubmission(
    declaration: LiquidityDeclaration,
    evidence: AccreditationSource,
    key: string,
  ): Promise<AccreditationSubmission>;
  activeReplacement(
    proposal: EligibilityProposal,
  ): Promise<ReviewRevision | null>;
  publishRule(
    revision: ReviewRevision,
    rule: ApprovedRulePayload,
  ): Promise<void>;
  approveFact(fact: ReviewedFactPayload): Promise<string | null>;
  revokeFact(id: string): Promise<boolean>;
  setProposalState(id: string, revision: ReviewRevision | null): Promise<void>;
  setSubmissionState(
    id: string,
    state: Exclude<AccreditationStatus, 'pending'>,
    factId: string | null,
  ): Promise<void>;
  decisions(target: ReviewTarget): Promise<readonly AuditDecision[]>;
  previousDecision(
    target: ReviewTarget,
    key: string,
  ): Promise<AuditDecision | null>;
  addDecision(
    target: ReviewTarget,
    decision: AuditDecision['decision'],
    reason: string,
    key: string,
  ): Promise<AuditDecision>;
}

export interface EligibilityReviewRepository {
  withAccess<T>(
    scope: ReviewActorScope,
    access: ReviewAccess,
    run: (session: EligibilityReviewSession) => Promise<ReviewResult<T>>,
  ): Promise<ReviewResult<T>>;
}
