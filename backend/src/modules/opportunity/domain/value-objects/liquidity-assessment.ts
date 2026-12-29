import type { OpportunityId, ProfileId } from '../../../shared/domain/typed-id';

export type CalendarDate = string;
export type Decimal = string;
export const EVIDENCE_LEVELS = [
  'self_declared',
  'document_supported',
  'officially_verified',
] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export interface PreliminaryLiquidityComparison {
  readonly evidenceLevel: 'self_declared';
  readonly comparison: 'meets_threshold' | 'below_threshold' | 'undetermined';
  readonly threshold: Decimal;
  readonly reportedRatio: Decimal | null;
}
export type DocumentCoverage = 'complete' | 'incomplete' | 'unresolved';

export interface DocumentEvidenceRef {
  readonly opportunityId: OpportunityId;
  readonly fileId: string;
  readonly sha256: string;
  readonly digestOf: 'original_pdf' | 'fixture_excerpt';
  readonly officialDocumentId: string | null;
  readonly origin: 'manual_upload' | 'official_excerpt_fixture';
  readonly contentMatch: 'verified' | 'unverified';
  readonly documentVersion: string | null;
  readonly documentDate: CalendarDate | null;
  readonly page: number;
  readonly quote: string;
  readonly start: number;
  readonly end: number;
  readonly extractorVersion: string | null;
  readonly purpose: 'threshold' | 'period' | 'exception' | 'supersession';
}

export interface RequirementCandidate {
  readonly id: string;
  readonly revision: string;
  readonly opportunityId: OpportunityId;
  readonly originalClause: string;
  readonly indicator: 'liquidity';
  readonly applicantKind: 'individual_colombian_company';
  readonly rule: Readonly<{
    operator: 'gte';
    threshold: Decimal;
    unit: 'ratio';
    period:
      | Readonly<{ kind: 'exact_cutoff'; date: CalendarDate }>
      | Readonly<{ kind: 'latest_fiscal_period_in_rup' }>;
    zeroCurrentLiabilities: 'explicitly_complies' | 'none' | 'unresolved';
  }>;
  readonly review: 'pending' | 'reviewed';
  readonly applicability: 'applicable' | 'superseded' | 'unresolved';
  readonly supersedesRevision: string | null;
  readonly evidence: readonly DocumentEvidenceRef[];
}

export interface FactEvidenceRef {
  readonly fileId: string;
  readonly sha256: string;
  readonly page: number;
  readonly quote: string;
}

export interface FactEvidenceAnchor {
  readonly start: number;
  readonly end: number;
  readonly quoteSha256: string;
  readonly extractorVersion: string | null;
}

export interface AccreditedFact {
  readonly id: string;
  readonly profileId: ProfileId;
  readonly subjectId: string;
  readonly indicator: 'liquidity';
  readonly periodEnd: CalendarDate;
  readonly unit: 'ratio';
  readonly value: Readonly<{
    reportedRatio: Decimal | null;
    currentLiabilitiesCop: Decimal | null;
  }>;
  readonly accreditation:
    | Readonly<{ state: 'self_declared' | 'unverified' }>
    | Readonly<{
        state: 'verified';
        source: FactEvidenceRef & { readonly anchor?: FactEvidenceAnchor };
        verifiedBy: string;
        verifiedAt: CalendarDate;
        validOn: CalendarDate;
        validThrough: CalendarDate | null;
        rupFinal: boolean;
        latestFiscalPeriodInRup: boolean;
      }>;
}

export interface EvidencePage {
  readonly fileId: string;
  readonly sha256: string;
  readonly digestOf: DocumentEvidenceRef['digestOf'];
  readonly officialDocumentId?: string | null;
  readonly page: number;
  readonly pageCount: number | null;
  readonly text: string;
  readonly status: 'extracted' | 'no_text' | 'partial' | 'failed';
  readonly extractionMethod: 'digital' | 'ocr' | 'mixed';
  readonly extractorVersion: string | null;
  readonly visuallyConfirmed: boolean;
}

export interface EvaluateLiquidityInput {
  readonly requirementId: string;
  readonly opportunityId: OpportunityId;
  readonly profileId: ProfileId;
  readonly subjectId: string;
  readonly applicantKind: string;
  readonly referenceDate: CalendarDate;
  readonly candidates: readonly RequirementCandidate[];
  readonly facts: readonly AccreditedFact[];
  readonly pages: readonly EvidencePage[];
  readonly documentCoverage: DocumentCoverage;
}

export const ASSESSMENT_OUTCOMES = [
  'cumple',
  'no cumple',
  'sin acreditar',
  'no evaluable',
] as const;
export type AssessmentOutcome = (typeof ASSESSMENT_OUTCOMES)[number];

export const ASSESSMENT_REASONS = [
  'THRESHOLD_MET',
  'THRESHOLD_NOT_MET',
  'ZERO_LIABILITY_EXCEPTION',
  'MISSING_ACCREDITATION',
  'SELF_DECLARED',
  'ACCREDITATION_EXPIRED',
  'FACT_PERIOD_MISMATCH',
  'FACT_CONFLICT',
  'UNSUPPORTED_APPLICANT',
  'RULE_NOT_REVIEWED',
  'RULE_APPLICABILITY_UNRESOLVED',
  'DOCUMENT_INCOMPLETE',
  'DOCUMENT_REFERENCE_INVALID',
  'OCR_AMBIGUOUS',
  'ZERO_LIABILITY_RULE_UNRESOLVED',
  'INVALID_REFERENCE_DATE',
] as const;
export type AssessmentReason = (typeof ASSESSMENT_REASONS)[number];

export type MissingEvidence =
  | 'applicable_document'
  | 'verified_rup'
  | 'applicable_period_fact'
  | 'confirmed_page_text'
  | 'verified_document_identity'
  | 'liquidity_values';

export type AssessmentUncertainty =
  | 'documentary'
  | 'accreditation'
  | 'conflict';

export interface RequirementAssessment {
  readonly requirementId: string;
  readonly ruleRevision: string | null;
  readonly evaluatorVersion: string;
  readonly referenceDate: CalendarDate;
  readonly documentCoverage: DocumentCoverage;
  readonly outcome: AssessmentOutcome;
  readonly factEvidenceLevel: EvidenceLevel | null;
  readonly reasons: readonly AssessmentReason[];
  readonly justification: string;
  readonly evidenceUsed: readonly DocumentEvidenceRef[];
  readonly factIds: readonly string[];
  readonly factEvidenceUsed: readonly FactEvidenceRef[];
  readonly missing: readonly MissingEvidence[];
  readonly uncertainties: readonly AssessmentUncertainty[];
}
