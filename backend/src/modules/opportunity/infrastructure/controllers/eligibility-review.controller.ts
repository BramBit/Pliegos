import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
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
import type {
  ReviewError,
  ReviewResult,
} from '../../application/ports/eligibility-review.port';
import { ReviewEligibilityEvidence } from '../../application/use-cases/review-eligibility-evidence.use-case';
import {
  accreditationReviewDecisionSchema,
  proposalIdSchema,
  ruleReviewDecisionSchema,
  submitAccreditationSchema,
} from '../eligibility-review.schemas';
import {
  AccreditationReviewDecisionDto,
  AccreditationSubmissionDto,
  EligibilityReviewQueueDto,
  RuleReviewDecisionDto,
} from './dtos/eligibility-review.dto';
import {
  opportunityDocumentIdSchema,
  OPPORTUNITY_DOCUMENT_ID_PATTERN,
} from './dtos/opportunity-documents.dto';

const scopeSchema = z.object({
  profileId: z.uuid().transform(asProfileId),
  opportunityId: opportunityDocumentIdSchema.transform(asOpportunityId),
});
const uuid = new ZodValidationPipe(proposalIdSchema);
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100).default(1),
});
const date = { type: 'string', format: 'date' } as const;
const reason = { type: 'string', minLength: 1, maxLength: 500 } as const;
const uuidProperty = { type: 'string', format: 'uuid' } as const;

const errors: Record<ReviewError, { status: number; message: string }> = {
  not_found: { status: 404, message: 'No se encontró el recurso de revisión.' },
  forbidden: {
    status: 403,
    message: 'La operación requiere un permiso explícito de revisión.',
  },
  conflict: {
    status: 409,
    message: 'El estado o la versión impide registrar esta decisión.',
  },
  invalid_evidence: {
    status: 422,
    message: 'La evidencia disponible requiere verificación adicional.',
  },
  unsupported_rule: {
    status: 422,
    message: 'La propuesta requiere estructuración o un evaluador compatible.',
  },
};

@ApiTags('Opportunities')
@ApiBearerAuth()
@ApiParam({ name: 'profileId', schema: uuidProperty })
@ApiParam({
  name: 'opportunityId',
  schema: { type: 'string', pattern: OPPORTUNITY_DOCUMENT_ID_PATTERN.source },
})
@ApiResponse({ status: 400, type: ErrorEnvelopeDto })
@ApiResponse({ status: 401, type: ErrorEnvelopeDto })
@ApiResponse({ status: 403, type: ErrorEnvelopeDto })
@ApiResponse({ status: 404, type: ErrorEnvelopeDto })
@ApiResponse({ status: 429, type: ErrorEnvelopeDto })
@ApiResponse({ status: 503, type: ErrorEnvelopeDto })
@Controller('profiles/:profileId/opportunities/:opportunityId')
export class EligibilityReviewController {
  constructor(private readonly review: ReviewEligibilityEvidence) {}

  @Get('eligibility-review')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Consultar propuestas, acreditaciones y decisiones visibles en el ámbito.',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 1 },
  })
  @ApiResponse({ status: 200, type: EligibilityReviewQueueDto })
  list(
    @CurrentUser() user: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
    @Query(new ZodValidationPipe(pageQuery)) query: z.output<typeof pageQuery>,
  ): Promise<EligibilityReviewQueueDto> {
    return this.respond(
      this.review.read({ ...scope, actorId: user.sub }, query.page),
    );
  }

  @Post('eligibility-proposals/:proposalId/review')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Aprobar o rechazar una propuesta con permiso de revisión del requisito.',
  })
  @ApiParam({ name: 'proposalId', schema: uuidProperty })
  @ApiResponse({ status: 200, type: RuleReviewDecisionDto })
  @ApiResponse({ status: 409, type: ErrorEnvelopeDto })
  @ApiResponse({ status: 422, type: ErrorEnvelopeDto })
  @ApiBody({
    schema: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['decision', 'reason'],
          properties: {
            decision: { type: 'string', enum: ['reject'] },
            reason,
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: [
            'decision',
            'reason',
            'applicantKind',
            'documentIdentityConfirmed',
            'coverageConfirmed',
          ],
          properties: {
            decision: { type: 'string', enum: ['approve'] },
            reason,
            applicantKind: {
              type: 'string',
              enum: ['individual_colombian_company'],
            },
            documentIdentityConfirmed: { type: 'boolean', enum: [true] },
            coverageConfirmed: { type: 'boolean', enum: [true] },
            ocrConfirmed: { type: 'boolean' },
            replacesProposalId: uuidProperty,
          },
        },
      ],
    },
  })
  ruleDecision(
    @CurrentUser() user: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
    @Param('proposalId', uuid) id: string,
    @Body(new ZodValidationPipe(ruleReviewDecisionSchema)) input: z.output<
      typeof ruleReviewDecisionSchema
    >,
  ): Promise<RuleReviewDecisionDto> {
    return this.respond(
      this.review.reviewProposal({ ...scope, actorId: user.sub }, id, input),
    );
  }

  @Post('eligibility-accreditations')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Presentar una declaración de liquidez y su evidencia documental propia.',
  })
  @ApiResponse({ status: 200, type: AccreditationSubmissionDto })
  @ApiResponse({ status: 422, type: ErrorEnvelopeDto })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['declaration', 'evidence'],
      properties: {
        declaration: {
          type: 'object',
          additionalProperties: false,
          required: ['periodEnd', 'reportedRatio', 'currentLiabilitiesCop'],
          properties: {
            periodEnd: date,
            reportedRatio: { type: 'string', nullable: true, maxLength: 60 },
            currentLiabilitiesCop: {
              type: 'string',
              nullable: true,
              maxLength: 60,
            },
          },
        },
        evidence: {
          type: 'object',
          additionalProperties: false,
          required: ['fileId', 'page', 'start', 'end'],
          properties: {
            fileId: uuidProperty,
            page: { type: 'integer', minimum: 1, maximum: 500 },
            start: {
              type: 'integer',
              minimum: 0,
              maximum: 1_048_576,
              description: 'Offset UTF-16 inclusivo.',
            },
            end: {
              type: 'integer',
              minimum: 1,
              maximum: 1_048_576,
              description: 'Offset UTF-16 exclusivo.',
            },
          },
        },
      },
    },
  })
  submit(
    @CurrentUser() user: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
    @Body(new ZodValidationPipe(submitAccreditationSchema)) input: z.output<
      typeof submitAccreditationSchema
    >,
  ): Promise<AccreditationSubmissionDto> {
    return this.respond(
      this.review.submitAccreditation(
        { ...scope, actorId: user.sub },
        input.declaration,
        input.evidence,
      ),
    );
  }

  @Post('eligibility-accreditations/:submissionId/review')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Registrar revisión documental manual de Pliegos, rechazo o revocación de la acreditación.',
  })
  @ApiParam({ name: 'submissionId', schema: uuidProperty })
  @ApiResponse({ status: 200, type: AccreditationReviewDecisionDto })
  @ApiResponse({ status: 409, type: ErrorEnvelopeDto })
  @ApiResponse({ status: 422, type: ErrorEnvelopeDto })
  @ApiBody({
    schema: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['decision', 'reason'],
          properties: {
            decision: { type: 'string', enum: ['reject', 'revoke'] },
            reason,
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: [
            'decision',
            'reason',
            'validOn',
            'validThrough',
            'rupFinal',
            'latestFiscalPeriodInRup',
          ],
          properties: {
            decision: { type: 'string', enum: ['approve'] },
            reason,
            validOn: date,
            validThrough: { ...date, nullable: true },
            rupFinal: { type: 'boolean', enum: [true] },
            latestFiscalPeriodInRup: { type: 'boolean' },
          },
        },
      ],
    },
  })
  accreditationDecision(
    @CurrentUser() user: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
    @Param('submissionId', uuid) id: string,
    @Body(new ZodValidationPipe(accreditationReviewDecisionSchema))
    input: z.output<typeof accreditationReviewDecisionSchema>,
  ): Promise<AccreditationReviewDecisionDto> {
    return this.respond(
      this.review.reviewAccreditation(
        { ...scope, actorId: user.sub },
        id,
        input,
      ),
    );
  }

  private async respond<T>(result: Promise<ReviewResult<T>>): Promise<T> {
    const resolved = await result.catch(() => {
      throw new ServiceUnavailableException(
        'La revisión está temporalmente indisponible.',
      );
    });
    if (!resolved.ok) {
      const { status, message } = errors[resolved.error];
      throw new HttpException({ error: resolved.error, message }, status);
    }
    return resolved.value;
  }
}
