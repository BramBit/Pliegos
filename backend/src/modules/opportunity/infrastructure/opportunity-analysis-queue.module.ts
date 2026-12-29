import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { isWorkerRole } from '../../../config/env';
import { OpportunityPersistenceModule } from './opportunity-persistence.module';
import { AnalyzeOpportunityJob } from './jobs/analyze-opportunity.job';
import type { Queue } from 'bullmq';
import { ANALYSIS_QUEUE_PORT } from '../domain/ports/analysis-queue.port';
import {
  ANALYSIS_QUEUE_NAME,
  BullMQAnalysisQueueAdapter,
} from './adapters/queue/bullmq-analysis-queue.adapter';

@Module({
  imports: [
    OpportunityPersistenceModule,
    BullModule.registerQueue({ name: ANALYSIS_QUEUE_NAME }),
  ],
  providers: [
    {
      provide: ANALYSIS_QUEUE_PORT,
      useFactory: (queue: Queue) => new BullMQAnalysisQueueAdapter(queue),
      inject: [getQueueToken(ANALYSIS_QUEUE_NAME)],
    },
    ...(isWorkerRole() ? [AnalyzeOpportunityJob] : []),
  ],
  exports: [
    ANALYSIS_QUEUE_PORT,
    BullModule,
    ...(isWorkerRole() ? [AnalyzeOpportunityJob] : []),
  ],
})
export class OpportunityAnalysisQueueModule {}
