import { Injectable } from '@nestjs/common';
import { Pool, QueryResult } from 'pg';
import { ProfileRepositoryPort } from '../../../domain/ports/profile.repository.port';
import { Profile } from '../../../domain/entities/profile.entity';
import {
  ProfileId,
  UserId,
  asProfileId,
  asUserId,
} from '../../../../shared/domain/typed-id';

interface ProfileRow {
  id: string;
  owner_id: string;
  name?: string | null;
  contact_email?: string | null;
  alerts_enabled?: boolean;
  deadline_alert_days?: number;
  sector: string;
  capabilities: Profile['capabilities'] | string | null;
  preferences: Partial<Profile['preferences']> | string | null;
}

@Injectable()
export class PostgresProfileRepository implements ProfileRepositoryPort {
  constructor(private readonly pool: Pool) {}

  async create(profile: Profile): Promise<void> {
    const query = `
      INSERT INTO profiles (
        id,
        owner_id,
        name,
        contact_email,
        alerts_enabled,
        deadline_alert_days,
        sector,
        capabilities,
        preferences,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
    `;
    await this.pool.query(query, this.writeValues(profile));
  }

  async updateOwned(profile: Profile): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE profiles SET
         name = $3, contact_email = $4, alerts_enabled = $5, deadline_alert_days = $6,
         sector = $7, capabilities = $8, preferences = $9, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND owner_id = $2`,
      this.writeValues(profile),
    );
    return result.rowCount === 1;
  }

  private writeValues(profile: Profile) {
    return [
      profile.id,
      profile.ownerId,
      profile.name ?? null,
      profile.contactEmail ?? null,
      profile.alertsEnabled ?? true,
      profile.deadlineAlertDays ?? 3,
      profile.sector,
      JSON.stringify(profile.capabilities ?? []),
      JSON.stringify(profile.preferences ?? {}),
    ];
  }

  async findById(id: ProfileId): Promise<Profile | null> {
    const res: QueryResult<ProfileRow> = await this.pool.query(
      'SELECT * FROM profiles WHERE id = $1',
      [id],
    );

    if (res.rows.length === 0) return null;
    return this.mapRowToEntity(res.rows[0]);
  }

  async findByOwner(ownerId: UserId): Promise<Profile[]> {
    const res: QueryResult<ProfileRow> = await this.pool.query(
      'SELECT * FROM profiles WHERE owner_id = $1 ORDER BY created_at DESC',
      [ownerId],
    );

    return res.rows.map((row) => this.mapRowToEntity(row));
  }

  async deleteOwned(id: ProfileId, ownerId: UserId): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM profiles WHERE id = $1 AND owner_id = $2',
      [id, ownerId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  private mapRowToEntity(row: ProfileRow): Profile {
    const capabilities: Profile['capabilities'] | null =
      typeof row.capabilities === 'string'
        ? JSON.parse(row.capabilities)
        : row.capabilities;
    const preferences: Partial<Profile['preferences']> | null =
      typeof row.preferences === 'string'
        ? JSON.parse(row.preferences)
        : row.preferences;

    return {
      id: asProfileId(row.id),
      ownerId: asUserId(row.owner_id),
      name: row.name ?? null,
      contactEmail: row.contact_email ?? null,
      alertsEnabled: row.alerts_enabled ?? true,
      deadlineAlertDays: row.deadline_alert_days ?? 3,
      sector: row.sector,
      capabilities: Array.isArray(capabilities) ? capabilities : [],
      preferences: {
        categoryCodes: preferences?.categoryCodes ?? [],
        keywords: preferences?.keywords ?? [],
        amountRange: preferences?.amountRange ?? null,
        departments: preferences?.departments ?? [],
      },
    };
  }
}
