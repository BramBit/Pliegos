import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import {
  DOCUMENT_UPLOAD_STATUSES,
  DocumentUpload,
  PDF_FAILURES,
  PDF_LIMITATIONS,
  PDF_PAGE_METHODS,
  PDF_PAGE_STATUSES,
  PdfFailure,
  PdfLimitation,
  PdfPage,
} from '../../../domain/ports/document-upload.port';
import { OpportunityId } from '../../../../shared/domain/typed-id';

export const uploadBodySchema = z.strictObject({
  officialDocumentId: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^\p{Cc}\p{Cf}\s]+$/u)
    .optional(),
});

class PdfPageDto implements PdfPage {
  @ApiProperty({ type: String, format: 'uuid' })
  fileId!: string;
  @ApiProperty({ type: Number, minimum: 1 })
  pageNumber!: number;

  @ApiProperty({ type: String })
  text!: string;

  @ApiProperty({ enum: [...PDF_PAGE_METHODS] })
  extractionMethod!: PdfPage['extractionMethod'];

  @ApiProperty({ enum: [...PDF_PAGE_STATUSES] })
  status!: PdfPage['status'];

  @ApiProperty({ enum: [...PDF_FAILURES], nullable: true })
  error!: PdfFailure | null;
}

export class DocumentUploadDto implements DocumentUpload {
  @ApiProperty({ type: String, format: 'uuid' })
  fileId!: string;

  @ApiProperty({ type: String })
  opportunityId!: OpportunityId;

  @ApiProperty({ enum: ['manual_upload'] })
  source!: 'manual_upload';

  @ApiProperty({ type: String })
  fileName!: string;

  @ApiProperty({ type: Number })
  sizeBytes!: number;

  @ApiProperty({ type: String, pattern: '^[0-9a-f]{64}$' })
  sha256!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'ID declarado en la carga y localizado en el índice del portafolio.',
  })
  officialDocumentId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  validatedPortfolioId!: string | null;

  @ApiProperty({ enum: ['none', 'index_validated'] })
  associationStatus!: 'none' | 'index_validated';

  @ApiProperty({
    enum: ['unverified'],
    nullable: true,
    description:
      'La asociación al índice no verifica la igualdad del contenido.',
  })
  contentMatch!: 'unverified' | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  associationValidatedAt!: Date | null;

  @ApiProperty({ enum: [...DOCUMENT_UPLOAD_STATUSES] })
  status!: DocumentUpload['status'];

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  processedAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
  extractorVersion!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  pageCount!: number | null;

  @ApiProperty({
    type: [PdfPageDto],
    description:
      'Texto acotado por la configuración del extractor, con numeración original de página.',
  })
  pages!: readonly PdfPageDto[];

  @ApiProperty({ enum: [...PDF_FAILURES], nullable: true })
  error!: PdfFailure | null;

  @ApiProperty({ enum: [...PDF_LIMITATIONS], isArray: true })
  limitations!: readonly PdfLimitation[];
}
