import { OpportunityId } from '../../../shared/domain/typed-id';

export const DOCUMENT_UPLOAD_REPOSITORY = Symbol('DOCUMENT_UPLOAD_REPOSITORY');
export const PDF_EXTRACTOR = Symbol('PDF_EXTRACTOR');

export const DOCUMENT_UPLOAD_STATUSES = [
  'pending',
  'processing',
  'extracted',
  'partially_extracted',
  'no_extractable_text',
  'failed',
] as const;

export const PDF_FAILURES = [
  'malformed_pdf',
  'encrypted_pdf',
  'page_limit',
  'size_limit',
  'extractor_timeout',
  'extractor_resource_limit',
  'ocr_failed',
  'ocr_page_limit',
  'infrastructure_unavailable',
] as const;

export type PdfFailure = (typeof PDF_FAILURES)[number];

export const PDF_LIMITATIONS = [
  'text_truncated',
  'no_text_layer',
  'incomplete_page_coverage',
] as const;
export type PdfLimitation = (typeof PDF_LIMITATIONS)[number];

export const PDF_PAGE_METHODS = ['digital', 'ocr', 'mixed'] as const;
export const PDF_PAGE_STATUSES = [
  'extracted',
  'no_text',
  'partial',
  'failed',
] as const;

export interface PdfPage {
  readonly pageNumber: number;
  readonly text: string;
  readonly extractionMethod: (typeof PDF_PAGE_METHODS)[number];
  readonly status: (typeof PDF_PAGE_STATUSES)[number];
  readonly error: PdfFailure | null;
}

export interface DocumentUpload {
  readonly fileId: string;
  readonly opportunityId: OpportunityId;
  readonly source: 'manual_upload';
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly officialDocumentId: string | null;
  readonly validatedPortfolioId: string | null;
  readonly associationValidatedAt: Date | null;
  readonly status: (typeof DOCUMENT_UPLOAD_STATUSES)[number];
  readonly createdAt: Date;
  readonly processedAt: Date | null;
  readonly extractorVersion: string | null;
  readonly pageCount: number | null;
  readonly pages: readonly PdfPage[];
  readonly error: PdfFailure | null;
  readonly limitations: readonly PdfLimitation[];
}

export interface NewDocumentUpload {
  readonly ownerId: string;
  readonly opportunityId: OpportunityId;
  readonly fileName: string;
  readonly sha256: string;
  readonly content: Uint8Array;
  readonly association: {
    readonly officialDocumentId: string;
    readonly portfolioId: string;
  } | null;
}

export interface DocumentScope {
  readonly ownerId: string;
  readonly opportunityId: OpportunityId;
}

export interface DocumentClaim {
  readonly fileId: string;
  readonly storageKey: string;
  readonly leaseToken: string;
}

export type PdfInspection =
  | { readonly ok: true; readonly version: string; readonly pageCount: number }
  | {
      readonly ok: false;
      readonly version: string | null;
      readonly error: PdfFailure;
    };

export type PdfExtraction =
  | {
      readonly ok: true;
      readonly version: string;
      readonly pageCount: number;
      readonly pages: readonly PdfPage[];
      readonly limitations: readonly PdfLimitation[];
    }
  | Extract<PdfInspection, { ok: false }>;

export interface DocumentUploadRepository {
  findOpportunityExternalId(
    opportunityId: OpportunityId,
  ): Promise<string | null>;
  insert(upload: NewDocumentUpload): Promise<DocumentUpload>;
  findOwned(
    scope: DocumentScope,
    fileId: string,
  ): Promise<DocumentUpload | null>;
  findByDigest(
    scope: DocumentScope,
    sha256: string,
  ): Promise<DocumentUpload | null>;
  claim(leaseMs: number): Promise<DocumentClaim | null>;
  readClaimedContent(claim: DocumentClaim): Promise<Uint8Array | null>;
  finish(claim: DocumentClaim, result: PdfExtraction): Promise<void>;
}

export interface PdfExtractor {
  inspect(content: Uint8Array): Promise<PdfInspection>;
  extract(content: Uint8Array, signal?: AbortSignal): Promise<PdfExtraction>;
}
