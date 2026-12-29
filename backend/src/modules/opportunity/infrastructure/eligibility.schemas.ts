import { z } from 'zod';
import {
  isAssessmentCalendarDate,
  isLiquidityDecimal,
} from '../domain/services/liquidity-evaluator';
import {
  DOCUMENT_UPLOAD_STATUSES,
  PDF_FAILURES,
  PDF_LIMITATIONS,
  PDF_PAGE_METHODS,
  PDF_PAGE_STATUSES,
} from '../domain/ports/document-upload.port';

const decimal = z.string().max(60).refine(isLiquidityDecimal);
const date = z.iso.date().refine(isAssessmentCalendarDate);
const pageNumber = z.number().int().min(1).max(500);
const fileId = z.uuid();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const label = z.string().min(1).max(255);
const quote = z.string().min(1).max(2048);

export const liquidityDeclarationSchema = z.strictObject({
  periodEnd: date,
  reportedRatio: decimal.nullable(),
  currentLiabilitiesCop: decimal.nullable(),
});

export const eligibilityRequestSchema = z.strictObject({
  requirementId: z.uuid().transform((id) => id.toLowerCase()),
  referenceDate: date,
  applicantKind: z.literal('individual_colombian_company'),
  declaration: liquidityDeclarationSchema.optional(),
});

const factEvidence = z.strictObject({
  fileId,
  sha256,
  page: pageNumber,
  quote,
});

export const verifiedLiquiditySchema = z.strictObject({
  ...liquidityDeclarationSchema.shape,
  subjectId: label,
  source: factEvidence.extend({
    anchor: z
      .strictObject({
        start: z.number().int().min(0).max(1048576),
        end: z.number().int().min(1).max(1048576),
        quoteSha256: sha256,
        extractorVersion: label.nullable(),
      })
      .refine(({ start, end }) => end > start && end - start <= 2048)
      .optional(),
  }),
  verifiedBy: label,
  verifiedAt: date,
  validOn: date,
  validThrough: date.nullable(),
  rupFinal: z.boolean(),
  latestFiscalPeriodInRup: z.boolean(),
});

const evidence = z.strictObject({
  ...factEvidence.shape,
  digestOf: z.literal('original_pdf'),
  officialDocumentId: label.nullable(),
  origin: z.literal('manual_upload'),
  contentMatch: z.enum(['verified', 'unverified']),
  documentVersion: label.nullable(),
  documentDate: date.nullable(),
  start: z.number().int().min(0).max(1048576),
  end: z.number().int().min(1).max(1048576),
  extractorVersion: label.nullable(),
  purpose: z.enum(['threshold', 'period', 'exception', 'supersession']),
});

export const reviewedRuleSchema = z.strictObject({
  originalClause: quote,
  indicator: z.literal('liquidity'),
  applicantKind: z.literal('individual_colombian_company'),
  rule: z.strictObject({
    operator: z.literal('gte'),
    threshold: decimal,
    unit: z.literal('ratio'),
    period: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('exact_cutoff'), date }),
      z.strictObject({ kind: z.literal('latest_fiscal_period_in_rup') }),
    ]),
    zeroCurrentLiabilities: z.enum([
      'explicitly_complies',
      'none',
      'unresolved',
    ]),
  }),
  applicability: z.enum(['applicable', 'superseded', 'unresolved']),
  supersedesRevision: z.string().min(1).max(100).nullable(),
  // The proposer may return eight citations. One independently detected
  // supersession can supplement them without replacing any citation.
  evidence: z
    .array(evidence)
    .max(9)
    .refine(
      (refs) =>
        refs.length <= 8 ||
        refs.filter(({ purpose }) => purpose === 'supersession').length === 1,
    ),
  visuallyConfirmedPages: z
    .array(z.strictObject({ fileId, page: pageNumber }))
    .max(9),
});

export const eligibilityDocumentSchema = z.object({
  fileId,
  sha256,
  officialDocumentId: label.nullable(),
  status: z.enum(DOCUMENT_UPLOAD_STATUSES),
  pageCount: pageNumber.nullable(),
  extractorVersion: label.nullable(),
  limitations: z.array(z.enum(PDF_LIMITATIONS)),
  pages: z
    .array(
      z.object({
        pageNumber,
        text: z.string(),
        extractionMethod: z.enum(PDF_PAGE_METHODS),
        status: z.enum(PDF_PAGE_STATUSES),
        error: z.enum(PDF_FAILURES).nullable(),
      }),
    )
    .max(500),
});
