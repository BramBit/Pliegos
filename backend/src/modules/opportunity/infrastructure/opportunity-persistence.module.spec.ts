import { Test } from '@nestjs/testing';
import { ENV, EnvModule, loadEnv } from '../../../config/env';
import { DATABASE_POOL } from '../../shared/infrastructure/persistence/database.module';
import {
  SEARCH_INDEX_PORT,
  type SearchIndexPort,
} from '../domain/ports/search-index.port';
import { OpportunityPersistenceModule } from './opportunity-persistence.module';

describe('OpportunityPersistenceModule', () => {
  const commonEnvironment = {
    DATABASE_URL: 'postgres://fixture:fixture@localhost/fixture',
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
    SYNC_OPPORTUNITIES_CRON: '0 0-23/4 * * *',
    REVIEW_FOLLOW_UP_CRON: '0 08 * * *',
    JWT_SECRET: 'fixture-key-that-is-long-enough-for-validation',
  };

  afterEach(() => jest.restoreAllMocks());

  it.each([
    {
      environment: {
        NODE_ENV: 'production',
        GEMINI_API_KEY: 'fixture',
        GEMINI_EMBED_MODEL: 'embed-fixture',
        GEMINI_EMBEDDING_REVISION: 'r2',
        GEMINI_CHAT_MODEL: 'chat-fixture',
      },
      table: 'gemini_opportunity_embeddings',
      model: 'gemini:embed-fixture:r2:768',
    },
    {
      environment: {
        NODE_ENV: 'development',
        OLLAMA_BASE_URL: 'http://localhost:11434',
        OLLAMA_EMBED_MODEL: 'nomic-embed-text',
        OLLAMA_CHAT_MODEL: 'llama3.1',
      },
      table: 'opportunity_embeddings',
      model: 'nomic-embed-text',
    },
  ])(
    'uses the shared vector index for $table and model $model',
    async ({ environment, table, model }) => {
      const query = jest.fn().mockResolvedValue({ rows: [] });
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Network access in vector wiring test'));
      const env = loadEnv({ ...commonEnvironment, ...environment });
      const module = await Test.createTestingModule({
        imports: [EnvModule, OpportunityPersistenceModule],
      })
        .overrideProvider(ENV)
        .useValue(env)
        .overrideProvider(DATABASE_POOL)
        .useValue({ query })
        .compile();

      try {
        const searchIndex = module.get<SearchIndexPort>(SEARCH_INDEX_PORT);
        const vector = Array.from({ length: 768 }, (_, i) => Number(i === 0));
        await expect(searchIndex.semanticSearch(vector, {})).resolves.toEqual(
          [],
        );
        expect(query).toHaveBeenCalledWith(
          expect.stringContaining(`FROM ${table}`),
          [JSON.stringify(vector), model, 20],
        );
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        await module.close();
      }
    },
  );
});
