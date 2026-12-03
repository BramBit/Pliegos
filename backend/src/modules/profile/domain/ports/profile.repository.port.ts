import { Profile } from '../entities/profile.entity';
import { ProfileId, UserId } from '../../../shared/domain/typed-id';

export interface ProfileRepositoryPort {
  create(profile: Profile): Promise<void>;
  updateOwned(profile: Profile): Promise<boolean>;
  findById(id: ProfileId): Promise<Profile | null>;
  findByOwner(ownerId: UserId): Promise<Profile[]>;
  deleteOwned(id: ProfileId, ownerId: UserId): Promise<boolean>;
}

export const PROFILE_REPOSITORY_PORT = Symbol('PROFILE_REPOSITORY_PORT');
