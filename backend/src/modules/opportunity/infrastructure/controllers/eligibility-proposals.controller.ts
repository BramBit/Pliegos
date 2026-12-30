import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpException,
  Param,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiProperty,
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
import {
  ProposeEligibilityRequirements,
  ProposalError,
} from '../../application/use-cases/propose-eligibility-requirements.use-case';
import { opportunityDocumentIdSchema } from './dtos/opportunity-documents.dto';

const scopeSchema = z.strictObject({
  profileId: z.uuid().transform(asProfileId),
  opportunityId: opportunityDocumentIdSchema.transform(asOpportunityId),
});
const bodySchema = z.strictObject({
  fileId: z.uuid().transform((id) => id.toLowerCase()),
});
const ERRORS: Record<ProposalError, number> = {
  not_found: 404,
  document_changed: 409,
  document_incomplete: 422,
  ambiguous_ocr: 422,
  invalid_citation: 422,
  invalid_provider_response: 502,
  provider_unavailable: 503,
  provider_timeout: 504,
};
class ProposalSummaryDto {
  @ApiProperty({ format: 'uuid' }) proposalId!: string;
  @ApiProperty({ enum: ['pending', 'approved', 'rejected'] }) status!: string;
  @ApiProperty() indicator!: string;
  @ApiProperty({
    description:
      'Tiene una regla estructurada dentro del alcance actual. Requiere revisión.',
  })
  supported!: boolean;
}

@ApiTags('Opportunities')
@ApiBearerAuth()
@ApiParam({ name: 'profileId', schema: { type: 'string', format: 'uuid' } })
@ApiParam({ name: 'opportunityId', schema: { type: 'string' } })
@ApiResponse({ status: 200, type: [ProposalSummaryDto] })
@ApiResponse({ status: 400, type: ErrorEnvelopeDto })
@ApiResponse({ status: 401, type: ErrorEnvelopeDto })
@ApiResponse({ status: 404, type: ErrorEnvelopeDto })
@ApiResponse({ status: 409, type: ErrorEnvelopeDto })
@ApiResponse({ status: 422, type: ErrorEnvelopeDto })
@ApiResponse({ status: 429, type: ErrorEnvelopeDto })
@ApiResponse({ status: 502, type: ErrorEnvelopeDto })
@ApiResponse({ status: 503, type: ErrorEnvelopeDto })
@ApiResponse({ status: 504, type: ErrorEnvelopeDto })
@Controller(
  'profiles/:profileId/opportunities/:opportunityId/eligibility-proposals',
)
export class EligibilityProposalsController {
  constructor(private readonly propose: ProposeEligibilityRequirements) {}

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Identificar cláusulas y presentar propuestas pendientes de revisión.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['fileId'],
      properties: { fileId: { type: 'string', format: 'uuid' } },
    },
  })
  async create(
    @CurrentUser() actor: CurrentUserPayload,
    @Param(new ZodValidationPipe(scopeSchema)) scope: z.output<
      typeof scopeSchema
    >,
    @Body(new ZodValidationPipe(bodySchema)) body: z.output<typeof bodySchema>,
  ): Promise<readonly ProposalSummaryDto[]> {
    const result = await this.propose
      .execute({ ...scope, ownerId: actor.sub }, body.fileId)
      .catch(() => {
        throw new ServiceUnavailableException(
          'La identificación no está disponible temporalmente.',
        );
      });
    if (!result.ok)
      throw new HttpException(
        { error: result.error, message: result.error },
        ERRORS[result.error],
      );
    return result.value;
  }
}
