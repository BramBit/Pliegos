import { EnvValidationError, configureCors, loadEnv } from './env';

const validEnv: NodeJS.ProcessEnv = {
  DATABASE_URL: 'postgres://postgres:postgres@localhost:5433/pliegos',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
  OLLAMA_BASE_URL: 'http://localhost:11434',
  OLLAMA_EMBED_MODEL: 'nomic-embed-text',
  OLLAMA_CHAT_MODEL: 'llama3.1',
  SYNC_OPPORTUNITIES_CRON: '0 0-23/4 * * *',
  REVIEW_FOLLOW_UP_CRON: '0 08 * * *',
  JWT_SECRET: 'a-very-long-and-secure-jwt-secret-key-32-chars-minimum',
};

describe('loadEnv', () => {
  it('accepts a valid environment and applies defaults', () => {
    const env = loadEnv(validEnv);

    expect(env.DATABASE_URL).toBe(validEnv.DATABASE_URL);
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.JWT_SECRET).toBe(validEnv.JWT_SECRET);
    expect(env.JWT_ACCESS_TTL).toBe('15m');
    expect(env.JWT_REFRESH_TTL).toBe('7d');
    expect(env.SECOP_PAGE_SIZE).toBe(1000);
    expect(env.SECOP_SYNC_MAX_RECORDS).toBe(5000);
    expect(env.SECOP_SYNC_WINDOW_DAYS).toBe(14);
    expect(env.ai).toMatchObject({
      provider: 'ollama',
      embedTimeoutMs: 30000,
      chatTimeoutMs: 120000,
    });
    expect(env.ANALYSIS_CONCURRENCY).toBe(2);
    expect(env.SEMANTIC_COSINE_LOW).toBe(0.4);
    expect(env.SEMANTIC_COSINE_HIGH).toBe(0.75);
    expect(env.MIN_RECOMMENDATION_SCORE).toBe(0.45);
    expect(env.TEST_DATABASE_URL).toBeUndefined();
    expect(env.SECOP_APP_TOKEN).toBeUndefined();
    expect(env.SMTP_HOST).toBe('localhost');
    expect(env.SMTP_PORT).toBe(1025);
    expect(env.SMTP_USER).toBe('');
    expect(env.SMTP_PASS).toBe('');
    expect(env.SMTP_FROM).toBe('Pliegos <alertas@pliegos.co>');
    expect(env.SMTP_SECURE).toBe(false);
    expect(env.SCAN_DEADLINES_CRON).toBe('30 07 * * *');
    expect(env.RECOMMEND_DEADLINE_ALERTS).toBe(false);
    expect(env.TRUSTED_PROXY_IPS).toEqual([]);
  });

  it('selects Gemini with explicit models in production without Ollama settings', () => {
    const {
      OLLAMA_BASE_URL: _url,
      OLLAMA_EMBED_MODEL: _embed,
      OLLAMA_CHAT_MODEL: _chat,
      ...base
    } = validEnv;
    const env = loadEnv({
      ...base,
      NODE_ENV: 'production',
      GEMINI_API_KEY: 'fixture-key',
      GEMINI_EMBED_MODEL: 'fixture-embedding',
      GEMINI_EMBEDDING_REVISION: 'v1',
      GEMINI_CHAT_MODEL: 'fixture-chat',
    });
    expect(env.ai).toMatchObject({
      provider: 'gemini',
      embedModel: 'fixture-embedding',
      embeddingRevision: 'v1',
      chatModel: 'fixture-chat',
      embedTimeoutMs: 10000,
      chatTimeoutMs: 30000,
    });
  });

  it('requires a Gemini key and explicit models and revisions in production', () => {
    expect(() => loadEnv({ ...validEnv, NODE_ENV: 'production' })).toThrow(
      /GEMINI_API_KEY[\s\S]*GEMINI_EMBED_MODEL[\s\S]*GEMINI_EMBEDDING_REVISION[\s\S]*GEMINI_CHAT_MODEL/,
    );
  });

  it.each(['ollama', 'disabled'])('rejects %s in production', (AI_PROVIDER) => {
    expect(() =>
      loadEnv({ ...validEnv, NODE_ENV: 'production', AI_PROVIDER }),
    ).toThrow(/AI_PROVIDER: must use gemini/);
  });

  it('prevents external AI calls in test mode', () => {
    expect(loadEnv({ ...validEnv, NODE_ENV: 'test' }).ai).toEqual({
      provider: 'disabled',
    });
    expect(() =>
      loadEnv({ ...validEnv, NODE_ENV: 'test', AI_PROVIDER: 'gemini' }),
    ).toThrow(/AI_PROVIDER: must use disabled/);
  });

  it('accepts an explicit list of trusted IPv4 and IPv6 addresses', () => {
    const env = loadEnv({
      ...validEnv,
      TRUSTED_PROXY_IPS: ' 192.0.2.10, 2001:db8::10 ',
    });
    expect(env.TRUSTED_PROXY_IPS).toEqual(['192.0.2.10', '2001:db8::10']);
  });

  it.each([
    'true',
    '1',
    'loopback',
    '192.0.2.0/24',
    '192.0.2.10,',
    'fe80::1%eth0',
  ])('rejects invalid proxy configuration %s', (TRUSTED_PROXY_IPS) => {
    expect(() => loadEnv({ ...validEnv, TRUSTED_PROXY_IPS })).toThrow(
      /TRUSTED_PROXY_IPS/,
    );
  });

  it('coerces numeric values', () => {
    const env = loadEnv({ ...validEnv, PORT: '4000' });

    expect(env.PORT).toBe(4000);
  });

  it('fails when DATABASE_URL is missing', () => {
    const { DATABASE_URL: _omitted, ...withoutDb } = validEnv;

    expect(() => loadEnv(withoutDb)).toThrow(EnvValidationError);
    try {
      loadEnv(withoutDb);
    } catch (error) {
      expect((error as EnvValidationError).problems.join('\n')).toContain(
        'DATABASE_URL',
      );
    }
  });

  it('fails when DATABASE_URL is an empty string', () => {
    expect(() => loadEnv({ ...validEnv, DATABASE_URL: '' })).toThrow(
      EnvValidationError,
    );
  });

  it('fails when PORT is not numeric', () => {
    try {
      loadEnv({ ...validEnv, PORT: 'abc' });
      throw new Error('expected loadEnv to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as EnvValidationError).problems.join('\n')).toContain(
        'PORT',
      );
    }
  });

  it('reports every problem, one per variable', () => {
    try {
      loadEnv({ ...validEnv, DATABASE_URL: 'mysql://x', REDIS_PORT: 'nope' });
      throw new Error('expected loadEnv to throw');
    } catch (error) {
      const problems = (error as EnvValidationError).problems;
      expect(problems).toHaveLength(2);
    }
  });

  it('fails when JWT_SECRET is missing or less than 32 characters', () => {
    const { JWT_SECRET: _omitted, ...withoutSecret } = validEnv;
    expect(() => loadEnv(withoutSecret)).toThrow(EnvValidationError);

    expect(() => loadEnv({ ...validEnv, JWT_SECRET: 'short-secret' })).toThrow(
      EnvValidationError,
    );
  });

  it('rejects template placeholder JWT_SECRET in production mode', () => {
    expect(() =>
      loadEnv({
        ...validEnv,
        NODE_ENV: 'production',
        JWT_SECRET:
          'development-jwt-secret-key-must-be-at-least-32-characters-long',
      }),
    ).toThrow(EnvValidationError);

    try {
      loadEnv({
        ...validEnv,
        NODE_ENV: 'production',
        JWT_SECRET:
          'development-jwt-secret-key-must-be-at-least-32-characters-long',
      });
      throw new Error('expected to throw');
    } catch (err) {
      expect((err as EnvValidationError).problems.join('\n')).toContain(
        'cannot use insecure template placeholder in production',
      );
    }
  });

  it('allows template placeholder JWT_SECRET in development mode', () => {
    const env = loadEnv({
      ...validEnv,
      NODE_ENV: 'development',
      JWT_SECRET:
        'development-jwt-secret-key-must-be-at-least-32-characters-long',
    });
    expect(env.JWT_SECRET).toBe(
      'development-jwt-secret-key-must-be-at-least-32-characters-long',
    );
  });

  it('handles MAX_PROFILES_PER_USER defaults, overrides and validations', () => {
    const envDefault = loadEnv(validEnv);
    expect(envDefault.MAX_PROFILES_PER_USER).toBe(5);

    const envCustom = loadEnv({ ...validEnv, MAX_PROFILES_PER_USER: '8' });
    expect(envCustom.MAX_PROFILES_PER_USER).toBe(8);

    expect(() => loadEnv({ ...validEnv, MAX_PROFILES_PER_USER: '-1' })).toThrow(
      EnvValidationError,
    );
    expect(() =>
      loadEnv({ ...validEnv, MAX_PROFILES_PER_USER: 'invalid' }),
    ).toThrow(EnvValidationError);
  });

  describe('CORS configuration', () => {
    it('defaults CORS_ORIGINS to empty string', () => {
      const env = loadEnv(validEnv);
      expect(env.CORS_ORIGINS).toBe('');
    });

    it('disables CORS in production when CORS_ORIGINS is empty', () => {
      const cors = configureCors({ NODE_ENV: 'production', CORS_ORIGINS: '' });
      expect(cors.origin).toBe(false);
      expect(cors.credentials).toBe(false);
    });

    it('enables all origins in non-production when CORS_ORIGINS is empty', () => {
      const cors = configureCors({ NODE_ENV: 'development', CORS_ORIGINS: '' });
      expect(cors.origin).toBe(true);
      expect(cors.credentials).toBe(false);
    });

    it('parses single and comma-separated origins with credentials false', () => {
      const single = configureCors({
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://app.pliegos.co',
      });
      expect(single.origin).toBe('https://app.pliegos.co');
      expect(single.credentials).toBe(false);

      const multiple = configureCors({
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://app.pliegos.co, https://admin.pliegos.co',
      });
      expect(multiple.origin).toEqual([
        'https://app.pliegos.co',
        'https://admin.pliegos.co',
      ]);
      expect(multiple.credentials).toBe(false);
    });
  });
});

it('binds the documented scheduler defaults when cron overrides are absent', () => {
  const values = { ...process.env };
  delete values.SYNC_OPPORTUNITIES_CRON;
  delete values.REVIEW_FOLLOW_UP_CRON;
  delete values.SCAN_DEADLINES_CRON;
  const replacement = jest.replaceProperty(process, 'env', values);
  try {
    jest.isolateModules(() => {
      const defaults = jest.requireActual<typeof import('./env')>('./env');
      expect(defaults.SYNC_OPPORTUNITIES_CRON).toBe('0 0-23/4 * * *');
      expect(defaults.REVIEW_FOLLOW_UP_CRON).toBe('0 08 * * *');
      expect(defaults.SCAN_DEADLINES_CRON).toBe('30 07 * * *');
    });
  } finally {
    replacement.restore();
  }
});
