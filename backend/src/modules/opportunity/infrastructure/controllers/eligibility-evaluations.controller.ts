import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  CurrentUser,
  CurrentUserPayload,
} from '../../../auth/infrastructure/security/current-user.decorator';
import { asOpportunityId, asProfileId } from '../../../shared/domain/typed-id';
import { ErrorEnvelopeDto } from '../../../shared/infrastructure/http/response.dtos';
import { ZodValidationPipe } from '../../../shared/infrastructure/http/zod-validation.pipe';
import { EvaluateParticipationRequirement } from '../../application/use-cases/evaluate-participation-requirement.use-case';
import {
  EligibilityEvaluationDto,
  EligibilityRequirementSummaryDto,
  PreliminaryLiquidityDto,
} from './dtos/eligibility-evaluation.dto';
import {
  opportunityDocumentIdSchema,
  OPPORTUNITY_DOCUMENT_ID_PATTERN,
} from './dtos/opportunity-documents.dto';
import {
  eligibilityRequestSchema,
  liquidityDeclarationSchema,
} from '../eligibility.schemas';

const scopeSchema = z.object({
  profileId: z.uuid().transform(asProfileId),
  opportunityId: opportunityDocumentIdSchema.transform(asOpportunityId),
});
const uuid = new ZodValidationPipe(z.uuid());
const decimalSchema = {
  type: 'string' as const,
  nullable: true,
  maxLength: 60,
};

@ApiTags('Opportunities')
@ApiBearerAuth()
@ApiParam({ name: 'profileId', schema: { type: 'string', format: 'uuid' } })
@ApiParam({
  name: 'opportunityId',
  schema: { type: 'string', pattern: OPPORTUNITY_DOCUMENT_ID_PATTERN.source },
})
@ApiResponse({ status: 400, type: ErrorEnvelopeDto })
@ApiResponse({ status: 401, type: ErrorEnvelopeDto })
@ApiResponse({
  status: 404,
  type: ErrorEnvelopeDto,
  description: 'Recurso inexistente o fuera del ámbito del propietario.',
})
@ApiResponse({ status: 429, type: ErrorEnvelopeDto })
@ApiResponse({ status: 503, type: ErrorEnvelopeDto })
@Controller('profiles/:profileId/opportunities/:opportunityId')
export class EligibilityEvaluationsController {
  constructor(private readonly evaluate: EvaluateParticipationRequirement) {}

  @Get('eligibility-requirements')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Listar identificadores de requisitos revisados en el ámbito del propietario.',
  })
  @ApiResponse({ status: 200, type: [EligibilityRequirementSummaryDto] })
  async list(
    @CurrentUser() user: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
  ): Promise<readonly EligibilityRequirementSummaryDto[]> {
    const ids = await this.response(
      this.evaluate.listRequirements({ ...scope, ownerId: user.sub }),
    );
    return ids.map((requirementId) => ({
      requirementId,
      indicator: 'liquidity',
    }));
  }

  @Post('eligibility-proposals/:proposalId/preliminary-comparison')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary: 'Comparar una propuesta de liquidez con valores declarados.',
  })
  @ApiResponse({ status: 200, type: PreliminaryLiquidityDto })
  @ApiParam({ name: 'proposalId', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['periodEnd', 'reportedRatio', 'currentLiabilitiesCop'],
      properties: {
        periodEnd: { type: 'string', format: 'date' },
        reportedRatio: decimalSchema,
        currentLiabilitiesCop: decimalSchema,
      },
    },
  })
  compare(
    @CurrentUser() user: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
    @Param('proposalId', uuid) proposalId: string,
    @Body(new ZodValidationPipe(liquidityDeclarationSchema))
    declaration: z.output<typeof liquidityDeclarationSchema>,
  ): Promise<PreliminaryLiquidityDto> {
    return this.response(
      this.evaluate.comparePreliminary(
        { ...scope, ownerId: user.sub },
        proposalId,
        declaration,
      ),
    );
  }

  @Post('eligibility-evaluations')
  @ApiResponse({ status: 200, type: EligibilityEvaluationDto })
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Evaluar o reutilizar un resultado privado de liquidez sobre un requisito revisado.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['requirementId', 'referenceDate', 'applicantKind'],
      properties: {
        requirementId: { type: 'string', format: 'uuid' },
        referenceDate: { type: 'string', format: 'date' },
        applicantKind: {
          type: 'string',
          enum: ['individual_colombian_company'],
        },
        declaration: {
          type: 'object',
          additionalProperties: false,
          required: ['periodEnd', 'reportedRatio', 'currentLiabilitiesCop'],
          description: 'Opcional. Se conserva como declaración sin acreditar.',
          properties: {
            periodEnd: { type: 'string', format: 'date' },
            reportedRatio: decimalSchema,
            currentLiabilitiesCop: decimalSchema,
          },
        },
      },
    },
  })
  create(
    @CurrentUser() user: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
    @Body(new ZodValidationPipe(eligibilityRequestSchema)) input: z.output<
      typeof eligibilityRequestSchema
    >,
  ): Promise<EligibilityEvaluationDto> {
    return this.response(
      this.evaluate.execute({ ...scope, ownerId: user.sub }, input),
    );
  }

  @Get('eligibility-evaluations/:evaluationId')
  @ApiResponse({ status: 200, type: EligibilityEvaluationDto })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Consultar una evaluación privada y detectar cambios en sus evidencias.',
  })
  @ApiParam({
    name: 'evaluationId',
    schema: { type: 'string', format: 'uuid' },
  })
  get(
    @CurrentUser() user: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
    @Param('evaluationId', uuid) id: string,
  ): Promise<EligibilityEvaluationDto> {
    return this.response(
      this.evaluate.get({ ...scope, ownerId: user.sub }, id),
    );
  }

  private async response<T>(result: Promise<T | null>): Promise<T> {
    const evaluation = await result.catch(() => {
      throw new ServiceUnavailableException(
        'La evaluación está temporalmente indisponible.',
      );
    });
    if (!evaluation)
      throw new NotFoundException('No se encontró el recurso de evaluación.');
    return evaluation;
  }
}
