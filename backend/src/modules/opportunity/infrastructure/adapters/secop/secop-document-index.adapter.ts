import { z } from 'zod';
import { err, ok, Result } from '../../../../shared/domain/result';
import {
  DocumentDataset,
  DocumentPartition,
  DocumentSourceFailure,
  IndexedDocumentRecord,
  OpportunityDocumentSourcePort,
  PortfolioResolution,
} from '../../../domain/ports/opportunity-document-source.port';
import { nullIfPlaceholder } from './normalizers';

const SOCRATA_ROOT = 'https://www.datos.gov.co/resource/';
const PROCESS_DATASET = 'p6dx-8zbt';
const PAGE_SIZE = 250;
const MAX_ROWS_PER_PARTITION = 2000;
const QUERY_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const SECOP_PROCESS_ID = /^CO1\.[A-Z0-9]{1,16}\.\d{1,24}$/;
const PORTFOLIO_ID = /^CO1\.BDOS\.\d{1,24}$/;

const textField = z.string().nullish();
const sourceTimestamp = z.iso.datetime({ local: true, offset: true });
const integerField = z.union([
  z.string().regex(/^\d+$/),
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
]);
const portfolioRows = z
  .array(
    z.object({
      id_del_proceso: z.string(),
      id_del_portafolio: z.string().regex(PORTFOLIO_ID),
    }),
  )
  .max(2);
const documentRow = z.object({
  proceso: z.string(),
  id_documento: integerField,
  nombre_archivo: textField,
  extensi_n: textField,
  fecha_carga: textField
    .transform(nullIfPlaceholder)
    .pipe(sourceTimestamp.nullable()),
  tamanno_archivo: integerField.nullish(),
  n_mero_de_contrato: textField,
  url_descarga_documento: z.object({ url: textField }).nullish(),
});
const documentRows = z.array(documentRow);
type RawDocument = z.infer<typeof documentRow>;

function officialUrl(
  value: string | null | undefined,
  documentId: string,
): string | null {
  if (!value?.trim()) return null;
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    const linkedIds = [...url.searchParams]
      .filter(([key]) => key.toLowerCase() === 'documentid')
      .map(([, id]) => id);
    return url.protocol === 'https:' &&
      url.hostname === 'community.secop.gov.co' &&
      !url.port &&
      !url.username &&
      !url.password &&
      (linkedIds.length === 0 ||
        (linkedIds.length === 1 && linkedIds[0] === documentId))
      ? trimmed
      : null;
  } catch {
    return null;
  }
}

function normalize(row: RawDocument): IndexedDocumentRecord {
  const size = row.tamanno_archivo == null ? null : Number(row.tamanno_archivo);
  const documentId = String(row.id_documento);
  return {
    officialDocumentId: documentId,
    name: nullIfPlaceholder(row.nombre_archivo) ?? null,
    extension:
      nullIfPlaceholder(row.extensi_n)?.replace(/^\./, '').toLowerCase() ||
      null,
    uploadedAt: row.fecha_carga,
    declaredSizeBytes: Number.isSafeInteger(size) ? size : null,
    officialUrl: officialUrl(row.url_descarga_documento?.url, documentId),
    contractId: nullIfPlaceholder(row.n_mero_de_contrato) ?? null,
  };
}

export class SecopDocumentIndexAdapter
  implements OpportunityDocumentSourcePort
{
  constructor(
    private readonly appToken?: string,
    private readonly fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async resolvePortfolio(
    externalId: string,
  ): Promise<Result<PortfolioResolution, DocumentSourceFailure>> {
    if (!SECOP_PROCESS_ID.test(externalId)) {
      return ok({ status: 'unresolved', reason: 'not_found' });
    }

    const result = await this.query(
      PROCESS_DATASET,
      {
        $where: `id_del_proceso = '${externalId}' AND id_del_portafolio LIKE 'CO1.BDOS.%'`,
        $select: 'id_del_proceso,id_del_portafolio',
        $group: 'id_del_proceso,id_del_portafolio',
        $order: 'id_del_portafolio ASC',
        $limit: '2',
      },
      portfolioRows,
      AbortSignal.timeout(QUERY_TIMEOUT_MS),
    );
    if (!result.ok) return result;
    if (result.value.some((row) => row.id_del_proceso !== externalId)) {
      return err('invalid_response');
    }

    // The upstream query groups raw IDs. Never collapse variants after LIMIT.
    const [first, second] = result.value;
    if (!first) return ok({ status: 'unresolved', reason: 'not_found' });
    if (second) {
      if (first.id_del_portafolio === second.id_del_portafolio) {
        return err('invalid_response');
      }
      return ok({ status: 'unresolved', reason: 'ambiguous' });
    }
    return ok({ status: 'resolved', portfolioId: first.id_del_portafolio });
  }

  async listPartition(
    portfolioId: string,
    sourceDataset: DocumentDataset,
  ): Promise<DocumentPartition> {
    if (!PORTFOLIO_ID.test(portfolioId)) {
      return { status: 'failed', reason: 'invalid_response' };
    }

    const signal = AbortSignal.timeout(QUERY_TIMEOUT_MS);
    const records: IndexedDocumentRecord[] = [];
    for (
      let offset = 0;
      offset <= MAX_ROWS_PER_PARTITION;
      offset += PAGE_SIZE
    ) {
      const limit = offset === MAX_ROWS_PER_PARTITION ? 1 : PAGE_SIZE;
      const page = await this.query(
        sourceDataset,
        {
          $where: `proceso = '${portfolioId}'`,
          $select:
            'proceso,id_documento,nombre_archivo,extensi_n,fecha_carga,tamanno_archivo,url_descarga_documento,n_mero_de_contrato',
          $order: 'id_documento ASC,:id ASC',
          $limit: String(limit),
          $offset: String(offset),
        },
        documentRows.refine(
          (rows) =>
            rows.length <= limit &&
            rows.every((row) => row.proceso === portfolioId),
        ),
        signal,
      );
      if (!page.ok) {
        return records.length
          ? { status: 'partial', records, reason: page.error }
          : { status: 'failed', reason: page.error };
      }
      if (offset === MAX_ROWS_PER_PARTITION && page.value.length > 0) {
        return { status: 'partial', records, reason: 'row_limit' };
      }

      records.push(...page.value.map(normalize));
      if (page.value.length < limit) break;
    }
    return { status: 'complete', records };
  }

  private async query<T>(
    dataset: DocumentDataset | typeof PROCESS_DATASET,
    parameters: Record<string, string>,
    schema: z.ZodType<T>,
    signal: AbortSignal,
  ): Promise<Result<T, DocumentSourceFailure>> {
    const url = new URL(`${dataset}.json`, SOCRATA_ROOT);
    url.search = new URLSearchParams(parameters).toString();
    try {
      const response = await this.fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...(this.appToken ? { 'X-App-Token': this.appToken } : {}),
        },
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return err('unavailable');
      }
      const reader = response.body?.getReader();
      if (!reader) return err('invalid_response');
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let size = 0;
      let body = '';
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > MAX_RESPONSE_BYTES) return err('invalid_response');
          body += decoder.decode(next.value, { stream: true });
        }
        body += decoder.decode();
      } catch {
        return err(signal.aborted ? 'timeout' : 'invalid_response');
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      try {
        const parsed = schema.safeParse(JSON.parse(body));
        return parsed.success ? ok(parsed.data) : err('invalid_response');
      } catch {
        return err('invalid_response');
      }
    } catch {
      return err(signal.aborted ? 'timeout' : 'unavailable');
    }
  }
}
