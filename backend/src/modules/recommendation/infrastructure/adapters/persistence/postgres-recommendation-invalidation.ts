import { Pool } from 'pg';
import {
  asOpportunityId,
  asProfileId,
  OpportunityId,
  ProfileId,
} from '../../../../shared/domain/typed-id';

export interface PendingOpportunityIndex {
  readonly opportunityId: OpportunityId;
  readonly generation: string;
}

export interface RecommendationFanout {
  readonly generation: string;
  readonly snapshotGeneration: string;
  readonly cursor: string | null;
}

export class PostgresRecommendationInvalidation {
  constructor(private readonly pool: Pool) {}

  async hasPending(): Promise<boolean> {
    return (await this.getPendingGeneration()) !== undefined;
  }

  async getPendingGeneration(): Promise<string | undefined> {
    const {
      rows: [state],
    } = await this.pool.query<{ generation: string }>(
      `SELECT generation FROM recommendation_invalidation
       WHERE singleton AND (refresh_requested > refresh_completed OR
            EXISTS (SELECT 1 FROM recommendation_pending_index))`,
    );
    return state?.generation;
  }

  async getPendingIndexes(limit: number): Promise<PendingOpportunityIndex[]> {
    const { rows } = await this.pool.query<{
      opportunity_id: string;
      generation: string;
    }>(
      `SELECT opportunity_id, generation FROM recommendation_pending_index
       ORDER BY generation, opportunity_id LIMIT $1`,
      [limit],
    );
    return rows.map(({ opportunity_id, generation }) => ({
      opportunityId: asOpportunityId(opportunity_id),
      generation,
    }));
  }

  async completeIndex(work: PendingOpportunityIndex): Promise<void> {
    await this.pool.query(
      `DELETE FROM recommendation_pending_index
       WHERE opportunity_id = $1 AND generation = $2`,
      [work.opportunityId, work.generation],
    );
  }

  async getReadySnapshot(): Promise<string | undefined> {
    const {
      rows: [state],
    } = await this.pool.query<{ generation: string | null }>(
      `SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM recommendation_pending_index)
                   THEN generation END AS generation
       FROM recommendation_invalidation WHERE singleton`,
    );
    if (!state) throw new Error('Missing recommendation invalidation state');
    return state.generation ?? undefined;
  }

  async getFanout(): Promise<RecommendationFanout | undefined> {
    const {
      rows: [fanout],
    } = await this.pool.query<RecommendationFanout>(
      `SELECT COALESCE(fanout_generation, refresh_requested) AS generation,
              generation AS "snapshotGeneration",
              profile_cursor AS cursor
       FROM recommendation_invalidation
       WHERE singleton AND refresh_requested > refresh_completed
         AND NOT EXISTS (SELECT 1 FROM recommendation_pending_index)`,
    );
    return fanout;
  }

  async getProfileBatch(
    cursor: string | null,
    limit: number,
  ): Promise<ProfileId[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM profiles
       WHERE ($1::text IS NULL OR id > $1)
       ORDER BY id LIMIT $2`,
      [cursor, limit],
    );
    return rows.map(({ id }) => asProfileId(id));
  }

  async saveFanoutCursor(
    generation: string,
    profileId: ProfileId,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE recommendation_invalidation
       SET fanout_generation = $1, profile_cursor = $2
       WHERE singleton AND refresh_completed < $1
         AND (fanout_generation IS NULL OR fanout_generation = $1)`,
      [generation, profileId],
    );
  }

  async completeFanout(generation: string): Promise<void> {
    await this.pool.query(
      `UPDATE recommendation_invalidation
       SET refresh_completed = $1, fanout_generation = NULL, profile_cursor = NULL
       WHERE singleton AND refresh_completed < $1
         AND (fanout_generation IS NULL OR fanout_generation = $1)`,
      [generation],
    );
  }

  async withProfileLock<T>(
    profileId: ProfileId,
    work: () => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let locked = false;
    try {
      await client.query('SELECT pg_advisory_lock(hashtext($1))', [
        `recommendation-profile:${profileId}`,
      ]);
      locked = true;
      return await work();
    } finally {
      try {
        if (locked) {
          await client.query('SELECT pg_advisory_unlock(hashtext($1))', [
            `recommendation-profile:${profileId}`,
          ]);
        }
        client.release();
      } catch (error) {
        client.release(true);
        throw error;
      }
    }
  }
}
