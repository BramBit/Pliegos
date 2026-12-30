import { ApiProperty } from '@nestjs/swagger';
import {
  ASSESSMENT_OUTCOMES,
  ASSESSMENT_REASONS,
  EVIDENCE_LEVELS,
  PreliminaryLiquidityComparison,
  RequirementAssessment,
} from '../../../domain/value-objects/liquidity-assessment';

class FactCitationDto {
  @ApiProperty({ format: 'uuid' })
  fileId!: string;
  @ApiProperty({ pattern: '^[a-f0-9]{64}$' })
  sha256!: string;
  @ApiProperty({ minimum: 1 })
  page!: number;
  @ApiProperty()
  quote!: string;
}

class RequirementCitationDto extends FactCitationDto {
  @ApiProperty()
  opportunityId!: string;
  @ApiProperty({ enum: ['original_pdf'] })
  digestOf!: string;
  @ApiProperty({ type: String, nullable: true })
  officialDocumentId!: string | null;
  @ApiProperty({ enum: ['manual_upload'] })
  origin!: string;
  @ApiProperty({ enum: ['verified', 'unverified'] })
  contentMatch!: string;
  @ApiProperty({ type: String, nullable: true })
  documentVersion!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' })
  documentDate!: string | null;
  @ApiProperty({ minimum: 0, description: 'Offset UTF-16 inclusivo.' })
  start!: number;
  @ApiProperty({ minimum: 1, description: 'Offset UTF-16 exclusivo.' })
  end!: number;
  @ApiProperty({ type: String, nullable: true })
  extractorVersion!: string | null;
  @ApiProperty({ enum: ['threshold', 'period', 'exception', 'supersession'] })
  purpose!: string;
}

class LiquidityAssessmentDto {
  @ApiProperty({ format: 'uuid' })
  requirementId!: string;
  @ApiProperty({ type: String, nullable: true })
  ruleRevision!: string | null;
  @ApiProperty()
  evaluatorVersion!: string;
  @ApiProperty({ format: 'date' })
  referenceDate!: string;
  @ApiProperty({
    enum: ['complete', 'incomplete', 'unresolved'],
    description: 'Cobertura del requisito revisado.',
  })
  documentCoverage!: RequirementAssessment['documentCoverage'];
  @ApiProperty({ enum: [...ASSESSMENT_OUTCOMES] })
  outcome!: RequirementAssessment['outcome'];
  @ApiProperty({ enum: [...EVIDENCE_LEVELS], nullable: true })
  factEvidenceLevel!: RequirementAssessment['factEvidenceLevel'];
  @ApiProperty({ enum: [...ASSESSMENT_REASONS], isArray: true })
  reasons!: RequirementAssessment['reasons'];
  @ApiProperty()
  justification!: string;
  @ApiProperty({ type: [RequirementCitationDto] })
  evidenceUsed!: readonly RequirementCitationDto[];
  @ApiProperty({ type: [String] })
  factIds!: readonly string[];
  @ApiProperty({ type: [FactCitationDto] })
  factEvidenceUsed!: readonly FactCitationDto[];
  @ApiProperty({ type: [String] })
  missing!: RequirementAssessment['missing'];
  @ApiProperty({
    enum: ['documentary', 'accreditation', 'conflict'],
    isArray: true,
  })
  uncertainties!: RequirementAssessment['uncertainties'];
}

class DeclaredLiquidityDto implements PreliminaryLiquidityComparison {
  @ApiProperty({ enum: ['self_declared'] })
  evidenceLevel!: 'self_declared';
  @ApiProperty({ enum: ['meets_threshold', 'below_threshold', 'undetermined'] })
  comparison!: PreliminaryLiquidityComparison['comparison'];
  @ApiProperty()
  threshold!: string;
  @ApiProperty({ type: String, nullable: true })
  reportedRatio!: string | null;
}

export class PreliminaryLiquidityDto {
  @ApiProperty({ format: 'uuid' })
  proposalId!: string;
  @ApiProperty({
    type: DeclaredLiquidityDto,
    nullable: true,
    description:
      'Comparación aritmética de una propuesta. Aplicabilidad, vigencia, adendas y acreditación pueden seguir pendientes.',
  })
  comparison!: DeclaredLiquidityDto | null;
  @ApiProperty({ type: [RequirementCitationDto] })
  citations!: readonly RequirementCitationDto[];
}

export class EligibilityEvaluationDto {
  @ApiProperty({ format: 'uuid' })
  evaluationId!: string;
  @ApiProperty({ format: 'uuid' })
  requirementId!: string;
  @ApiProperty({ format: 'date' })
  referenceDate!: string;
  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
  @ApiProperty({ enum: ['current', 'stale'] })
  status!: 'current' | 'stale';
  @ApiProperty({
    type: LiquidityAssessmentDto,
    nullable: true,
    description: 'Nulo cuando cambian los insumos de la evaluación.',
  })
  assessment!: LiquidityAssessmentDto | null;
}

export class EligibilityRequirementSummaryDto {
  @ApiProperty({ format: 'uuid' })
  requirementId!: string;
  @ApiProperty({ enum: ['liquidity'] })
  indicator!: 'liquidity';
}
