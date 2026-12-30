import { Global, Module, Provider } from '@nestjs/common';
import * as fs from 'node:fs';
import { isIP } from 'node:net';
import * as path from 'node:path';
import { z } from 'zod';

const nonEmpty = z.string().min(1);
const postgresUrl = z
  .string()
  .regex(
    /^postgres(ql)?:\/\/.+/,
    'must be a postgres:// or postgresql:// connection string',
  );
const httpUrl = z
  .string()
  .regex(/^https?:\/\/.+/, 'must be an http:// or https:// URL');
const port = z.coerce.number().int().min(1).max(65535);
const positiveInt = z.coerce.number().int().positive();
const trustedProxyIps = z
  .string()
  .default('')
  .transform((value) =>
    value.trim() === '' ? [] : value.split(',').map((ip) => ip.trim()),
  )
  .refine((ips) => ips.every((ip) => isIP(ip) !== 0 && !ip.includes('%')), {
    message: 'must be an empty value or a comma-separated list of IP literals',
  });

export const INSECURE_JWT_SECRETS = [
  'development-jwt-secret-key-must-be-at-least-32-characters-long',
];

const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  ROLE: z.enum(['api', 'worker', 'all']).default('all'),
  PORT: port.default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  DATABASE_URL: postgresUrl,
  TEST_DATABASE_URL: postgresUrl.optional(),

  REDIS_HOST: nonEmpty,
  REDIS_PORT: port,

  AI_PROVIDER: z.enum(['ollama', 'gemini', 'disabled']).optional(),

  SYNC_OPPORTUNITIES_CRON: nonEmpty,
  REVIEW_FOLLOW_UP_CRON: nonEmpty,
  SCAN_DEADLINES_CRON: nonEmpty.default('30 07 * * *'),

  SECOP_APP_TOKEN: z.string().optional(),
  SECOP_PAGE_SIZE: positiveInt.default(1000),
  SECOP_SYNC_MAX_RECORDS: positiveInt.default(5000),
  SECOP_SYNC_WINDOW_DAYS: positiveInt.default(14),

  ANALYSIS_CONCURRENCY: positiveInt.default(2),
  DOCUMENT_PDF_MAX_BYTES: positiveInt
    .max(20 * 1024 * 1024)
    .default(5 * 1024 * 1024),
  DOCUMENT_PDF_MAX_PAGES: positiveInt.max(500).default(100),
  DOCUMENT_PDF_TIMEOUT_MS: positiveInt.max(30000).default(5000),
  DOCUMENT_PDF_PROCESS_TIMEOUT_MS: positiveInt.max(120000).default(30000),
  DOCUMENT_PDF_OCR_PAGE_TIMEOUT_MS: positiveInt.max(15000).default(5000),
  DOCUMENT_PDF_OCR_MAX_PAGES: positiveInt.max(100).default(20),
  DOCUMENT_PDF_MEMORY_MB: z.coerce.number().int().min(64).max(512).default(128),
  DOCUMENT_PDF_MAX_TEXT_BYTES: positiveInt.max(256 * 1024).default(128 * 1024),

  ELIGIBILITY_LOCAL_OLLAMA: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  ELIGIBILITY_OLLAMA_BASE_URL: httpUrl.default('http://127.0.0.1:11434'),
  ELIGIBILITY_OLLAMA_CHAT_MODEL: nonEmpty.optional(),
  ELIGIBILITY_OLLAMA_TIMEOUT_MS: positiveInt.max(30_000).default(30_000),

  SEMANTIC_COSINE_LOW: z.coerce.number().min(-1).max(1).default(0.4),
  SEMANTIC_COSINE_HIGH: z.coerce.number().min(-1).max(1).default(0.75),
  MIN_RECOMMENDATION_SCORE: z.coerce.number().min(0).max(1).default(0.45),

  JWT_SECRET: z.string().min(32, 'must be at least 32 characters long'),
  JWT_ACCESS_TTL: nonEmpty.default('15m'),
  JWT_REFRESH_TTL: nonEmpty.default('7d'),

  MAX_PROFILES_PER_USER: positiveInt.default(5),
  CORS_ORIGINS: z.string().default(''),
  TRUSTED_PROXY_IPS: trustedProxyIps,

  SMTP_HOST: nonEmpty.default('localhost'),
  SMTP_PORT: port.default(1025),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  SMTP_FROM: nonEmpty.default('Pliegos <alertas@pliegos.co>'),
  SMTP_SECURE: z
    .preprocess((val) => val === 'true' || val === true, z.boolean())
    .default(false),

  RECOMMEND_DEADLINE_ALERTS: z
    .preprocess((val) => val === 'true' || val === true, z.boolean())
    .default(false),
});

const modelName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const ollamaConfig = z
  .object({
    OLLAMA_BASE_URL: httpUrl,
    OLLAMA_EMBED_MODEL: nonEmpty,
    OLLAMA_CHAT_MODEL: nonEmpty,
    OLLAMA_EMBED_TIMEOUT_MS: positiveInt.default(30000),
    OLLAMA_CHAT_TIMEOUT_MS: positiveInt.default(120000),
  })
  .transform((value) => ({
    provider: 'ollama' as const,
    baseUrl: value.OLLAMA_BASE_URL,
    embedModel: value.OLLAMA_EMBED_MODEL,
    chatModel: value.OLLAMA_CHAT_MODEL,
    embedTimeoutMs: value.OLLAMA_EMBED_TIMEOUT_MS,
    chatTimeoutMs: value.OLLAMA_CHAT_TIMEOUT_MS,
  }));
const geminiConfig = z
  .object({
    GEMINI_API_KEY: z
      .string()
      .regex(/^[!-~]+$/, 'must be a non-empty API key without whitespace'),
    GEMINI_EMBED_MODEL: modelName,
    GEMINI_EMBEDDING_REVISION: modelName,
    GEMINI_CHAT_MODEL: modelName,
    GEMINI_EMBED_TIMEOUT_MS: positiveInt.max(120000).default(10000),
    GEMINI_CHAT_TIMEOUT_MS: positiveInt.max(120000).default(30000),
  })
  .transform((value) => ({
    provider: 'gemini' as const,
    apiKey: value.GEMINI_API_KEY,
    embedModel: value.GEMINI_EMBED_MODEL,
    embeddingRevision: value.GEMINI_EMBEDDING_REVISION,
    chatModel: value.GEMINI_CHAT_MODEL,
    embedTimeoutMs: value.GEMINI_EMBED_TIMEOUT_MS,
    chatTimeoutMs: value.GEMINI_CHAT_TIMEOUT_MS,
  }));

export function defaultAiProvider(
  nodeEnv: string | undefined,
): AiConfig['provider'] {
  if (nodeEnv === 'production') return 'gemini';
  if (nodeEnv === 'test') return 'disabled';
  return 'ollama';
}

export type AiConfig =
  | z.output<typeof ollamaConfig>
  | z.output<typeof geminiConfig>
  | { readonly provider: 'disabled' };

export type Env = z.infer<typeof envSchema> & { readonly ai: AiConfig };

export const ENV = 'ENV';

export const envProvider: Provider = {
  provide: ENV,
  useFactory: () => loadEnv(),
};

@Global()
@Module({
  providers: [envProvider],
  exports: [ENV],
})
export class EnvModule {}

export const SYNC_OPPORTUNITIES_CRON =
  process.env.SYNC_OPPORTUNITIES_CRON || '0 0-23/4 * * *';
export const REVIEW_FOLLOW_UP_CRON =
  process.env.REVIEW_FOLLOW_UP_CRON || '0 08 * * *';
export const SCAN_DEADLINES_CRON =
  process.env.SCAN_DEADLINES_CRON || '30 07 * * *';

export function isWorkerRole(source: NodeJS.ProcessEnv = process.env): boolean {
  return (source.ROLE || 'all') !== 'api';
}

export function requireTestDatabaseUrl(): string {
  const envPath = path.resolve(process.cwd(), '../.env');
  if (!process.env.TEST_DATABASE_URL && fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const match = /^\s*TEST_DATABASE_URL\s*=\s*(.+?)\s*$/.exec(line);
      if (match) {
        process.env.TEST_DATABASE_URL = match[1];
        break;
      }
    }
  }
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Define it in .env (see .env.example).',
    );
  }
  return url;
}

export interface CorsConfig {
  readonly origin: boolean | string | string[];
  readonly credentials: false;
}

export function configureCors(env: {
  NODE_ENV: string;
  CORS_ORIGINS?: string;
}): CorsConfig {
  const origins = (env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (origins.length === 0) {
    if (env.NODE_ENV === 'production') {
      return { origin: false, credentials: false };
    }
    return { origin: true, credentials: false };
  }

  return {
    origin: origins.length === 1 ? origins[0] : origins,
    credentials: false,
  };
}

export class EnvValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      `Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
    this.name = 'EnvValidationError';
  }
}

/**
 * Parses and validates the environment. An empty string is treated the same as
 * an unset variable, so `DATABASE_URL=` fails instead of silently passing.
 * Throws EnvValidationError listing every problem found.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value !== '') {
      cleaned[key] = value;
    }
  }

  const problems: string[] = [];

  if (cleaned.NODE_ENV === 'production' && cleaned.JWT_SECRET) {
    if (INSECURE_JWT_SECRETS.includes(cleaned.JWT_SECRET)) {
      problems.push(
        'JWT_SECRET: cannot use insecure template placeholder in production',
      );
    }
  }

  function addIssues(error: z.ZodError): void {
    for (const issue of error.issues) {
      const name = issue.path.join('.') || '(root)';
      if (
        issue.path.length === 1 &&
        cleaned[String(issue.path[0])] === undefined
      ) {
        problems.push(`${name}: is required (not set or empty)`);
      } else {
        problems.push(`${name}: ${issue.message}`);
      }
    }
  }

  const result = envSchema.safeParse(cleaned);
  if (!result.success) addIssues(result.error);

  const provider = cleaned.AI_PROVIDER ?? defaultAiProvider(cleaned.NODE_ENV);
  const mode = cleaned.NODE_ENV ?? 'development';
  let ai: AiConfig = { provider: 'disabled' };
  if (
    (mode === 'production' && provider !== 'gemini') ||
    (mode === 'test' && provider !== 'disabled')
  ) {
    problems.push(
      `AI_PROVIDER: must use ${defaultAiProvider(mode)} in ${mode}`,
    );
  } else if (provider === 'ollama' || provider === 'gemini') {
    const config = (
      provider === 'ollama' ? ollamaConfig : geminiConfig
    ).safeParse(cleaned);
    if (config.success) ai = config.data;
    else addIssues(config.error);
  }

  if (!result.success || problems.length > 0) {
    throw new EnvValidationError(problems);
  }

  return { ...result.data, ai };
}
