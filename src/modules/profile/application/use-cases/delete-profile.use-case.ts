import { Result, ok, err } from '../../../shared/domain/result';
import {
  ProfileNotFoundError,
  createProfileNotFoundError,
} from '../../../shared/domain/errors';
import { ProfileId, UserId } from '../../../shared/domain/typed-id';
import { ProfileRepositoryPort } from '../../domain/ports/profile.repository.port';

export class DeleteProfileUseCase {
  constructor(private readonly repository: ProfileRepositoryPort) {}

  async execute(input: {
    profileId: ProfileId;
    ownerId: UserId;
  }): Promise<Result<void, ProfileNotFoundError>> {
    const deleted = await this.repository.deleteOwned(
      input.profileId,
      input.ownerId,
    );
    if (!deleted) {
      return err(createProfileNotFoundError(input.profileId));
    }
    return ok(undefined);
  }
}
