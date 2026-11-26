import { Profile } from '../domain/entities/profile.entity';
import { ProfileRepositoryPort } from '../domain/ports/profile.repository.port';
import { ProfileId, UserId } from '../../shared/domain/typed-id';

export class InMemoryProfileRepository implements ProfileRepositoryPort {
  readonly profiles = new Map<ProfileId, Profile>();

  async create(profile: Profile): Promise<void> {
    if (this.profiles.has(profile.id)) throw new Error('Duplicate profile ID');
    this.profiles.set(profile.id, profile);
  }

  async updateOwned(profile: Profile): Promise<boolean> {
    if (this.profiles.get(profile.id)?.ownerId !== profile.ownerId)
      return false;
    this.profiles.set(profile.id, profile);
    return true;
  }

  async findById(id: ProfileId): Promise<Profile | null> {
    return this.profiles.get(id) ?? null;
  }

  async findByOwner(ownerId: UserId): Promise<Profile[]> {
    return Array.from(this.profiles.values()).filter(
      (p) => p.ownerId === ownerId,
    );
  }

  async deleteOwned(id: ProfileId, ownerId: UserId): Promise<boolean> {
    if (this.profiles.get(id)?.ownerId !== ownerId) return false;
    return this.profiles.delete(id);
  }
}
