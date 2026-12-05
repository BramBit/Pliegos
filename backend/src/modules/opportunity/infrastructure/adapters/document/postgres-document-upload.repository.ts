import { Pool, PoolClient, QueryResultRow } from 'pg';
import {
  DocumentClaim,
  DocumentScope,
  DocumentUpload,
  DocumentUploadRepository,
  NewDocumentUpload,
  PdfExtraction,
} from '../../../domain/ports/document-upload.port';

const METADATA = `
  file_id AS "fileId", opportunity_id AS "opportunityId", source,
  file_name AS "fileName", size_bytes AS "sizeBytes", sha256,
  official_document_id AS "officialDocumentId", validated_portfolio_id AS "validatedPortfolioId",
  association_validated_at AS "associationValidatedAt", status,
  created_at AS "createdAt", processed_at AS "processedAt",
  extractor_version AS "extractorVersion", page_count AS "pageCount",
  pages, error, limitations
`;

export class PostgresDocumentUploadRepository
  implements DocumentUploadRepository
{
  private pendingConnections = 0;

  constructor(private readonly pool: Pool) {}

  private async query<T extends QueryResultRow>(
    text: string,
    values: unknown[],
  ) {
    // Cap unresolved acquisitions while the shared pool is unavailable.
    if (this.pendingConnections >= 8)
      throw new Error('Document storage is busy');
    this.pendingConnections++;
    let expired = false;
    let timer: NodeJS.Timeout | undefined;
    const connection = this.pool
      .connect()
      .then((client) => {
        if (expired) {
          client.release();
          throw new Error('Document storage connection timed out');
        }
        return client;
      })
      .finally(() => this.pendingConnections--);
    const deadline = new Promise<PoolClient>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new Error('Document storage connection timed out'));
      }, 2000);
    });
    const client = await Promise.race([connection, deadline]).finally(() =>
      clearTimeout(timer),
    );
    try {
      const config = { text, values, query_timeout: 5000 };
      const result = await client.query<T>(config);
      client.release();
      return result;
    } catch (error) {
      // A client-side timeout can leave a statement running. Discard the connection.
      client.release(true);
      throw error;
    }
  }

  async findOpportunityExternalId(
    opportunityId: DocumentScope['opportunityId'],
  ): Promise<string | null> {
    const { rows } = await this.query<{ source_external_id: string }>(
      'SELECT source_external_id FROM opportunities WHERE id = $1',
      [opportunityId],
    );
    return rows[0]?.source_external_id ?? null;
  }

  async insert(upload: NewDocumentUpload): Promise<DocumentUpload> {
    const { ownerId, opportunityId, fileName, sha256, content, association } =
      upload;
    const { rows } = await this.query<DocumentUpload>(
      `
      INSERT INTO opportunity_document_uploads (
        owner_id, opportunity_id, file_name, sha256, size_bytes, file_content,
        official_document_id, validated_portfolio_id, association_validated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $7::varchar IS NOT NULL THEN now() END)
      ON CONFLICT (owner_id, opportunity_id, sha256) DO NOTHING
      RETURNING ${METADATA}
    `,
      [
        ownerId,
        opportunityId,
        fileName,
        sha256,
        content.byteLength,
        Buffer.from(content.buffer, content.byteOffset, content.byteLength),
        association?.officialDocumentId ?? null,
        association?.portfolioId ?? null,
      ],
    );
    const stored = rows[0] ?? (await this.findByDigest(upload, sha256));
    if (!stored) throw new Error('Document upload no longer available');
    return stored;
  }

  async findOwned(
    scope: DocumentScope,
    fileId: string,
  ): Promise<DocumentUpload | null> {
    const { rows } = await this.query<DocumentUpload>(
      `
      SELECT ${METADATA} FROM opportunity_document_uploads
      WHERE owner_id = $1 AND opportunity_id = $2 AND file_id = $3
    `,
      [scope.ownerId, scope.opportunityId, fileId],
    );
    return rows[0] ?? null;
  }

  async findByDigest(
    scope: DocumentScope,
    sha256: string,
  ): Promise<DocumentUpload | null> {
    const { rows } = await this.query<DocumentUpload>(
      `
      SELECT ${METADATA} FROM opportunity_document_uploads
      WHERE owner_id = $1 AND opportunity_id = $2 AND sha256 = $3
    `,
      [scope.ownerId, scope.opportunityId, sha256],
    );
    return rows[0] ?? null;
  }

  async claim(leaseMs: number): Promise<DocumentClaim | null> {
    const { rows } = await this.query<DocumentClaim>(
      `
      WITH expired AS (
        SELECT file_id FROM opportunity_document_uploads
        WHERE status = 'processing' AND attempts = 3 AND available_at <= now()
        ORDER BY available_at, file_id LIMIT 25 FOR UPDATE SKIP LOCKED
      ), exhausted AS (
        UPDATE opportunity_document_uploads AS upload
        SET status = 'failed', lease_token = NULL, processed_at = now(),
            error = 'infrastructure_unavailable'
        FROM expired WHERE upload.file_id = expired.file_id
      ), next_upload AS (
        SELECT file_id FROM opportunity_document_uploads
        WHERE status IN ('pending', 'processing') AND available_at <= now() AND attempts < 3
        ORDER BY available_at, file_id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE opportunity_document_uploads AS upload
      SET status = 'processing', lease_token = gen_random_uuid(), attempts = attempts + 1,
          available_at = now() + ($1::int * interval '1 millisecond')
      FROM next_upload WHERE upload.file_id = next_upload.file_id
      RETURNING upload.file_id AS "fileId", storage_key AS "storageKey", lease_token AS "leaseToken"
    `,
      [leaseMs],
    );
    return rows[0] ?? null;
  }

  async readClaimedContent(claim: DocumentClaim): Promise<Uint8Array | null> {
    const { rows } = await this.query<{ file_content: Buffer }>(
      `
      SELECT file_content FROM opportunity_document_uploads
      WHERE file_id = $1 AND storage_key = $2 AND lease_token = $3 AND available_at > now()
    `,
      [claim.fileId, claim.storageKey, claim.leaseToken],
    );
    return rows[0]?.file_content ?? null;
  }

  async finish(claim: DocumentClaim, result: PdfExtraction): Promise<void> {
    const pages = result.ok ? result.pages : [];
    const hasText = pages.some((page) => page.text.length > 0);
    const incomplete = pages.some(
      (page) => page.status === 'failed' || page.status === 'partial',
    );
    const error = result.ok
      ? (pages.find((page) => page.error !== null)?.error ?? null)
      : result.error;
    const status =
      !result.ok || (incomplete && !hasText)
        ? 'failed'
        : incomplete
          ? 'partially_extracted'
          : hasText
            ? 'extracted'
            : 'no_extractable_text';
    const retryable =
      status === 'failed' && error === 'infrastructure_unavailable';
    await this.query(
      `
      UPDATE opportunity_document_uploads
      SET status = CASE WHEN $4 AND attempts < 3 THEN 'pending' ELSE $5 END,
          available_at = now() + (attempts * interval '5 seconds'), lease_token = NULL,
          processed_at = CASE WHEN $4 AND attempts < 3 THEN NULL ELSE now() END,
          extractor_version = $6, page_count = $7, pages = $8, error = $9, limitations = $10
      WHERE file_id = $1 AND storage_key = $2 AND lease_token = $3 AND available_at > now()
    `,
      [
        claim.fileId,
        claim.storageKey,
        claim.leaseToken,
        retryable,
        status,
        result.version,
        result.ok ? result.pageCount : null,
        JSON.stringify(pages),
        error,
        result.ok ? result.limitations : [],
      ],
    );
  }
}
