import { Result } from '../../../shared/domain/result';

export const OPPORTUNITY_DOCUMENT_SOURCE_PORT = Symbol(
  'OPPORTUNITY_DOCUMENT_SOURCE_PORT',
);

export const DOCUMENT_DATASETS = [
  'f8va-cf4m',
  'kgcd-kt7i',
  '3skv-9na7',
  'nbae-kzan',
  'h4m3-b4e2',
  'dmgg-8hin',
] as const;

export type DocumentDataset = (typeof DOCUMENT_DATASETS)[number];

export type DocumentSourceFailure =
  | 'unavailable'
  | 'invalid_response'
  | 'timeout';

export type PortfolioResolution =
  | { readonly status: 'resolved'; readonly portfolioId: string }
  | {
      readonly status: 'unresolved';
      readonly reason: 'not_found' | 'ambiguous';
    };

export interface IndexedDocumentRecord {
  readonly officialDocumentId: string;
  readonly name: string | null;
  readonly extension: string | null;
  readonly uploadedAt: string | null;
  readonly declaredSizeBytes: number | null;
  readonly officialUrl: string | null;
  readonly contractId: string | null;
}

export type DocumentPartition =
  | {
      readonly status: 'complete';
      readonly records: readonly IndexedDocumentRecord[];
    }
  | {
      readonly status: 'partial';
      readonly records: readonly IndexedDocumentRecord[];
      readonly reason: DocumentSourceFailure | 'row_limit';
    }
  | { readonly status: 'failed'; readonly reason: DocumentSourceFailure };

export interface OpportunityDocumentSourcePort {
  resolvePortfolio(
    externalId: string,
  ): Promise<Result<PortfolioResolution, DocumentSourceFailure>>;
  listPartition(
    portfolioId: string,
    sourceDataset: DocumentDataset,
  ): Promise<DocumentPartition>;
}
