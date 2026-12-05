import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';
import {
  DOCUMENT_TYPES,
  DocumentAssociation,
  DocumentDatasetCoverage,
  DocumentType,
  OpportunityDocument,
  OpportunityDocumentsPage,
} from '../../../application/use-cases/list-opportunity-documents.use-case';
import {
  DOCUMENT_DATASETS,
  DocumentDataset,
  DocumentSourceFailure,
} from '../../../domain/ports/opportunity-document-source.port';
import { OpportunityId } from '../../../../shared/domain/typed-id';

export const DOCUMENT_PAGE_DEFAULT = 1;
export const DOCUMENT_PAGE_SIZE_DEFAULT = 20;
export const DOCUMENT_PAGE_SIZE_MAX = 100;
export const DOCUMENT_PAGE_MAX = 12000;
export const OPPORTUNITY_DOCUMENT_ID_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
export const opportunityDocumentIdSchema = z
  .string()
  .regex(OPPORTUNITY_DOCUMENT_ID_PATTERN);
export const opportunityDocumentsQuerySchema = z.strictObject({
  page: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().max(DOCUMENT_PAGE_MAX))
    .optional()
    .default(DOCUMENT_PAGE_DEFAULT),
  pageSize: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().max(DOCUMENT_PAGE_SIZE_MAX))
    .optional()
    .default(DOCUMENT_PAGE_SIZE_DEFAULT),
});
export type OpportunityDocumentsQuery = z.output<
  typeof opportunityDocumentsQuerySchema
>;

class DocumentAssociationDto implements DocumentAssociation {
  @ApiProperty({ enum: [...DOCUMENT_DATASETS] })
  sourceDataset!: DocumentDataset;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Contrato registrado en la fila fuente, si existe.',
  })
  contractId!: string | null;
}

class OpportunityDocumentDto implements OpportunityDocument {
  @ApiProperty({ type: String, example: '763330275' })
  officialDocumentId!: string;

  @ApiProperty({ type: String })
  opportunityId!: OpportunityId;

  @ApiProperty({ example: 'CO1.BDOS.10083362' })
  portfolioId!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'pdf' })
  extension!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-03-10T19:00:00.000',
    description: 'Valor de la fuente. Se conserva sin añadir zona horaria.',
  })
  uploadedAt!: string | null;

  @ApiProperty({ type: 'integer', nullable: true, minimum: 0 })
  declaredSizeBytes!: number | null;

  @ApiProperty({
    type: String,
    format: 'uri',
    nullable: true,
    description:
      'Enlace oficial registrado, con acceso al binario sin verificar.',
  })
  officialUrl!: string | null;

  @ApiProperty({ type: [String] })
  contractIds!: string[];

  @ApiProperty({
    enum: [...DOCUMENT_DATASETS],
    description: 'Conjunto de la fila elegida para presentar los metadatos.',
  })
  sourceDataset!: DocumentDataset;

  @ApiProperty({
    type: [DocumentAssociationDto],
    description:
      'Asociaciones observadas y deduplicadas por conjunto y contrato, incluido contrato nulo.',
  })
  associations!: DocumentAssociationDto[];

  @ApiProperty({
    description:
      'Se observaron valores distintos para un metadato del mismo ID.',
  })
  metadataConflict!: boolean;

  @ApiProperty({
    enum: [...DOCUMENT_TYPES],
    description:
      'Inferencia por nombre, sin comprobación de contenido o vigencia.',
  })
  inferredType!: DocumentType;

  @ApiProperty({ enum: ['indexed_unverified'] })
  availability!: 'indexed_unverified';
}

class DocumentDatasetCoverageDto implements DocumentDatasetCoverage {
  @ApiProperty({ enum: [...DOCUMENT_DATASETS] })
  sourceDataset!: DocumentDataset;

  @ApiProperty({ enum: ['complete', 'partial', 'failed'] })
  status!: DocumentDatasetCoverage['status'];

  @ApiPropertyOptional({
    enum: ['unavailable', 'invalid_response', 'timeout', 'row_limit'],
  })
  reason?: DocumentSourceFailure | 'row_limit';
}

class DocumentCoverageDto {
  @ApiProperty({ enum: ['complete', 'partial', 'portfolio_unresolved'] })
  status!: OpportunityDocumentsPage['coverage']['status'];

  @ApiPropertyOptional({ enum: ['not_found', 'ambiguous'] })
  portfolioReason?: 'not_found' | 'ambiguous';

  @ApiProperty({ type: [DocumentDatasetCoverageDto] })
  sources!: DocumentDatasetCoverageDto[];
}

export class OpportunityDocumentsPageDto implements OpportunityDocumentsPage {
  @ApiProperty({ type: String })
  opportunityId!: OpportunityId;

  @ApiProperty({ type: String, nullable: true })
  portfolioId!: string | null;

  @ApiProperty({ type: [OpportunityDocumentDto] })
  items!: OpportunityDocumentDto[];

  @ApiProperty({ type: 'integer', minimum: 1 })
  page!: number;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: DOCUMENT_PAGE_SIZE_MAX })
  pageSize!: number;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    description:
      'Total de documentos distintos recuperados. Si la cobertura es parcial, el total es parcial.',
  })
  total!: number;

  @ApiProperty({ type: DocumentCoverageDto })
  coverage!: DocumentCoverageDto;
}
