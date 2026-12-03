import { Injectable, Logger, LoggerService } from '@nestjs/common';
import { Pool } from 'pg';
import { RecommendationRefreshQueuePort } from '../../../domain/ports/recommendation-refresh-queue.port';
import { RecommendationInvalidationNotifier } from '../../../domain/ports/recommendation-invalidation.port';
import { ProfileId, asProfileId } from '../../../../shared/domain/typed-id';

export const REFRESH_RECOMMENDATIONS_QUEUE_NAME = 'refresh-recommendations';
export const REFRESH_RECOMMENDATIONS_JOB_NAME = 'refresh-recommendations';
export const DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME =
  'drain-recommendation-invalidation';
const DRAIN_ENQUEUE_TIMEOUT_MS = 5000;

export type RefreshRecommendationsJobPayload =
  | { readonly profileId: ProfileId }
  | { readonly kind: 'invalidation' };

export interface IRefreshQueueLike {
  add(
    name: string,
    data: RefreshRecommendationsJobPayload,
    opts?: {
      jobId?: string;
      attempts?: number;
      backoff?: { type: 'exponential' | 'fixed'; delay: number };
      removeOnComplete?: boolean | number;
      removeOnFail?: boolean | number;
    },
  ): Promise<{ id?: string }>;
}

@Injectable()
export class BullMQRecommendationRefreshQueueAdapter
  implements RecommendationRefreshQueuePort, RecommendationInvalidationNotifier
{
  private readonly logger: LoggerService;

  constructor(
    private readonly queue: IRefreshQueueLike,
    private readonly pool?: Pool,
    logger?: LoggerService,
  ) {
    this.logger =
      logger ?? new Logger(BullMQRecommendationRefreshQueueAdapter.name);
  }

  async enqueueRefresh(profileId: ProfileId): Promise<void> {
    await this.queue.add(
      REFRESH_RECOMMENDATIONS_JOB_NAME,
      { profileId },
      {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    );

    this.logger.log(
      `Enqueued refresh-recommendations job for Profile ${profileId}`,
    );
  }

  async enqueueDrain(jobId?: string): Promise<void> {
    const enqueue = this.queue.add(
      DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME,
      { kind: 'invalidation' },
      {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    );
    // The shared Redis connection can keep retrying offline commands. The
    // durable work remains recoverable if the wake-up cannot be confirmed.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new Error('Recommendation invalidation enqueue timed out'));
      }, DRAIN_ENQUEUE_TIMEOUT_MS);
    });
    try {
      await Promise.race([enqueue, deadline]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async enqueueRefreshForAllProfiles(): Promise<number> {
    if (!this.pool) {
      throw new Error('A PostgreSQL pool is required to refresh all profiles');
    }
    const res = await this.pool.query<{ id: string }>(
      'SELECT id FROM profiles ORDER BY created_at ASC, id ASC;',
    );
    for (const row of res.rows) {
      await this.enqueueRefresh(asProfileId(row.id));
    }
    return res.rows.length;
  }
}
