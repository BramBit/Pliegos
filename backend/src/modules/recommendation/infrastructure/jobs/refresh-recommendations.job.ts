import {
  Inject,
  Injectable,
  Logger,
  LoggerService,
  Optional,
} from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Cron } from '@nestjs/schedule';
import { DelayedError, Job } from 'bullmq';
import {
  BullMQRecommendationRefreshQueueAdapter,
  REFRESH_RECOMMENDATIONS_QUEUE_NAME,
  RefreshRecommendationsJobPayload,
} from '../adapters/queue/bullmq-recommendation-refresh-queue.adapter';
import {
  RecommendationRefreshSupersededError,
  RefreshRecommendationsUseCase,
} from '../../application/use-cases/refresh-recommendations.use-case';
import { PostgresRecommendationInvalidation } from '../adapters/persistence/postgres-recommendation-invalidation';
import { PgAdvisoryLock } from '../../../shared/infrastructure/persistence/pg-advisory-lock';
import { AnalyzeOpportunityJob } from '../../../opportunity/infrastructure/jobs/analyze-opportunity.job';
import { ProfileId } from '../../../shared/domain/typed-id';
import { RECOMMENDATION_INVALIDATION_NOTIFIER } from '../../domain/ports/recommendation-invalidation.port';

const INDEX_BATCH_SIZE = 50;
const PROFILE_BATCH_SIZE = 20;
const PROFILE_REFRESH_DELAY_MS = 1000;
const RECOVERY_JOB_NAME = 'recover-recommendation-invalidation';

export type IRefreshJobLike = Pick<
  Job<RefreshRecommendationsJobPayload>,
  'id' | 'data' | 'moveToDelayed'
>;

@Processor(REFRESH_RECOMMENDATIONS_QUEUE_NAME, { concurrency: 1 })
@Injectable()
export class RefreshRecommendationsJob extends WorkerHost {
  private readonly logger: LoggerService;

  constructor(
    @Inject(RefreshRecommendationsUseCase)
    private readonly refreshUseCase: Pick<
      RefreshRecommendationsUseCase,
      'execute'
    >,
    @Inject(PostgresRecommendationInvalidation)
    private readonly invalidation: Pick<
      PostgresRecommendationInvalidation,
      | 'hasPending'
      | 'getPendingGeneration'
      | 'getPendingIndexes'
      | 'completeIndex'
      | 'getReadySnapshot'
      | 'getFanout'
      | 'getProfileBatch'
      | 'saveFanoutCursor'
      | 'completeFanout'
      | 'withProfileLock'
    >,
    @Inject(PgAdvisoryLock)
    private readonly advisoryLock: Pick<PgAdvisoryLock, 'withLock'>,
    @Inject(AnalyzeOpportunityJob)
    private readonly analyzeJob: Pick<AnalyzeOpportunityJob, 'process'>,
    @Inject(RECOMMENDATION_INVALIDATION_NOTIFIER)
    private readonly queue: Pick<
      BullMQRecommendationRefreshQueueAdapter,
      'enqueueDrain'
    >,
    @Optional() @Inject('REFRESH_JOB_LOGGER') logger?: LoggerService,
  ) {
    super();
    this.logger = logger ?? new Logger(RefreshRecommendationsJob.name);
  }

  async process(job: IRefreshJobLike, token?: string): Promise<void> {
    if ('kind' in job.data) {
      const batch = await this.advisoryLock.withLock(
        'recommendation-invalidation',
        () => this.processPendingBatch(),
      );
      if (batch.executed && batch.result) {
        await this.queue.enqueueDrain();
      }
      return;
    }

    const { profileId } = job.data;
    const refreshed = await this.invalidation.withProfileLock(
      profileId,
      async () => {
        const generation = await this.invalidation.getReadySnapshot();
        if (generation === undefined) return false;
        return this.executeRefresh(profileId, generation, job.id);
      },
    );
    if (refreshed) return;

    if (!token)
      throw new Error('Cannot delay refresh without a BullMQ lock token');
    await job.moveToDelayed(Date.now() + PROFILE_REFRESH_DELAY_MS, token);
    throw new DelayedError();
  }

  @Cron('* * * * *', { name: RECOVERY_JOB_NAME })
  async recoverPendingInvalidation(): Promise<void> {
    const generation = await this.invalidation.getPendingGeneration();
    if (generation !== undefined) {
      const minute = Math.floor(Date.now() / 60_000);
      await this.queue.enqueueDrain(
        `${RECOVERY_JOB_NAME}-${minute}-${generation}`,
      );
    }
  }

  private async processPendingBatch(): Promise<boolean> {
    const indexes = await this.invalidation.getPendingIndexes(INDEX_BATCH_SIZE);
    for (const index of indexes) {
      await this.analyzeJob.process({
        data: { opportunityId: index.opportunityId, summarize: false },
      });
      await this.invalidation.completeIndex(index);
    }

    const fanout = await this.invalidation.getFanout();
    if (fanout) {
      const profiles = await this.invalidation.getProfileBatch(
        fanout.cursor,
        PROFILE_BATCH_SIZE,
      );
      for (const profileId of profiles) {
        const refreshed = await this.invalidation.withProfileLock(
          profileId,
          async () => {
            // Sync may commit new index work while a concurrent refresh holds this profile lock.
            const ready = await this.invalidation.getFanout();
            if (ready?.generation !== fanout.generation) return false;
            return this.executeRefresh(profileId, ready.snapshotGeneration);
          },
        );
        if (!refreshed) return true;
        await this.invalidation.saveFanoutCursor(fanout.generation, profileId);
      }
      if (profiles.length < PROFILE_BATCH_SIZE) {
        await this.invalidation.completeFanout(fanout.generation);
      }
    }

    return this.invalidation.hasPending();
  }

  private async executeRefresh(
    profileId: ProfileId,
    expectedGeneration: string,
    jobId?: string,
  ): Promise<boolean> {
    this.logger.log(
      `Processing refresh-recommendations job ${jobId ?? 'unknown'} for Profile ${profileId}`,
    );

    let result: Awaited<ReturnType<RefreshRecommendationsUseCase['execute']>>;
    try {
      result = await this.refreshUseCase.execute({
        profileId,
        expectedGeneration,
      });
    } catch (error) {
      if (error instanceof RecommendationRefreshSupersededError) return false;
      throw error;
    }
    if (!result.ok) {
      this.logger.warn(
        `Profile ${profileId} not found during refresh-recommendations job ${jobId ?? 'unknown'}. Skipping.`,
      );
      return true;
    }

    this.logger.log(
      `Completed refresh-recommendations for Profile ${profileId}: candidates=${result.value.run.candidates} kept=${result.value.run.kept} level=${result.value.run.level} degraded=${result.value.run.degraded}`,
    );
    return true;
  }
}
