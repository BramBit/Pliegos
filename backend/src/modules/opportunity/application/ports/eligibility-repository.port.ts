import type {
  EligibilityProposalCandidate,
  EligibilityProposalRecord,
} from './eligibility-candidate-proposer.port';
import { OpportunityId, ProfileId } from '../../../shared/domain/typed-id';
import {
  AccreditedFact,
  EvaluateLiquidityInput,
  RequirementAssessment,
  RequirementCandidate,
} from '../../domain/value-objects/liquidity-assessment';
import { DocumentUpload } from '../../domain/ports/document-upload.port';

export interface EligibilityScope {
  readonly ownerId: string;
  readonly profileId: ProfileId;
  readonly opportunityId: OpportunityId;
}

export interface LiquidityDeclaration {
  readonly periodEnd: string;
  readonly reportedRatio: string | null;
  readonly currentLiabilitiesCop: string | null;
}

export interface ReviewedRule {
  readonly candidate: RequirementCandidate;
  readonly reviewedBy: string;
  readonly reviewedAt: string;
  readonly documentCoverage: EvaluateLiquidityInput['documentCoverage'];
  readonly visuallyConfirmedPages: readonly { fileId: string; page: number }[];
}

export type EligibilityDocument = Pick<
  DocumentUpload,
  | 'fileId'
  | 'sha256'
  | 'officialDocumentId'
  | 'status'
  | 'pageCount'
  | 'extractorVersion'
  | 'pages'
  | 'limitations'
>;

export interface EvaluationRecord {
  readonly evaluationId: string;
  readonly createdAt: Date;
  readonly requirementId: string;
  readonly declarationId: string | null;
  readonly referenceDate: string;
  readonly inputFingerprint: string;
}

export interface EligibilitySession {
  isSecopOpportunity(): Promise<boolean>;
  addProposals(
    proposals: readonly {
      candidate: EligibilityProposalCandidate;
      key: string;
    }[],
  ): Promise<readonly EligibilityProposalRecord[]>;
  loadProposalCandidate(
    id: string,
  ): Promise<EligibilityProposalCandidate | null>;
  hasPendingLiquidityAmendment(): Promise<boolean>;
  listRequirementIds(): Promise<readonly string[]>;
  loadRules(requirementId: string): Promise<readonly ReviewedRule[]>;
  loadVerifiedFacts(): Promise<readonly AccreditedFact[]>;
  addDeclaration(
    input: LiquidityDeclaration,
    key: string,
  ): Promise<AccreditedFact>;
  loadDeclaration(id: string): Promise<AccreditedFact | null>;
  loadDocuments(
    fileIds: readonly string[],
  ): Promise<readonly EligibilityDocument[]>;
  findEvaluation(id: string): Promise<EvaluationRecord | null>;
  saveEvaluation(
    declarationId: string | null,
    fingerprint: string,
    result: RequirementAssessment,
  ): Promise<EvaluationRecord>;
}

export interface EligibilityRepository {
  withScope<T>(
    scope: EligibilityScope,
    run: (session: EligibilitySession) => Promise<T>,
  ): Promise<T | null>;
}
