import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { asOpportunityId } from '../../../shared/domain/typed-id';
import { DomainErrorException } from '../../../shared/infrastructure/http/global-exception.filter';
import { ErrorEnvelopeDto } from '../../../shared/infrastructure/http/response.dtos';
import { ZodValidationPipe } from '../../../shared/infrastructure/http/zod-validation.pipe';
import {
  ListOpportunityDocumentsUseCase,
  OpportunityDocumentsPage,
} from '../../application/use-cases/list-opportunity-documents.use-case';
import {
  DOCUMENT_PAGE_DEFAULT,
  DOCUMENT_PAGE_MAX,
  DOCUMENT_PAGE_SIZE_DEFAULT,
  DOCUMENT_PAGE_SIZE_MAX,
  OPPORTUNITY_DOCUMENT_ID_PATTERN,
  OpportunityDocumentsPageDto,
  OpportunityDocumentsQuery,
  opportunityDocumentIdSchema,
  opportunityDocumentsQuerySchema,
} from './dtos/opportunity-documents.dto';

const SOURCE_ERRORS = {
  unavailable: 'DocumentSourceUnavailable',
  invalid_response: 'DocumentSourceInvalidResponse',
  timeout: 'DocumentSourceTimeout',
  mixed_failures: 'DocumentSourcesFailed',
} as const;

@ApiTags('Opportunities')
@ApiBearerAuth()
@Controller('opportunities')
export class OpportunityDocumentsController {
  constructor(
    private readonly listDocuments: ListOpportunityDocumentsUseCase,
  ) {}

  @Get(':opportunityId/documents')
  @ApiOperation({
    summary: 'Consultar el índice documental oficial de una oportunidad',
    description:
      'Consulta por portafolio SECOP II. Puede incluir varias fases y contratos. Orden ascendente por ID documental como cadena. Las páginas son estables mientras no cambien los registros o la cobertura. Las lecturas de Socrata no comparten una instantánea. No descarga archivos.',
  })
  @ApiParam({
    name: 'opportunityId',
    schema: { type: 'string', pattern: OPPORTUNITY_DOCUMENT_ID_PATTERN.source },
    description: 'Identificador interno de la oportunidad en Pliegos.',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    schema: {
      type: 'integer',
      minimum: 1,
      maximum: DOCUMENT_PAGE_MAX,
      default: DOCUMENT_PAGE_DEFAULT,
    },
  })
  @ApiQuery({
    name: 'pageSize',
    required: false,
    schema: {
      type: 'integer',
      minimum: 1,
      maximum: DOCUMENT_PAGE_SIZE_MAX,
      default: DOCUMENT_PAGE_SIZE_DEFAULT,
    },
  })
  @ApiResponse({
    status: 200,
    type: OpportunityDocumentsPageDto,
    description:
      'Índice completo, parcial o portafolio sin resolver. Solo coverage.status=complete confirma cobertura de todos los conjuntos previstos.',
  })
  @ApiResponse({
    status: 400,
    type: ErrorEnvelopeDto,
    description: 'Identificador o paginación inválidos.',
  })
  @ApiResponse({
    status: 401,
    type: ErrorEnvelopeDto,
    description: 'JWT Bearer ausente, inválido o expirado.',
  })
  @ApiResponse({
    status: 404,
    type: ErrorEnvelopeDto,
    description: 'Oportunidad inexistente.',
  })
  @ApiResponse({
    status: 429,
    type: ErrorEnvelopeDto,
    description: 'Se alcanzó el límite de solicitudes de la API de Pliegos.',
  })
  @ApiResponse({
    status: 502,
    type: ErrorEnvelopeDto,
    description:
      'Socrata indisponible (DocumentSourceUnavailable), respuesta inválida (DocumentSourceInvalidResponse) o fallo total mixto (DocumentSourcesFailed). details contiene reason y sources.',
  })
  @ApiResponse({
    status: 504,
    type: ErrorEnvelopeDto,
    description:
      'DocumentSourceTimeout al resolver el portafolio o en todas las particiones. details contiene reason y sources.',
  })
  async getDocuments(
    @Param('opportunityId', new ZodValidationPipe(opportunityDocumentIdSchema))
    opportunityId: string,
    @Query(new ZodValidationPipe(opportunityDocumentsQuerySchema))
    query: OpportunityDocumentsQuery,
  ): Promise<OpportunityDocumentsPage> {
    const result = await this.listDocuments.execute({
      opportunityId: asOpportunityId(opportunityId),
      ...query,
    });
    if (result.ok) return result.value;
    if (result.error.type === 'OpportunityNotFoundError') {
      throw new DomainErrorException(result.error);
    }

    const { reason, sources } = result.error;
    throw new HttpException(
      {
        error: SOURCE_ERRORS[reason],
        message: 'No fue posible consultar el índice documental de SECOP II.',
        details: { reason, sources },
      },
      reason === 'timeout'
        ? HttpStatus.GATEWAY_TIMEOUT
        : HttpStatus.BAD_GATEWAY,
    );
  }
}
