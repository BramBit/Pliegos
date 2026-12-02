import { randomUUID } from 'node:crypto';
import { Result, err } from '../../../shared/domain/result';
import {
  ProfileNotFoundError,
  createProfileNotFoundError,
  ValidationError,
  createValidationError,
} from '../../../shared/domain/errors';
import { ProfileId, asProfileId } from '../../../shared/domain/typed-id';
import { ProfileRepositoryPort } from '../../domain/ports/profile.repository.port';
import { Profile, createProfile } from '../../domain/entities/profile.entity';
import { createProfilePreferences } from '../../domain/value-objects/profile.value-objects';
import { RecommendationRefreshQueuePort } from '../../../recommendation/domain/ports/recommendation-refresh-queue.port';

type ProfileData = Omit<Profile, 'id'>;

export class ConfigureProfileUseCase {
  constructor(
    private readonly profileRepository: ProfileRepositoryPort,
    private readonly refreshQueue?: RecommendationRefreshQueuePort,
    private readonly maxProfilesPerUser: number = 5,
  ) {}

  async create(data: ProfileData): Promise<Result<Profile, ValidationError>> {
    const currentProfiles = await this.profileRepository.findByOwner(
      data.ownerId,
    );
    if (currentProfiles.length >= this.maxProfilesPerUser) {
      return err(
        createValidationError(
          ['profiles'],
          `Maximum profiles limit reached (${this.maxProfilesPerUser})`,
        ),
      );
    }

    const profile = this.buildProfile(asProfileId(randomUUID()), data);
    if (!profile.ok) return profile;

    await this.profileRepository.create(profile.value);
    await this.refreshQueue?.enqueueRefresh(profile.value.id);
    return profile;
  }

  async update(
    id: ProfileId,
    data: ProfileData,
  ): Promise<Result<Profile, ValidationError | ProfileNotFoundError>> {
    const profile = this.buildProfile(id, data);
    if (!profile.ok) {
      const existing = await this.profileRepository.findById(id);
      if (!existing || existing.ownerId !== data.ownerId) {
        return err(createProfileNotFoundError(id));
      }
      return profile;
    }

    if (!(await this.profileRepository.updateOwned(profile.value))) {
      return err(createProfileNotFoundError(id));
    }
    await this.refreshQueue?.enqueueRefresh(id);
    return profile;
  }

  private buildProfile(
    id: ProfileId,
    data: ProfileData,
  ): Result<Profile, ValidationError> {
    const prefResult = createProfilePreferences({
      categoryCodes: data.preferences?.categoryCodes,
      keywords: data.preferences?.keywords,
      amountRange: data.preferences?.amountRange,
      departments: data.preferences?.departments,
    });

    if (!prefResult.ok) {
      return prefResult;
    }

    return createProfile({ ...data, id, preferences: prefResult.value });
  }
}
