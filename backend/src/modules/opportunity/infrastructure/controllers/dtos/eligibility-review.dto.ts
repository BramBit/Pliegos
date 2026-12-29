import { ApiProperty } from '@nestjs/swagger';
import type {
  AccreditationStatus,
  EligibilityProposalCandidate,
  ProposalStatus,
} from '../../../application/ports/eligibility-review.port';

const statuses = ['pending', 'approved', 'rejected'];
const accreditationStatuses = [...statuses, 'revoked'];
const nullableUuid = { type: String, format: 'uuid', nullable: true };

export class EligibilityAuditDecisionDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;
  @ApiProperty({ format: 'uuid' })
  actorId!: string;
  @ApiProperty({ enum: ['approve', 'reject', 'revoke'] })
  decision!: string;
  @ApiProperty()
  reason!: string;
  @ApiProperty({ format: 'date-time' })
  decidedAt!: string;
}

class AccreditationEvidenceDto {
  @ApiProperty({ format: 'uuid' })
  fileId!: string;
  @ApiProperty({ pattern: '^[a-f0-9]{64}$' })
  sha256!: string;
  @ApiProperty({ minimum: 1 })
  page!: number;
  @ApiProperty({ minimum: 0, description: 'Offset UTF-16 inclusivo.' })
  start!: number;
  @ApiProperty({ minimum: 1, description: 'Offset UTF-16 exclusivo.' })
  end!: number;
  @ApiProperty({ type: String, nullable: true })
  extractorVersion!: string | null;
}

class AccreditationSourceDto extends AccreditationEvidenceDto {
  @ApiProperty({ pattern: '^[a-f0-9]{64}$' })
  quoteSha256!: string;
}

class ProposedCitationDto extends AccreditationEvidenceDto {
  @ApiProperty()
  quote!: string;
  @ApiProperty({ enum: ['original_pdf'] })
  digestOf!: string;
  @ApiProperty({ enum: ['manual_upload'] })
  origin!: string;
  @ApiProperty({ enum: ['verified', 'unverified'] })
  contentMatch!: string;
  @ApiProperty({ type: String, nullable: true })
  officialDocumentId!: string | null;
  @ApiProperty({ type: String, nullable: true })
  documentVersion!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' })
  documentDate!: string | null;
  @ApiProperty({ enum: ['threshold', 'period', 'exception', 'supersession'] })
  purpose!: string;
}

class ProposedLiquidityRuleDto {
  @ApiProperty({ enum: ['gte'] })
  operator!: string;
  @ApiProperty()
  threshold!: string;
  @ApiProperty({ enum: ['ratio'] })
  unit!: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: false,
    oneOf: [
      {
        type: 'object',
        required: ['kind', 'date'],
        properties: {
          kind: { type: 'string', enum: ['exact_cutoff'] },
          date: { type: 'string', format: 'date' },
        },
      },
      {
        type: 'object',
        required: ['kind'],
        properties: {
          kind: { type: 'string', enum: ['latest_fiscal_period_in_rup'] },
        },
      },
    ],
  })
  period!: NonNullable<EligibilityProposalCandidate['rule']>['period'];
  @ApiProperty({ enum: ['explicitly_complies', 'none', 'unresolved'] })
  zeroCurrentLiabilities!: string;
}

class ReviewCandidateDto {
  @ApiProperty()
  indicator!: string;
  @ApiProperty({ type: ProposedLiquidityRuleDto, nullable: true })
  rule!: ProposedLiquidityRuleDto | null;
  @ApiProperty({ type: String, nullable: true })
  applicantKind!: string | null;
  @ApiProperty({ type: [ProposedCitationDto] })
  evidence!: readonly ProposedCitationDto[];
  @ApiProperty()
  proposerVersion!: string;
}

class AccreditationDeclarationDto {
  @ApiProperty({ format: 'date' })
  periodEnd!: string;
  @ApiProperty({ type: String, nullable: true })
  reportedRatio!: string | null;
  @ApiProperty({ type: String, nullable: true })
  currentLiabilitiesCop!: string | null;
}

class ReviewQueueProposalDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;
  @ApiProperty({ enum: statuses })
  status!: ProposalStatus;
  @ApiProperty(nullableUuid)
  requirementId!: string | null;
  @ApiProperty({ type: String, nullable: true })
  revision!: string | null;
  @ApiProperty({ type: ReviewCandidateDto })
  candidate!: ReviewCandidateDto;
  @ApiProperty()
  compatible!: boolean;
  @ApiProperty()
  evidenceAvailable!: boolean;
  @ApiProperty({ type: [EligibilityAuditDecisionDto] })
  decisions!: readonly EligibilityAuditDecisionDto[];
}

export class AccreditationSubmissionDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;
  @ApiProperty({ enum: accreditationStatuses })
  status!: AccreditationStatus;
}

class ReviewQueueAccreditationDto extends AccreditationSubmissionDto {
  @ApiProperty(nullableUuid)
  factId!: string | null;
  @ApiProperty({ type: AccreditationDeclarationDto })
  declaration!: AccreditationDeclarationDto;
  @ApiProperty({ type: AccreditationSourceDto })
  evidence!: AccreditationSourceDto;
  @ApiProperty({ type: String, nullable: true })
  quote!: string | null;
  @ApiProperty({ type: [EligibilityAuditDecisionDto] })
  decisions!: readonly EligibilityAuditDecisionDto[];
}

export class EligibilityReviewQueueDto {
  @ApiProperty({ type: [ReviewQueueProposalDto] })
  proposals!: readonly ReviewQueueProposalDto[];
  @ApiProperty({ type: [ReviewQueueAccreditationDto] })
  accreditations!: readonly ReviewQueueAccreditationDto[];
}

export class RuleReviewDecisionDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;
  @ApiProperty({ enum: ['approved', 'rejected'] })
  status!: ProposalStatus;
  @ApiProperty(nullableUuid)
  requirementId!: string | null;
  @ApiProperty({ type: String, nullable: true })
  revision!: string | null;
  @ApiProperty({ type: EligibilityAuditDecisionDto })
  audit!: EligibilityAuditDecisionDto;
}

export class AccreditationReviewDecisionDto extends AccreditationSubmissionDto {
  @ApiProperty(nullableUuid)
  factId!: string | null;
  @ApiProperty({ type: EligibilityAuditDecisionDto })
  audit!: EligibilityAuditDecisionDto;
}
