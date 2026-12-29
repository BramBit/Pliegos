import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { ANALYSIS_QUEUE_PORT } from '../domain/ports/analysis-queue.port';
import {
  ANALYSIS_QUEUE_NAME,
  BullMQAnalysisQueueAdapter,
} from './adapters/queue/bullmq-analysis-queue.adapter';

@Module({
  imports: [BullModule.registerQueue({ name: ANALYSIS_QUEUE_NAME })],
  providers: [
    {
      provide: ANALYSIS_QUEUE_PORT,
      useFactory: (queue: Queue) => new BullMQAnalysisQueueAdapter(queue),
      inject: [getQueueToken(ANALYSIS_QUEUE_NAME)],
    },
  ],
  exports: [ANALYSIS_QUEUE_PORT, BullModule],
})
export class OpportunityAnalysisQueueModule {}
