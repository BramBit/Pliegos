import { ENV, type Env } from '../../../config/env';
import { opportunityVectorTable } from '../../shared/infrastructure/ai/vector-storage';
import { AiModule } from '../../shared/infrastructure/ai/ai.module';
import {
  EMBEDDER_PORT,
  EmbedderPort,
} from '../../recommendation/domain/ports/ai-provider.port';
import { SEARCH_INDEX_PORT } from '../domain/ports/search-index.port';
import { PgVectorAdapter } from './adapters/search/pgvector.adapter';
import { Module } from '@nestjs/common';
import { Pool } from 'pg';
import {
  DATABASE_POOL,
  DatabaseModule,
} from '../../shared/infrastructure/persistence/database.module';
import { OPPORTUNITY_REPOSITORY_PORT } from '../domain/ports/opportunity.repository.port';
import { PostgresOpportunityRepository } from './adapters/persistence/postgres-opportunity.repository';

@Module({
  imports: [DatabaseModule, AiModule],
  providers: [
    {
      provide: OPPORTUNITY_REPOSITORY_PORT,
      useFactory: (pool: Pool) => new PostgresOpportunityRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: SEARCH_INDEX_PORT,
      useFactory: (pool: Pool, embedder: EmbedderPort, env: Env) =>
        new PgVectorAdapter({
          pool,
          embedder,
          tableName: opportunityVectorTable(env.ai),
        }),
      inject: [DATABASE_POOL, EMBEDDER_PORT, ENV],
    },
  ],
  exports: [OPPORTUNITY_REPOSITORY_PORT, SEARCH_INDEX_PORT],
})
export class OpportunityPersistenceModule {}
