import { Test } from '@nestjs/testing';
import { ENV, EnvModule, loadEnv } from '../../../../config/env';
import {
  EMBEDDER_PORT,
  EmbedderPort,
  TEXT_GENERATOR_PORT,
  TextGeneratorPort,
} from '../../../recommendation/domain/ports/ai-provider.port';
import { AiModule } from './ai.module';

describe('AiModule', () => {
  const commonEnvironment = {
    DATABASE_URL: 'postgres://fixture:fixture@localhost/fixture',
    REDIS_HOST: 'localhost',
    REDIS_PORT: '6379',
    SYNC_OPPORTUNITIES_CRON: '0 0-23/4 * * *',
    REVIEW_FOLLOW_UP_CRON: '0 08 * * *',
    JWT_SECRET: 'fixture-key-that-is-long-enough-for-validation',
  };

  afterEach(() => jest.restoreAllMocks());

  it('injects Gemini via both application ports with no Ollama configuration', async () => {
    const env = loadEnv({
      ...commonEnvironment,
      NODE_ENV: 'production',
      GEMINI_API_KEY: 'fixture',
      GEMINI_EMBED_MODEL: 'embed-fixture',
      GEMINI_EMBEDDING_REVISION: 'r2',
      GEMINI_CHAT_MODEL: 'chat-fixture',
    });
    const values = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ embeddings: [{ values }] }))
      .mockResolvedValueOnce(
        Response.json({
          candidates: [
            { finishReason: 'STOP', content: { parts: [{ text: 'Resumen' }] } },
          ],
        }),
      );
    const module = await Test.createTestingModule({
      imports: [EnvModule, AiModule],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();

    try {
      const embedder = module.get<EmbedderPort>(EMBEDDER_PORT);
      expect(embedder.model).toBe('gemini:embed-fixture:r2:768');
      await expect(embedder.embed(['fixture'])).resolves.toEqual([values]);
      await expect(
        module.get<TextGeneratorPort>(TEXT_GENERATOR_PORT).summarize('fixture'),
      ).resolves.toBe('Resumen');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      await module.close();
    }
  });

  it('has a network-free default for tests', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Network access in disabled provider test'));
    const env = loadEnv({ ...commonEnvironment, NODE_ENV: 'test' });
    const module = await Test.createTestingModule({
      imports: [EnvModule, AiModule],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .compile();

    try {
      await expect(
        module.get<EmbedderPort>(EMBEDDER_PORT).embed(['fixture']),
      ).rejects.toThrow('disabled');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });
});
