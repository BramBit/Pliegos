import { z } from 'zod';
import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiBody,
  ApiExtraModels,
  getSchemaPath,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { ConfigureProfileUseCase } from '../../application/use-cases/configure-profile.use-case';
import { GetProfilesByOwnerUseCase } from '../../application/use-cases/get-profiles-by-owner.use-case';
import { DeleteProfileUseCase } from '../../application/use-cases/delete-profile.use-case';
import { asProfileId, asUserId } from '../../../shared/domain/typed-id';
import {
  ZodValidationPipe,
  uuidParamSchema,
} from '../../../shared/infrastructure/http/zod-validation.pipe';
import { DomainErrorException } from '../../../shared/infrastructure/http/global-exception.filter';
import {
  ErrorEnvelopeDto,
  ProfileDto,
  ProfilePageDto,
  toProfileDto,
} from '../../../shared/infrastructure/http/response.dtos';
import {
  ConfigureProfileDto,
  configureProfileSchema,
} from './dtos/configure-profile.dto';
import {
  CurrentUser,
  CurrentUserPayload,
} from '../../../auth/infrastructure/security/current-user.decorator';

import { ProfileAccessService } from '../../application/services/profile-access.service';

export const listProfilesQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
});

export type ListProfilesQuery = z.infer<typeof listProfilesQuerySchema>;

const profileRequest = {
  schema: {
    allOf: [{ $ref: getSchemaPath(ConfigureProfileDto) }],
    not: { anyOf: [{ required: ['profileId'] }, { required: ['ownerId'] }] },
  },
};

function authenticatedOwner(user: CurrentUserPayload) {
  const subject = uuidParamSchema.safeParse(user?.sub);
  if (!subject.success) {
    throw new UnauthorizedException('Invalid or expired token');
  }
  return asUserId(subject.data);
}

@ApiBearerAuth()
@ApiResponse({
  status: HttpStatus.UNAUTHORIZED,
  description: 'Se requiere autenticación',
  type: ErrorEnvelopeDto,
})
@ApiTags('Profiles')
@Controller('profiles')
export class ProfileController {
  constructor(
    private readonly configureProfileUseCase: ConfigureProfileUseCase,
    private readonly getProfilesByOwnerUseCase: GetProfilesByOwnerUseCase,
    private readonly deleteProfileUseCase: DeleteProfileUseCase,
    private readonly profileAccessService: ProfileAccessService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Listar perfiles del contratista autenticado',
    description:
      'Retorna todos los perfiles pertenecientes al usuario autenticado de forma paginada.',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, example: 20 })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Página de perfiles asociados al usuario autenticado',
    type: ProfilePageDto,
  })
  async list(
    @CurrentUser() user: CurrentUserPayload,
    @Query(new ZodValidationPipe(listProfilesQuerySchema))
    query?: ListProfilesQuery,
  ): Promise<ProfilePageDto> {
    const page = query?.page ?? 1;
    const pageSize = query?.pageSize ?? 20;

    const result = await this.getProfilesByOwnerUseCase.execute({
      ownerId: authenticatedOwner(user),
    });
    if (!result.ok) {
      return { items: [], total: 0, page, pageSize };
    }
    const total = result.value.length;
    const startIndex = (page - 1) * pageSize;
    const slice = result.value.slice(startIndex, startIndex + pageSize);
    return {
      items: slice.map((p) => toProfileDto(p)),
      total,
      page,
      pageSize,
    };
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Obtener un perfil por ID',
    description:
      'Retorna el perfil completo de un contratista perteneciente al usuario autenticado.',
  })
  @ApiParam({
    name: 'id',
    description: 'Identificador único del perfil',
    example: 'd9b2d63d-a232-4d2c-8cb4-e5e6b72a44f1',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Perfil de contratista encontrado',
    type: ProfileDto,
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'El perfil solicitado no existe',
    type: ErrorEnvelopeDto,
  })
  async getById(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<ProfileDto> {
    const profile = await this.profileAccessService.assertOwner(
      asProfileId(id),
      { sub: authenticatedOwner(user) },
    );
    return toProfileDto(profile);
  }

  @Post()
  @ApiExtraModels(ConfigureProfileDto)
  @ApiBody(profileRequest)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Crear perfil de contratista',
    description:
      'Crea un nuevo perfil con capacidades técnicas, preferencias territoriales canónicas de Colombia, rango de cuantía y preferencias de notificación. Encola automáticamente el job de cálculo de recomendaciones.',
  })
  @ApiResponse({
    status: HttpStatus.CREATED,
    description:
      'Perfil guardado exitosamente y trabajo de recomendación encolado',
    type: ProfileDto,
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Datos de perfil inválidos o departamento no reconocido',
    type: ErrorEnvelopeDto,
  })
  async create(
    @CurrentUser() user: CurrentUserPayload,
    @Body(new ZodValidationPipe(configureProfileSchema))
    body: ConfigureProfileDto,
  ): Promise<ProfileDto> {
    const result = await this.configureProfileUseCase.create(
      this.profileData(user, body),
    );
    if (!result.ok) {
      throw new DomainErrorException(result.error);
    }

    return toProfileDto(result.value);
  }

  @Put(':id')
  @ApiBody(profileRequest)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reemplazar perfil de contratista',
    description:
      'Reemplaza íntegramente los datos de un perfil existente identificado por ID y refresca sus recomendaciones.',
  })
  @ApiParam({
    name: 'id',
    description: 'Identificador único del perfil a reemplazar',
    example: 'd9b2d63d-a232-4d2c-8cb4-e5e6b72a44f1',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Perfil reemplazado exitosamente',
    type: ProfileDto,
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'El perfil a actualizar no existe',
    type: ErrorEnvelopeDto,
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Datos de perfil inválidos',
    type: ErrorEnvelopeDto,
  })
  async replace(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @CurrentUser() user: CurrentUserPayload,
    @Body(new ZodValidationPipe(configureProfileSchema))
    body: ConfigureProfileDto,
  ): Promise<ProfileDto> {
    const result = await this.configureProfileUseCase.update(
      asProfileId(id),
      this.profileData(user, body),
    );
    if (!result.ok) {
      throw new DomainErrorException(result.error);
    }

    return toProfileDto(result.value);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Eliminar un perfil de contratista',
    description:
      'Elimina el perfil especificado por ID. La eliminación se propaga en cascada a recomendaciones y alertas.',
  })
  @ApiParam({
    name: 'id',
    description: 'Identificador único del perfil a eliminar',
    example: 'd9b2d63d-a232-4d2c-8cb4-e5e6b72a44f1',
  })
  @ApiResponse({
    status: HttpStatus.NO_CONTENT,
    description: 'Perfil eliminado exitosamente',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'El perfil no existe',
    type: ErrorEnvelopeDto,
  })
  async delete(
    @Param('id', new ZodValidationPipe(uuidParamSchema)) id: string,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<void> {
    const result = await this.deleteProfileUseCase.execute({
      profileId: asProfileId(id),
      ownerId: authenticatedOwner(user),
    });

    if (!result.ok) {
      throw new DomainErrorException(result.error);
    }
  }
  private profileData(user: CurrentUserPayload, body: ConfigureProfileDto) {
    return {
      ownerId: authenticatedOwner(user),
      name: body.name,
      contactEmail: body.contactEmail,
      alertsEnabled: body.alertsEnabled,
      deadlineAlertDays: body.deadlineAlertDays,
      sector: body.sector,
      capabilities: body.capabilities,
      preferences: {
        ...body.preferences,
        amountRange: body.preferences.amountRange ?? null,
      },
    };
  }
}
