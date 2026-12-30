import type { Pool } from 'pg';
import {
  asOpportunityId,
  asProfileId,
} from '../../../../shared/domain/typed-id';
import { PgAdvisoryLock } from '../../../../shared/infrastructure/persistence/pg-advisory-lock';
import type {
  DeadlineCandidate,
  DeadlineCandidates,
} from '../../../application/ports/deadline-candidates.port';

interface DeadlineRow {
  profile_id: string;
  opportunity_id: string;
  closing_date: Date | string;
}

export class PostgresDeadlineCandidates implements DeadlineCandidates {
  constructor(private readonly pool: Pool) {}

  withCandidates<T>(
    now: Date,
    recommendDeadlineAlerts: boolean,
    process: (candidates: readonly DeadlineCandidate[]) => Promise<T>,
  ) {
    return PgAdvisoryLock.withLock(
      this.pool,
      'scan-deadlines',
      async (client) => {
        // 1. Watched opportunities closing between now and now + profile.deadline_alert_days
        const watchedQuery = `
        SELECT
          w.profile_id,
          w.opportunity_id,
          o.closing_date
        FROM watches w
        JOIN profiles p ON p.id = w.profile_id
        JOIN opportunities o ON o.id = w.opportunity_id
        WHERE p.alerts_enabled = true
          AND o.closing_date IS NOT NULL
          AND o.closing_date >= $1
          AND (o.closing_date AT TIME ZONE 'UTC')::date <= (($1 AT TIME ZONE 'UTC')::date + COALESCE(p.deadline_alert_days, 3))
          AND NOT EXISTS (
            SELECT 1 FROM alerts a
            WHERE a.profile_id = w.profile_id
              AND a.opportunity_id = w.opportunity_id
              AND a.trigger = 'DeadlineApproaching'
              AND a.change_key = 'deadline:' || to_char(o.closing_date AT TIME ZONE 'UTC', 'YYYY-MM-DD')
          );
      `;
        const watchedRes = await client.query<DeadlineRow>(watchedQuery, [now]);
        const candidateRows: DeadlineRow[] = [...watchedRes.rows];

        // 2. Optional: top 5 new recommendations closing within 3 days
        if (recommendDeadlineAlerts) {
          const recommendationsQuery = `
          SELECT
            sub.profile_id,
            sub.opportunity_id,
            sub.closing_date
          FROM (
            SELECT
              r.profile_id,
              r.opportunity_id,
              o.closing_date,
              r.score,
              ROW_NUMBER() OVER (PARTITION BY r.profile_id ORDER BY r.score DESC) as rn
            FROM recommendations r
            JOIN profiles p ON p.id = r.profile_id
            JOIN opportunities o ON o.id = r.opportunity_id
            WHERE p.alerts_enabled = true
              AND r.feedback IS NULL
              AND o.closing_date IS NOT NULL
              AND o.closing_date >= $1
              AND (o.closing_date AT TIME ZONE 'UTC')::date <= (($1 AT TIME ZONE 'UTC')::date + 3)
              AND NOT EXISTS (
                SELECT 1 FROM alerts a
                WHERE a.profile_id = r.profile_id
                  AND a.opportunity_id = r.opportunity_id
                  AND a.trigger = 'DeadlineApproaching'
                  AND a.change_key = 'deadline:' || to_char(o.closing_date AT TIME ZONE 'UTC', 'YYYY-MM-DD')
              )
          ) sub
          WHERE sub.rn <= 5;
        `;
          const recRes = await client.query<DeadlineRow>(recommendationsQuery, [
            now,
          ]);
          candidateRows.push(...recRes.rows);
        }

        return process(
          candidateRows.map((row) => ({
            profileId: asProfileId(row.profile_id),
            opportunityId: asOpportunityId(row.opportunity_id),
            closingDate:
              row.closing_date instanceof Date
                ? row.closing_date
                : new Date(row.closing_date),
          })),
        );
      },
    );
  }
}
