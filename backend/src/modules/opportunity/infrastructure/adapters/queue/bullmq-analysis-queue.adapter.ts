import type { JobsOptions } from 'bullmq';
import { z } from 'zod';
import { Injectable, Logger, LoggerService } from '@nestjs/common';
import {
  AnalysisQueuePort,
  EnqueueAnalysisOptions,
} from '../../../domain/ports/analysis-queue.port';
import {
  OpportunityId,
  asOpportunityId,
} from '../../../../shared/domain/typed-id';

export const ANALYSIS_QUEUE_NAME = 'opportunity-analysis';
export const ANALYZE_OPPORTUNITY_JOB_NAME = 'analyze-opportunity';

export interface AnalyzeOpportunityJobPayload {
  readonly opportunityId: OpportunityId;
  readonly summarize?: boolean;
}

export const analysisJobPayload = z.object({
  opportunityId: z.string().min(1).transform(asOpportunityId),
  summarize: z.boolean().optional(),
});

export interface IQueueLike {
  add(
    name: typeof ANALYZE_OPPORTUNITY_JOB_NAME,
    data: AnalyzeOpportunityJobPayload,
    opts: JobsOptions,
  ): Promise<unknown>;
}

@Injectable()
export class BullMQAnalysisQueueAdapter implements AnalysisQueuePort {
  private readonly logger: LoggerService;

  constructor(
    private readonly queue: IQueueLike,
    logger?: LoggerService,
  ) {
    this.logger = logger ?? new Logger(BullMQAnalysisQueueAdapter.name);
  }

  /**
   * Enqueues an analysis job for the given opportunity ID into the BullMQ queue.
   */
  async enqueueAnalysis(
    opportunityId: OpportunityId,
    options?: EnqueueAnalysisOptions,
  ): Promise<void> {
    const payload: AnalyzeOpportunityJobPayload =
      options?.summarize !== undefined
        ? { opportunityId, summarize: options.summarize }
        : { opportunityId };

    await this.queue.add(ANALYZE_OPPORTUNITY_JOB_NAME, payload, {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2000,
      },
      removeOnComplete: 100,
      removeOnFail: 500,
    });

    this.logger.log(`Enqueued analysis job for Opportunity ${opportunityId}`);
  }
}
