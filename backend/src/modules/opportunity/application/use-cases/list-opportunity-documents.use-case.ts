import {
  createOpportunityNotFoundError,
  OpportunityNotFoundError,
} from '../../../shared/domain/errors';
import { err, ok, Result } from '../../../shared/domain/result';
import { OpportunityId } from '../../../shared/domain/typed-id';
import {
  DOCUMENT_DATASETS,
  DocumentDataset,
  DocumentSourceFailure,
  IndexedDocumentRecord,
  OpportunityDocumentSourcePort,
} from '../../domain/ports/opportunity-document-source.port';
import { OpportunityRepositoryPort } from '../../domain/ports/opportunity.repository.port';

export const DOCUMENT_TYPES = [
  'draft_specifications',
  'final_specifications',
  'specifications',
  'amendment',
  'preliminary_studies',
  'technical_annex',
  'invitation',
  'contract',
  'execution',
  'unknown',
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export interface DocumentAssociation {
  readonly sourceDataset: DocumentDataset;
  readonly contractId: string | null;
}

interface DocumentMetadata {
  readonly name: string | null;
  readonly extension: string | null;
  readonly uploadedAt: string | null;
  readonly declaredSizeBytes: number | null;
  readonly officialUrl: string | null;
}

export interface OpportunityDocument extends DocumentMetadata {
  readonly officialDocumentId: string;
  readonly opportunityId: OpportunityId;
  readonly portfolioId: string;
  readonly sourceDataset: DocumentDataset;
  readonly contractIds: readonly string[];
  readonly associations: readonly DocumentAssociation[];
  readonly metadataConflict: boolean;
  readonly inferredType: DocumentType;
  readonly availability: 'indexed_unverified';
}

export interface DocumentDatasetCoverage {
  readonly sourceDataset: DocumentDataset;
  readonly status: 'complete' | 'partial' | 'failed';
  readonly reason?: DocumentSourceFailure | 'row_limit';
}

export interface OpportunityDocumentsPage {
  readonly opportunityId: OpportunityId;
  readonly portfolioId: string | null;
  readonly items: readonly OpportunityDocument[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly coverage: {
    readonly status: 'complete' | 'partial' | 'portfolio_unresolved';
    readonly portfolioReason?: 'not_found' | 'ambiguous';
    readonly sources: readonly DocumentDatasetCoverage[];
  };
}

export type DocumentIndexError =
  | OpportunityNotFoundError
  | {
      readonly type: 'DocumentIndexSourceError';
      readonly reason: DocumentSourceFailure | 'mixed_failures';
      readonly sources: readonly DocumentDatasetCoverage[];
    };

interface SourcedRecord {
  readonly record: IndexedDocumentRecord;
  readonly sourceDataset: DocumentDataset;
}

const TYPE_RULES: readonly (readonly [RegExp, DocumentType])[] = [
  [/^(?:\d+[\s._-]+)?adendas?\b/, 'amendment'],
  [
    /\b(?:acta de (?:inicio|suspension|reinicio|liquidacion)|informe de (?:avance|supervision|reinicio)|adicion y prorroga)\b/,
    'execution',
  ],
  [
    /\b(?:prepliego|proyecto de pliegos?|borrador de pliegos?)\b/,
    'draft_specifications',
  ],
  [/\bpliegos?\b.*\bdefinitiv[oa]s?\b/, 'final_specifications'],
  [/\bpliegos? de condiciones\b/, 'specifications'],
  [/\bestudios? previos?\b/, 'preliminary_studies'],
  [
    /\b(?:anexos? tecnicos?|fichas? tecnicas?|especificaciones tecnicas)\b/,
    'technical_annex',
  ],
  [/\binvitacion publica\b/, 'invitation'],
  [/\b(?:minuta|contrato firmado)\b/, 'contract'],
];

function inferType(name: string | null): DocumentType {
  const folded =
    name?.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase() ?? '';
  if (/\brespuestas? (?:a (?:las? )?)?observaciones\b/.test(folded)) {
    return 'unknown';
  }
  return TYPE_RULES.find(([pattern]) => pattern.test(folded))?.[1] ?? 'unknown';
}

const METADATA_FIELDS = [
  'name',
  'extension',
  'uploadedAt',
  'declaredSizeBytes',
  'officialUrl',
] as const satisfies readonly (keyof DocumentMetadata)[];

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function groupDocuments(
  rows: readonly SourcedRecord[],
  opportunityId: OpportunityId,
  portfolioId: string,
): OpportunityDocument[] {
  const groups = new Map<string, SourcedRecord[]>();
  for (const row of rows) {
    const id = row.record.officialDocumentId;
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([officialDocumentId, group]) => {
      // Keep one source row and prioritize a usable official reference.
      const values = (row: SourcedRecord) =>
        METADATA_FIELDS.map((field) => row.record[field]);
      group.sort((a, b) => {
        const av = values(a);
        const bv = values(b);
        return (
          Number(b.record.officialUrl !== null) -
            Number(a.record.officialUrl !== null) ||
          bv.filter((value) => value !== null).length -
            av.filter((value) => value !== null).length ||
          compareText(a.sourceDataset, b.sourceDataset) ||
          compareText(JSON.stringify(av), JSON.stringify(bv))
        );
      });
      const { record, sourceDataset } = group[0];
      const associations = [
        ...new Map(
          group.map(({ record: { contractId }, sourceDataset: dataset }) => [
            JSON.stringify([dataset, contractId]),
            { sourceDataset: dataset, contractId },
          ]),
        ).values(),
      ].sort(
        (a, b) =>
          compareText(a.sourceDataset, b.sourceDataset) ||
          compareText(a.contractId ?? '', b.contractId ?? ''),
      );
      const contractIds = [
        ...new Set(
          associations.flatMap(({ contractId }) =>
            contractId === null ? [] : [contractId],
          ),
        ),
      ].sort(compareText);
      const hasConflict = (field: keyof DocumentMetadata) =>
        new Set(
          group
            .map((row) => row.record[field])
            .filter((value) => value !== null),
        ).size > 1;

      return {
        officialDocumentId,
        opportunityId,
        portfolioId,
        name: record.name,
        extension: record.extension,
        uploadedAt: record.uploadedAt,
        declaredSizeBytes: record.declaredSizeBytes,
        officialUrl: record.officialUrl,
        sourceDataset,
        contractIds,
        associations,
        metadataConflict: METADATA_FIELDS.some(hasConflict),
        inferredType: hasConflict('name') ? 'unknown' : inferType(record.name),
        availability: 'indexed_unverified',
      };
    });
}

export class ListOpportunityDocumentsUseCase {
  constructor(
    private readonly opportunities: Pick<OpportunityRepositoryPort, 'findById'>,
    private readonly documents: OpportunityDocumentSourcePort,
  ) {}

  async execute(input: {
    opportunityId: OpportunityId;
    page: number;
    pageSize: number;
  }): Promise<Result<OpportunityDocumentsPage, DocumentIndexError>> {
    const { opportunityId, page, pageSize } = input;
    const opportunity = await this.opportunities.findById(opportunityId);
    if (!opportunity) return err(createOpportunityNotFoundError(opportunityId));

    const resolution = await this.documents.resolvePortfolio(
      opportunity.source.externalId,
    );
    if (!resolution.ok) {
      return err({
        type: 'DocumentIndexSourceError',
        reason: resolution.error,
        sources: [],
      });
    }
    if (resolution.value.status === 'unresolved') {
      return ok({
        opportunityId,
        portfolioId: null,
        items: [],
        page,
        pageSize,
        total: 0,
        coverage: {
          status: 'portfolio_unresolved',
          portfolioReason: resolution.value.reason,
          sources: [],
        },
      });
    }

    const { portfolioId } = resolution.value;
    const partitions = await Promise.all(
      DOCUMENT_DATASETS.map(async (sourceDataset) => ({
        sourceDataset,
        partition: await this.documents.listPartition(
          portfolioId,
          sourceDataset,
        ),
      })),
    );
    const sources = partitions.map(
      ({ sourceDataset, partition }): DocumentDatasetCoverage => ({
        sourceDataset,
        status: partition.status,
        ...(partition.status === 'complete'
          ? {}
          : { reason: partition.reason }),
      }),
    );
    const failures = partitions.flatMap(({ partition }) =>
      partition.status === 'failed' ? [partition.reason] : [],
    );
    if (failures.length === partitions.length) {
      return err({
        type: 'DocumentIndexSourceError',
        reason: new Set(failures).size === 1 ? failures[0] : 'mixed_failures',
        sources,
      });
    }

    const all = groupDocuments(
      partitions.flatMap(({ partition, sourceDataset }) =>
        partition.status === 'failed'
          ? []
          : partition.records.map((record) => ({ record, sourceDataset })),
      ),
      opportunityId,
      portfolioId,
    );
    const offset = (page - 1) * pageSize;
    return ok({
      opportunityId,
      portfolioId,
      items: all.slice(offset, offset + pageSize),
      page,
      pageSize,
      total: all.length,
      coverage: {
        status: sources.every((source) => source.status === 'complete')
          ? 'complete'
          : 'partial',
        sources,
      },
    });
  }
}
