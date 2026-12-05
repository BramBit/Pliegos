import { createHash } from 'node:crypto';
import { err, ok, Result } from '../../../shared/domain/result';
import {
  DocumentScope,
  DocumentUpload,
  DocumentUploadRepository,
  PdfExtractor,
  PdfFailure,
} from '../../domain/ports/document-upload.port';
import {
  DOCUMENT_DATASETS,
  OpportunityDocumentSourcePort,
} from '../../domain/ports/opportunity-document-source.port';

export type UploadError =
  | PdfFailure
  | 'empty_file'
  | 'unsupported_format'
  | 'opportunity_not_found'
  | 'official_document_not_found'
  | 'document_index_unavailable'
  | 'duplicate_association_conflict';

interface UploadInput extends DocumentScope {
  readonly fileName: string;
  readonly mimeType: string;
  readonly content: Uint8Array;
  readonly officialDocumentId?: string;
}

export class UploadOpportunityDocument {
  constructor(
    private readonly index: OpportunityDocumentSourcePort,
    private readonly repository: DocumentUploadRepository,
    private readonly extractor: PdfExtractor,
    private readonly maxBytes: number,
  ) {}

  async execute(
    input: UploadInput,
  ): Promise<Result<DocumentUpload, UploadError>> {
    const { content, officialDocumentId } = input;
    const fileName = (input.fileName.split(/[/\\]/).at(-1) ?? '')
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim();
    if (!content.byteLength) return err('empty_file');
    if (content.byteLength > this.maxBytes) return err('size_limit');
    if (
      input.mimeType !== 'application/pdf' ||
      !/\.pdf$/i.test(fileName) ||
      fileName.length > 255
    ) {
      return err('unsupported_format');
    }

    const externalId = await this.repository.findOpportunityExternalId(
      input.opportunityId,
    );
    if (externalId === null) return err('opportunity_not_found');
    const sha256 = createHash('sha256').update(content).digest('hex');
    const existing = await this.repository.findByDigest(input, sha256);
    if (existing) return this.matchAssociation(existing, officialDocumentId);

    const inspection = await this.extractor.inspect(content);
    if (!inspection.ok) return err(inspection.error);

    let association = null;
    if (officialDocumentId !== undefined) {
      const resolution = await this.index.resolvePortfolio(externalId);
      if (!resolution.ok) return err('document_index_unavailable');
      if (resolution.value.status === 'unresolved')
        return err('official_document_not_found');
      const { portfolioId } = resolution.value;
      const partitions = await Promise.all(
        DOCUMENT_DATASETS.map((dataset) =>
          this.index.listPartition(portfolioId, dataset),
        ),
      );
      const match = partitions.some(
        (partition) =>
          partition.status !== 'failed' &&
          partition.records.some(
            (record) => record.officialDocumentId === officialDocumentId,
          ),
      );
      if (!match) {
        return err(
          partitions.every((partition) => partition.status === 'complete')
            ? 'official_document_not_found'
            : 'document_index_unavailable',
        );
      }
      association = { officialDocumentId, portfolioId };
    }

    const stored = await this.repository.insert({
      ...input,
      fileName,
      sha256,
      association,
    });
    return this.matchAssociation(stored, officialDocumentId);
  }

  private matchAssociation(
    upload: DocumentUpload,
    officialDocumentId?: string,
  ): Result<DocumentUpload, UploadError> {
    return officialDocumentId === undefined ||
      upload.officialDocumentId === officialDocumentId
      ? ok(upload)
      : err('duplicate_association_conflict');
  }
}

export class GetOpportunityDocumentUpload {
  constructor(private readonly repository: DocumentUploadRepository) {}

  execute(
    scope: DocumentScope,
    fileId: string,
  ): Promise<DocumentUpload | null> {
    return this.repository.findOwned(scope, fileId);
  }
}

export class ProcessOpportunityDocument {
  constructor(
    private readonly repository: DocumentUploadRepository,
    private readonly extractor: PdfExtractor,
    private readonly leaseMs: number,
  ) {}

  async execute(signal?: AbortSignal): Promise<boolean> {
    const claim = await this.repository.claim(this.leaseMs);
    if (!claim) return false;
    const content = await this.repository.readClaimedContent(claim);
    if (content) {
      const result = await this.extractor.extract(content, signal);
      await this.repository.finish(claim, result);
    }
    return true;
  }
}
