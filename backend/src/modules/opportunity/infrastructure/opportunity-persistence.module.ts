import { Module } from '@nestjs/common';
import { Pool } from 'pg';
import {
  DATABASE_POOL,
  DatabaseModule,
} from '../../shared/infrastructure/persistence/database.module';
import { OPPORTUNITY_REPOSITORY_PORT } from '../domain/ports/opportunity.repository.port';
import { PostgresOpportunityRepository } from './adapters/persistence/postgres-opportunity.repository';

@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: OPPORTUNITY_REPOSITORY_PORT,
      useFactory: (pool: Pool) => new PostgresOpportunityRepository(pool),
      inject: [DATABASE_POOL],
    },
  ],
  exports: [OPPORTUNITY_REPOSITORY_PORT],
})
export class OpportunityPersistenceModule {}
