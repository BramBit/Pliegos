import { IncomingMessage } from 'node:http';
import {
  BadRequestException,
  Body,
  Controller,
  ExecutionContext,
  Get,
  Header,
  HttpCode,
  HttpException,
  Injectable,
  NestInterceptor,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  PayloadTooLargeException,
  Post,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
  CallHandler,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { defer, finalize } from 'rxjs';
import { z } from 'zod';
import {
  CurrentUser,
  CurrentUserPayload,
} from '../../../auth/infrastructure/security/current-user.decorator';
import { asOpportunityId } from '../../../shared/domain/typed-id';
import { ErrorEnvelopeDto } from '../../../shared/infrastructure/http/response.dtos';
import { ZodValidationPipe } from '../../../shared/infrastructure/http/zod-validation.pipe';
import {
  GetOpportunityDocumentUpload,
  UploadError,
  UploadOpportunityDocument,
} from '../../application/use-cases/document-upload.use-cases';
import { DocumentUpload } from '../../domain/ports/document-upload.port';
import {
  DocumentUploadDto,
  uploadBodySchema,
} from './dtos/document-upload.dto';
import {
  OPPORTUNITY_DOCUMENT_ID_PATTERN,
  opportunityDocumentIdSchema,
} from './dtos/opportunity-documents.dto';

const UPLOAD_ERRORS: Record<UploadError, [number, string]> = {
  empty_file: [422, 'El archivo está vacío.'],
  unsupported_format: [
    415,
    'Se requiere un archivo .pdf con tipo application/pdf.',
  ],
  size_limit: [413, 'El PDF supera el límite de tamaño.'],
  opportunity_not_found: [404, 'No se encontró la oportunidad.'],
  official_document_not_found: [
    422,
    'El documento declarado no se encontró en el portafolio de la oportunidad.',
  ],
  document_index_unavailable: [
    503,
    'No fue posible validar la asociación en el índice documental.',
  ],
  duplicate_association_conflict: [
    409,
    'Ya existe una carga con este contenido y una asociación diferente.',
  ],
  malformed_pdf: [422, 'La estructura del PDF no es válida.'],
  encrypted_pdf: [422, 'El PDF está cifrado.'],
  page_limit: [422, 'El PDF supera el límite de páginas.'],
  extractor_timeout: [422, 'El PDF excede el tiempo de procesamiento.'],
  extractor_resource_limit: [
    422,
    'El PDF excede los recursos de procesamiento.',
  ],
  ocr_failed: [503, 'No fue posible procesar temporalmente la página.'],
  ocr_page_limit: [422, 'El documento supera el límite de páginas con OCR.'],
  infrastructure_unavailable: [
    503,
    'La carga documental está temporalmente indisponible.',
  ],
};

@Injectable()
export class DocumentUploadAdmission implements NestInterceptor {
  private active = 0;

  intercept(_context: ExecutionContext, next: CallHandler) {
    return defer(() => {
      if (this.active >= 4)
        throw new ServiceUnavailableException(
          'La carga documental está temporalmente ocupada.',
        );
      this.active++;
      return defer(() => next.handle()).pipe(finalize(() => this.active--));
    });
  }
}

@Injectable()
export class PdfMultipartInterceptor extends FileInterceptor('file') {
  override async intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<IncomingMessage>();
    // Abort an incomplete upload instead of retaining a multipart slot indefinitely.
    const deadline = setTimeout(() => request.destroy(), 30_000);
    try {
      return await super.intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException) {
        throw new PayloadTooLargeException(
          'El PDF supera el límite de tamaño.',
        );
      }
      throw new BadRequestException(
        'Se requiere un formulario multipart con un archivo y una asociación opcional.',
      );
    } finally {
      clearTimeout(deadline);
    }
  }
}

function response(upload: DocumentUpload): DocumentUploadDto {
  return {
    ...upload,
    pages: upload.pages.map((page) => ({ ...page, fileId: upload.fileId })),
    associationStatus:
      upload.officialDocumentId === null ? 'none' : 'index_validated',
    contentMatch: upload.officialDocumentId === null ? null : 'unverified',
  };
}

@ApiTags('Opportunities')
@ApiBearerAuth()
@ApiParam({
  name: 'opportunityId',
  schema: { type: 'string', pattern: OPPORTUNITY_DOCUMENT_ID_PATTERN.source },
})
@ApiResponse({
  status: 400,
  type: ErrorEnvelopeDto,
  description: 'Identificadores o solicitud inválidos.',
})
@ApiResponse({
  status: 401,
  type: ErrorEnvelopeDto,
  description: 'JWT Bearer ausente, inválido o expirado.',
})
@ApiResponse({
  status: 404,
  type: ErrorEnvelopeDto,
  description: 'Recurso inexistente o fuera del alcance del propietario.',
})
@ApiResponse({
  status: 429,
  type: ErrorEnvelopeDto,
  description: 'Límite de solicitudes alcanzado.',
})
@ApiResponse({
  status: 503,
  type: ErrorEnvelopeDto,
  description: 'Servicio temporalmente indisponible.',
})
@Controller('opportunities/:opportunityId/document-uploads')
export class OpportunityDocumentUploadsController {
  constructor(
    private readonly uploadDocument: UploadOpportunityDocument,
    private readonly getUpload: GetOpportunityDocumentUpload,
  ) {}

  @Post()
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(DocumentUploadAdmission, PdfMultipartInterceptor)
  @ApiOperation({ summary: 'Cargar un PDF privado para extracción asíncrona.' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        officialDocumentId: { type: 'string', minLength: 1, maxLength: 255 },
      },
    },
  })
  @ApiResponse({
    status: 202,
    type: DocumentUploadDto,
    description:
      'Carga aceptada. Un reenvío del mismo contenido devuelve el mismo fileId y su estado actual.',
  })
  @ApiResponse({
    status: 409,
    type: ErrorEnvelopeDto,
    description: 'El PDF ya está registrado con una asociación diferente.',
  })
  @ApiResponse({
    status: 413,
    type: ErrorEnvelopeDto,
    description: 'El PDF supera el límite de tamaño.',
  })
  @ApiResponse({
    status: 415,
    type: ErrorEnvelopeDto,
    description: 'Formato no admitido.',
  })
  @ApiResponse({
    status: 422,
    type: ErrorEnvelopeDto,
    description:
      'PDF inválido, límites de procesamiento o asociación ajena al portafolio.',
  })
  async upload(
    @CurrentUser() user: CurrentUserPayload,
    @Param('opportunityId', new ZodValidationPipe(opportunityDocumentIdSchema))
    opportunityId: string,
    @Body(new ZodValidationPipe(uploadBodySchema))
    body: z.output<typeof uploadBodySchema>,
    @UploadedFile()
    file?: { buffer: Buffer; originalname: string; mimetype: string },
  ): Promise<DocumentUploadDto> {
    if (!file) throw new BadRequestException('Se requiere el archivo PDF.');
    const result = await this.uploadDocument
      .execute({
        ownerId: user.sub,
        opportunityId: asOpportunityId(opportunityId),
        officialDocumentId: body.officialDocumentId,
        fileName: file.originalname,
        mimeType: file.mimetype,
        content: file.buffer,
      })
      .catch(() => {
        throw new ServiceUnavailableException(
          'La carga documental está temporalmente indisponible.',
        );
      });
    if (result.ok) return response(result.value);
    const [status, message] = UPLOAD_ERRORS[result.error];
    throw new HttpException({ error: result.error, message }, status);
  }

  @Get(':fileId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Consultar el estado y resultado de un PDF propio.',
  })
  @ApiParam({ name: 'fileId', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, type: DocumentUploadDto })
  async get(
    @CurrentUser() user: CurrentUserPayload,
    @Param('opportunityId', new ZodValidationPipe(opportunityDocumentIdSchema))
    opportunityId: string,
    @Param('fileId', new ParseUUIDPipe({ version: '4' })) fileId: string,
  ): Promise<DocumentUploadDto> {
    const upload = await this.getUpload
      .execute(
        {
          ownerId: user.sub,
          opportunityId: asOpportunityId(opportunityId),
        },
        fileId,
      )
      .catch(() => {
        throw new ServiceUnavailableException(
          'La consulta documental está temporalmente indisponible.',
        );
      });
    if (!upload)
      throw new NotFoundException('No se encontró la carga documental.');
    return response(upload);
  }
}
