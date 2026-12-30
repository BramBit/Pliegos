import { z } from 'zod';
import { isAssessmentCalendarDate } from '../domain/services/liquidity-evaluator';
import {
  liquidityDeclarationSchema,
  reviewedRuleSchema,
} from './eligibility.schemas';

const id = z.uuid().transform((value) => value.toLowerCase());
const date = z.iso.date().refine(isAssessmentCalendarDate);
const reason = z.string().trim().min(1).max(500);

export const eligibilityProposalCandidateSchema = z.strictObject({
  indicator: z.string().min(1).max(100),
  rule: reviewedRuleSchema.shape.rule.nullable(),
  applicantKind: z.string().min(1).max(100).nullable(),
  evidence: reviewedRuleSchema.shape.evidence.min(1),
  proposerVersion: z.string().min(1).max(100),
});

export const accreditationEvidenceSchema = z
  .strictObject({
    fileId: id,
    page: z.number().int().min(1).max(500),
    start: z.number().int().min(0).max(1_048_576),
    end: z.number().int().min(1).max(1_048_576),
  })
  .refine(({ start, end }) => end > start && end - start <= 2048);

export const accreditationSourceSchema = z.strictObject({
  ...accreditationEvidenceSchema.shape,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  quoteSha256: z.string().regex(/^[a-f0-9]{64}$/),
  extractorVersion: z.string().min(1).max(255).nullable(),
});

export const submitAccreditationSchema = z.strictObject({
  declaration: liquidityDeclarationSchema.refine(
    ({ reportedRatio, currentLiabilitiesCop }) =>
      reportedRatio !== null || currentLiabilitiesCop !== null,
  ),
  evidence: accreditationEvidenceSchema,
});

export const ruleReviewDecisionSchema = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('reject'), reason }),
  z.strictObject({
    decision: z.literal('approve'),
    reason,
    applicantKind: z.literal('individual_colombian_company'),
    documentIdentityConfirmed: z.literal(true),
    coverageConfirmed: z.literal(true),
    ocrConfirmed: z.boolean().optional(),
    replacesProposalId: id.optional(),
  }),
]);

export const accreditationReviewDecisionSchema = z.discriminatedUnion(
  'decision',
  [
    z.strictObject({ decision: z.enum(['reject', 'revoke']), reason }),
    z
      .strictObject({
        decision: z.literal('approve'),
        reason,
        validOn: date,
        validThrough: date.nullable(),
        rupFinal: z.literal(true),
        latestFiscalPeriodInRup: z.boolean(),
      })
      .refine(
        ({ validOn, validThrough }) =>
          validThrough === null || validOn <= validThrough,
      ),
  ],
);

export const proposalIdSchema = id;
