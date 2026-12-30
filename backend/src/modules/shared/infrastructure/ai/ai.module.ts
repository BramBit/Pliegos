import { Module, Global } from '@nestjs/common';
import {
  EMBEDDER_PORT,
  EmbedderPort,
  TEXT_GENERATOR_PORT,
  TextGeneratorPort,
} from '../../../recommendation/domain/ports/ai-provider.port';
import { AiMetricsService } from './ai-metrics.service';
import {
  MeasuredEmbedder,
  MeasuredTextGenerator,
} from './measured-ai.decorator';
import { ENV, Env } from '../../../../config/env';
import { createAiAdapter } from './ai-provider.factory';

const AI_ADAPTER = Symbol('AI_ADAPTER');

@Global()
@Module({
  providers: [
    AiMetricsService,
    {
      provide: AI_ADAPTER,
      inject: [ENV],
      useFactory: (env: Env) => createAiAdapter(env.ai),
    },
    {
      provide: EMBEDDER_PORT,
      useFactory: (adapter: EmbedderPort, metrics: AiMetricsService) =>
        new MeasuredEmbedder(adapter, metrics, 'embedding'),
      inject: [AI_ADAPTER, AiMetricsService],
    },
    {
      provide: TEXT_GENERATOR_PORT,
      useFactory: (
        adapter: TextGeneratorPort,
        metrics: AiMetricsService,
        env: Env,
      ) =>
        new MeasuredTextGenerator(
          adapter,
          metrics,
          'summarization',
          env.ai.provider === 'disabled' ? 'disabled' : env.ai.chatModel,
        ),
      inject: [AI_ADAPTER, AiMetricsService, ENV],
    },
  ],
  exports: [EMBEDDER_PORT, TEXT_GENERATOR_PORT, AiMetricsService],
})
export class AiModule {}
