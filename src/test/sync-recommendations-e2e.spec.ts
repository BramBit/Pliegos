import { setTimeout as delay } from 'node:timers/promises';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { Queue, Worker } from 'bullmq';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../app.module';
import { setupSecurity } from '../setup-app';
import { SchedulerAdapter } from '../modules/scheduler/scheduler.adapter';
import { ADMIN_TASKS_QUEUE_NAME } from '../modules/admin/domain/ports/admin-queue.port';
import { NOTIFICATION_PORT } from '../modules/alert/domain/ports/notification.port';
import { SyncOpportunitiesUseCase } from '../modules/opportunity/application/use-cases/sync-opportunities.use-case';
import { OPPORTUNITY_REPOSITORY_PORT } from '../modules/opportunity/domain/ports/opportunity.repository.port';
import { PostgresOpportunityRepository } from '../modules/opportunity/infrastructure/adapters/persistence/postgres-opportunity.repository';
import {
  OPPORTUNITY_SOURCE_PORT,
  OpportunitySourcePort,
  SourceOpportunity,
} from '../modules/opportunity/domain/ports/opportunity-source.port';
import { buildIndexText } from '../modules/opportunity/domain/entities/opportunity.entity';
import {
  SEARCH_INDEX_PORT,
  SearchIndexPort,
} from '../modules/opportunity/domain/ports/search-index.port';
import { computeIndexTextHash } from '../modules/opportunity/infrastructure/adapters/search/pgvector.adapter';
import {
  EMBEDDER_PORT,
  TEXT_GENERATOR_PORT,
} from '../modules/recommendation/domain/ports/ai-provider.port';
import {
  DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME,
  REFRESH_RECOMMENDATIONS_QUEUE_NAME,
  RefreshRecommendationsJobPayload,
} from '../modules/recommendation/infrastructure/adapters/queue/bullmq-recommendation-refresh-queue.adapter';
import { RefreshRecommendationsJob } from '../modules/recommendation/infrastructure/jobs/refresh-recommendations.job';
import { RECOMMENDATION_REPOSITORY_PORT } from '../modules/recommendation/domain/ports/recommendation.repository.port';
import {
  RECOMMENDATION_REFRESH_QUEUE_PORT,
  RecommendationRefreshQueuePort,
} from '../modules/recommendation/domain/ports/recommendation-refresh-queue.port';
import { asProfileId } from '../modules/shared/domain/typed-id';
import { PostgresRecommendationRepository } from '../modules/recommendation/infrastructure/adapters/persistence/postgres-recommendation.repository';
import { DATABASE_POOL } from '../modules/shared/infrastructure/persistence/database.module';
import { HashEmbedder } from '../modules/shared/testing/hash-embedder';
import { migrateTestDatabase } from '../modules/shared/testing/migrate-test-database';
import { seedProfile } from '../modules/shared/testing/seed';
import { requireTestDatabaseUrl } from '../modules/shared/testing/test-database-url';

async function waitFor<T>(
  description: string,
  read: () => Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + 10_000;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

describe('SECOP sync to persisted recommendation feed', () => {
  const owners = [
    'be060200-0000-4000-8000-000000000001',
    'be060200-0000-4000-8000-000000000002',
  ];
  const profiles = [
    'be060200-0000-4000-8000-000000000011',
    'be060200-0000-4000-8000-000000000012',
  ];
  const externalId = 'CO1.REQ.BE06.FLUJO';
  const title = 'Metrologia fotonica';
  let app: INestApplication;
  let pool: Pool;
  let refreshQueue: Queue<RefreshRecommendationsJobPayload>;
  let sync: SyncOpportunitiesUseCase;
  let fixture: SourceOpportunity;
  let publishFixture = false;
  let additionalOpportunity: SourceOpportunity | undefined;
  let tokens: string[];
  let failFollowingPage = false;
  let indexAttempts = 0;
  let indexGate: Promise<void> | undefined;

  beforeAll(async () => {
    const databaseUrl = requireTestDatabaseUrl();
    process.env.DATABASE_URL ||= databaseUrl;
    process.env.REDIS_HOST ||= 'localhost';
    process.env.REDIS_PORT ||= '6379';
    process.env.OLLAMA_BASE_URL ||= 'http://localhost:11434';
    process.env.OLLAMA_EMBED_MODEL ||= 'nomic-embed-text';
    process.env.OLLAMA_CHAT_MODEL ||= 'llama3.1';
    process.env.SYNC_OPPORTUNITIES_CRON ||= '0 0-23/4 * * *';
    process.env.REVIEW_FOLLOW_UP_CRON ||= '0 08 * * *';
    process.env.JWT_SECRET ||= 'test-jwt-secret-at-least-32-characters-long';

    pool = new Pool({ connectionString: databaseUrl });
    await migrateTestDatabase(pool);
    const now = new Date();
    fixture = {
      externalId,
      humanReference: externalId,
      title,
      description: 'Calibracion de sensores y equipos de metrologia fotonica',
      entityName: 'Entidad sintetica BE06',
      entityTaxId: 'BE06',
      city: 'Medellín',
      department: 'Antioquia',
      amount: 20_000_000,
      contractType: 'Servicios',
      procurementModality: 'Licitación pública',
      isCompetitive: true,
      categoryCode: '41110000',
      publishedAt: now,
      lastPublishedAt: now,
      closingDate: new Date(now.getTime() + 30 * 86_400_000),
      isOpenForSubmission: true,
      status: 'Published',
      originalUrl: 'https://example.invalid/be06',
    };

    const source: OpportunitySourcePort = {
      async *fetchPages(_since, options) {
        if (!publishFixture || options?.mode === 'openCompetitive') return;
        yield additionalOpportunity
          ? [fixture, additionalOpportunity]
          : [fixture];
        if (failFollowingPage) throw new Error('Synthetic next-page failure');
      },
    };

    const embedder = new HashEmbedder(process.env.OLLAMA_EMBED_MODEL);
    const embed = embedder.embed.bind(embedder);
    jest.spyOn(embedder, 'embed').mockImplementation(async (texts) => {
      if (
        texts.some((text) => text.includes('Entidad: Entidad sintetica BE06'))
      ) {
        indexAttempts++;
        if (indexAttempts === 1) throw new Error('Synthetic index failure');
        await indexGate;
      }
      return embed(texts);
    });

    const testing = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE_POOL)
      .useValue(pool)
      .overrideProvider(OPPORTUNITY_SOURCE_PORT)
      .useValue(source)
      .overrideProvider(EMBEDDER_PORT)
      .useValue(embedder)
      .overrideProvider(TEXT_GENERATOR_PORT)
      .useValue({
        summarize: async () => 'Resumen determinista de la oportunidad',
      })
      .overrideProvider(NOTIFICATION_PORT)
      .useValue({ send: async () => {} })
      .compile();

    app = testing.createNestApplication();
    setupSecurity(app, { nodeEnv: 'test', corsOrigins: '' });
    await app.init();
    for (const cron of app.get(SchedulerRegistry).getCronJobs().values()) {
      cron.stop();
    }
    sync = app.get(SyncOpportunitiesUseCase);
    refreshQueue = app.get(getQueueToken(REFRESH_RECOMMENDATIONS_QUEUE_NAME));
    const jwt = app.get(JwtService);
    tokens = owners.map((sub) => jwt.sign({ sub, role: 'user' }));
    await pool.query('DELETE FROM profiles WHERE id = ANY($1::varchar[])', [
      profiles,
    ]);
    await pool.query(
      'DELETE FROM opportunities WHERE source_external_id = $1',
      [externalId],
    );
  }, 15_000);

  afterAll(async () => {
    try {
      if (pool) {
        await pool.query('DELETE FROM profiles WHERE id = ANY($1::varchar[])', [
          profiles,
        ]);
        await pool.query(
          'DELETE FROM opportunities WHERE source_external_id = $1',
          [externalId],
        );
      }
    } finally {
      if (app) await app.close();
      else if (pool) await pool.end();
    }
  });

  function feed(owner: number, profile = owner, state = 'new') {
    return request(app.getHttpServer())
      .get(`/profiles/${profiles[profile]}/recommendations`)
      .set('Authorization', `Bearer ${tokens[owner]}`)
      .query({ state });
  }

  async function runCounts() {
    const result = await pool.query<{ profile_id: string; count: number }>(
      `SELECT profile_id, count(*)::int AS count FROM recommendation_runs
       WHERE profile_id = ANY($1::varchar[]) GROUP BY profile_id`,
      [profiles],
    );
    return profiles.map(
      (id) => result.rows.find((row) => row.profile_id === id)?.count ?? 0,
    );
  }

  async function waitForRuns(previous: number[]) {
    return waitFor('runs for both owners', async () => {
      const counts = await runCounts();
      return counts.every((count, index) => count > previous[index])
        ? counts
        : undefined;
    });
  }

  async function waitForIdleRefreshQueue() {
    await waitFor('refresh queue to drain', async () => {
      const counts = await refreshQueue.getJobCounts(
        'active',
        'waiting',
        'delayed',
      );
      return Object.values(counts).every((count) => count === 0)
        ? true
        : undefined;
    });
  }

  it('indexes before refresh, persists and exposes both feeds, and recovers changes saved before a later page fails', async () => {
    const adminQueue = app.get<Queue>(getQueueToken(ADMIN_TASKS_QUEUE_NAME));
    await waitFor(
      'admin queue to be idle before making the fixture visible',
      async () => {
        const counts = await adminQueue.getJobCounts(
          'active',
          'waiting',
          'delayed',
        );
        return Object.values(counts).every((count) => count === 0)
          ? true
          : undefined;
      },
    );
    await waitForIdleRefreshQueue();
    for (const [i, id] of profiles.entries()) {
      await seedProfile(pool, id, owners[i]);
      await pool.query(
        'UPDATE profiles SET sector = $2, preferences = $3 WHERE id = $1',
        [
          id,
          title,
          {
            categoryCodes: ['4111'],
            amountRange: { min: 10_000_000, max: 30_000_000 },
            departments: ['Antioquia'],
          },
        ],
      );
    }
    publishFixture = true;
    await feed(0)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          items: [],
          total: 0,
          lastRefreshedAt: null,
        });
      });
    await feed(1, 0).expect(404);

    const before = await runCounts();
    const generationBefore = await pool.query(
      'SELECT generation FROM recommendation_invalidation WHERE singleton',
    );
    additionalOpportunity = {
      ...fixture,
      externalId: `${externalId}.INVALID`,
      humanReference: 'A'.repeat(256),
    };
    try {
      await expect(
        sync.execute({ since: fixture.publishedAt }),
      ).rejects.toMatchObject({
        code: '22001',
      });
    } finally {
      additionalOpportunity = undefined;
    }
    const rolledBack = await pool.query(
      'SELECT id FROM opportunities WHERE source_external_id = $1',
      [externalId],
    );
    expect(rolledBack.rowCount).toBe(0);
    const generationAfter = await pool.query(
      'SELECT generation FROM recommendation_invalidation WHERE singleton',
    );
    expect(generationAfter.rows).toEqual(generationBefore.rows);

    const repository = app.get<PostgresRecommendationRepository>(
      RECOMMENDATION_REPOSITORY_PORT,
    );
    const persist = jest
      .spyOn(repository, 'publishRefresh')
      .mockRejectedValueOnce(
        new Error('Synthetic recommendation persistence failure'),
      );
    const priorJobIds = new Set(
      (await refreshQueue.getCompleted(0, 100)).map((job) => job.id),
    );
    let releaseIndex = () => {};
    indexGate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });
    let secondWorker: Worker<RefreshRecommendationsJobPayload> | undefined;
    let manualJobId: string | undefined;
    try {
      const syncResult = await sync.execute({ since: fixture.publishedAt });
      expect(syncResult).toMatchObject({
        ok: true,
        value: { created: 1, refreshTriggered: true },
      });
      await waitFor(
        'second indexing attempt blocked before persistence',
        async () => (indexAttempts >= 2 ? true : undefined),
      );
      expect(await runCounts()).toEqual(before);
      const processor = app.get(RefreshRecommendationsJob);
      const secondaryCompletions = new Set<string>();
      secondWorker = new Worker<RefreshRecommendationsJobPayload>(
        REFRESH_RECOMMENDATIONS_QUEUE_NAME,
        (job, token) => processor.process(job, token),
        {
          connection: {
            host: process.env.REDIS_HOST,
            port: Number(process.env.REDIS_PORT),
          },
        },
      );
      secondWorker.on('completed', (job) => secondaryCompletions.add(job.name));
      await secondWorker.waitUntilReady();
      fixture = {
        ...fixture,
        description: `${fixture.description}. Calibracion de fibra optica.`,
      };
      const whileIndexing = await sync.execute({ since: fixture.publishedAt });
      expect(whileIndexing).toMatchObject({ ok: true, value: { updated: 1 } });
      await waitFor('competing BullMQ worker to consume a drain', async () =>
        secondaryCompletions.has(DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME)
          ? true
          : undefined,
      );
      const manualRefresh = app.get<RecommendationRefreshQueuePort>(
        RECOMMENDATION_REFRESH_QUEUE_PORT,
      );
      await manualRefresh.enqueueRefresh(asProfileId(profiles[0]));
      const manualJob = await waitFor(
        'the individual refresh waiting for the active index',
        async () =>
          (await refreshQueue.getDelayed()).find(
            (job) =>
              'profileId' in job.data && job.data.profileId === profiles[0],
          ),
      );
      expect(manualJob.attemptsMade).toBe(0);
      manualJobId = manualJob.id;
      expect(await runCounts()).toEqual(before);
    } finally {
      releaseIndex();
      await secondWorker?.close();
    }

    const opportunity = await pool.query<{ id: string }>(
      'SELECT id FROM opportunities WHERE source_external_id = $1',
      [externalId],
    );
    const opportunityId = opportunity.rows[0].id;

    await waitForRuns(before);
    await waitForIdleRefreshQueue();
    expect(manualJobId).toEqual(expect.any(String));
    const manualJob = await refreshQueue.getJob(manualJobId ?? '');
    expect(await manualJob?.getState()).toBe('completed');
    const afterCreate = await runCounts();
    expect(persist).toHaveBeenCalled();
    persist.mockRestore();
    const completedJob = await waitFor(
      'consumed recommendation invalidation job',
      async () => {
        const jobs = await refreshQueue.getCompleted(0, 100);
        return jobs.find(
          (job) =>
            job.name === DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME &&
            !priorJobIds.has(job.id) &&
            job.attemptsMade >= 2,
        );
      },
    );
    expect(completedJob.attemptsMade).toBeGreaterThanOrEqual(2);
    const indexedBeforeRuns = await pool.query<{
      causal: boolean;
      text_hash: string;
    }>(
      `SELECT e.indexed_at <= min(r.started_at) AS causal, e.text_hash
       FROM opportunity_embeddings e JOIN recommendation_runs r
         ON r.profile_id = ANY($2::varchar[])
       WHERE e.opportunity_id = $1 GROUP BY e.indexed_at, e.text_hash`,
      [opportunityId, profiles],
    );
    const expectedText = buildIndexText({
      ...fixture,
      contractingEntity: {
        name: fixture.entityName,
        taxId: fixture.entityTaxId,
      },
    });
    expect(indexedBeforeRuns.rows).toEqual([
      { causal: true, text_hash: computeIndexTextHash(expectedText) },
    ]);

    const firstFeed = await feed(0).expect(200);
    const first = firstFeed.body.items.find(
      (item: { opportunityId: string }) => item.opportunityId === opportunityId,
    );
    expect(first).toMatchObject({ opportunityId, matchTier: 1 });
    expect(firstFeed.body.lastRefreshedAt).toEqual(expect.any(String));
    expect(firstFeed.body.degraded).toBe(false);
    await feed(1)
      .expect(200)
      .expect(({ body }) => {
        expect(body.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ opportunityId, profileId: profiles[1] }),
          ]),
        );
      });

    await request(app.getHttpServer())
      .post(`/recommendations/${first.id}/feedback`)
      .set('Authorization', `Bearer ${tokens[0]}`)
      .send({ decision: 'Participate' })
      .expect(200);

    const identical = await sync.execute({ since: fixture.publishedAt });
    expect(identical).toMatchObject({ ok: true, value: { unchanged: 1 } });
    if (identical.ok) expect(identical.value.refreshTriggered).not.toBe(true);
    expect(await runCounts()).toEqual(afterCreate);

    fixture = { ...fixture, city: 'Envigado' };
    const nonMatchingChange = await sync.execute({
      since: fixture.publishedAt,
    });
    expect(nonMatchingChange).toMatchObject({
      ok: true,
      value: { updated: 1 },
    });
    if (nonMatchingChange.ok)
      expect(nonMatchingChange.value.refreshTriggered).not.toBe(true);
    expect(await runCounts()).toEqual(afterCreate);

    fixture = { ...fixture, status: 'Closed', isOpenForSubmission: false };
    failFollowingPage = true;
    const partial = await sync.execute({
      since: fixture.publishedAt,
      now: new Date(
        (fixture.closingDate ?? fixture.publishedAt).getTime() + 1000,
      ),
    });
    expect(partial.ok).toBe(false);
    await waitForRuns(afterCreate);
    await waitForIdleRefreshQueue();
    const afterClose = await runCounts();

    const closed = await feed(1).expect(200);
    expect(closed.body.items).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ opportunityId })]),
    );
    await feed(0, 0, 'participate')
      .expect(200)
      .expect(({ body }) => {
        expect(body.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: first.id,
              opportunityId,
              feedback: expect.objectContaining({ decision: 'Participate' }),
            }),
          ]),
        );
      });
    const watch = await pool.query(
      'SELECT 1 FROM watches WHERE profile_id = $1 AND opportunity_id = $2',
      [profiles[0], opportunityId],
    );
    expect(watch.rowCount).toBe(1);

    failFollowingPage = false;
    fixture = {
      ...fixture,
      status: 'Published',
      isOpenForSubmission: true,
      lastPublishedAt: new Date(fixture.lastPublishedAt.getTime() + 1000),
    };
    const add = jest
      .spyOn(Queue.prototype, 'add')
      .mockRejectedValueOnce(new Error('Synthetic Redis enqueue failure'));
    try {
      const reopened = await sync.execute({ since: fixture.publishedAt });
      expect(reopened).toMatchObject({ ok: true, value: { updated: 1 } });
      if (reopened.ok) expect(reopened.value.refreshTriggered).not.toBe(true);
      expect(add).toHaveBeenCalledWith(
        DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME,
        { kind: 'invalidation' },
        expect.any(Object),
      );
    } finally {
      add.mockRestore();
    }
    const saved = await pool.query<{ status: string; watermark: Date }>(
      `SELECT o.status, s.watermark FROM opportunities o
       JOIN sync_state s ON s.source = 'SECOP' WHERE o.id = $1`,
      [opportunityId],
    );
    expect(saved.rows[0]).toMatchObject({ status: 'Published' });
    expect(saved.rows[0].watermark.getTime()).toBeGreaterThanOrEqual(
      fixture.lastPublishedAt.getTime(),
    );
    expect(await runCounts()).toEqual(afterClose);
    await app.get(RefreshRecommendationsJob).recoverPendingInvalidation();
    await waitForRuns(afterClose);
    await feed(1)
      .expect(200)
      .expect(({ body }) => {
        expect(
          body.items.filter(
            (item: { opportunityId: string }) =>
              item.opportunityId === opportunityId,
          ),
        ).toHaveLength(1);
      });

    await waitForIdleRefreshQueue();
    const afterReopen = await runCounts();
    fixture = { ...fixture, department: null };
    const index = app.get<SearchIndexPort>(SEARCH_INDEX_PORT);
    const retrieve = index.retrieveCandidates.bind(index);
    let releaseRefresh = () => {};
    let refreshStarted = false;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const retrieveSpy = jest
      .spyOn(index, 'retrieveCandidates')
      .mockImplementationOnce(async (...args) => {
        refreshStarted = true;
        await refreshGate;
        return retrieve(...args);
      });
    try {
      await app.get(SchedulerAdapter).handleSyncOpportunities();
      await waitFor('refresh to reach retrieval', async () =>
        refreshStarted ? true : undefined,
      );
      fixture = {
        ...fixture,
        description: `${fixture.description} Sensores industriales.`,
      };
      const concurrent = await sync.execute({ since: fixture.publishedAt });
      expect(concurrent).toMatchObject({ ok: true, value: { updated: 1 } });
      expect(await runCounts()).toEqual(afterReopen);
    } finally {
      releaseRefresh();
      retrieveSpy.mockRestore();
    }
    await waitForRuns(afterReopen);
    await waitForIdleRefreshQueue();
    const afterScheduled = await runCounts();
    expect(afterScheduled).toEqual(afterReopen.map((count) => count + 1));
    await feed(1)
      .expect(200)
      .expect(({ body }) => {
        expect(body.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              opportunityId,
              matchTier: 2,
              missingCriteria: ['department'],
            }),
          ]),
        );
      });

    fixture = { ...fixture, department: 'Antioquia' };
    const admin = app.get(JwtService).sign({ sub: owners[0], role: 'admin' });
    const adminResponse = await request(app.getHttpServer())
      .post('/admin/sync')
      .set('Authorization', `Bearer ${admin}`)
      .send({ since: fixture.publishedAt.toISOString() })
      .expect(202);
    await waitFor('completed admin sync job', async () => {
      const adminJob = await adminQueue.getJob(adminResponse.body.jobId);
      return (await adminJob?.getState()) === 'completed' ? true : undefined;
    });
    await waitForRuns(afterScheduled);
    await waitForIdleRefreshQueue();
    expect(await runCounts()).toEqual(afterScheduled.map((count) => count + 1));
    await feed(1)
      .expect(200)
      .expect(({ body }) => {
        expect(body.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              opportunityId,
              matchTier: 1,
              missingCriteria: [],
            }),
          ]),
        );
      });

    const opportunityRepository = app.get<PostgresOpportunityRepository>(
      OPPORTUNITY_REPOSITORY_PORT,
    );
    const find = opportunityRepository.findByExternalIds.bind(
      opportunityRepository,
    );
    let releaseRead = () => {};
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let firstReadFinished = false;
    const read = jest
      .spyOn(opportunityRepository, 'findByExternalIds')
      .mockImplementationOnce(async (...args) => {
        const stored = await find(...args);
        firstReadFinished = true;
        await readGate;
        return stored;
      });
    const syncLock = jest.spyOn(opportunityRepository, 'withSyncLock');
    const beforeOverlap = await runCounts();
    const previous = fixture;
    fixture = { ...fixture, title: `${fixture.title} regional` };
    const firstSync = sync.execute({ since: fixture.publishedAt });
    let secondSync: ReturnType<SyncOpportunitiesUseCase['execute']> | undefined;
    try {
      await waitFor('first sync to load the prior row', async () =>
        firstReadFinished ? true : undefined,
      );
      fixture = { ...previous, city: 'Sabaneta' };
      secondSync = sync.execute({ since: fixture.publishedAt });
      await waitFor('second sync to attempt the shared lock', async () =>
        syncLock.mock.calls.length === 2 ? true : undefined,
      );
      expect(read).toHaveBeenCalledTimes(1);
      releaseRead();
      const results = await Promise.all([firstSync, secondSync]);
      for (const result of results) {
        expect(result).toMatchObject({
          ok: true,
          value: { updated: 1, refreshTriggered: true },
        });
      }
    } finally {
      releaseRead();
      await Promise.allSettled(
        secondSync ? [firstSync, secondSync] : [firstSync],
      );
      read.mockRestore();
      syncLock.mockRestore();
    }
    await waitForRuns(beforeOverlap);
    await waitForIdleRefreshQueue();
    const finalRow = await pool.query<{
      title: string;
      city: string;
      text_hash: string;
    }>(
      `SELECT o.title, o.city, e.text_hash FROM opportunities o
       JOIN opportunity_embeddings e ON e.opportunity_id = o.id WHERE o.id = $1`,
      [opportunityId],
    );
    expect(finalRow.rows).toEqual([
      {
        title: previous.title,
        city: 'Sabaneta',
        text_hash: computeIndexTextHash(
          buildIndexText({
            ...previous,
            contractingEntity: {
              name: previous.entityName,
              taxId: previous.entityTaxId,
            },
          }),
        ),
      },
    ]);

    const beforeExhaustion = await runCounts();
    const oldFailures = new Set(
      (await refreshQueue.getFailed(0, 500)).map((job) => job.id),
    );
    const persistenceFailure = jest
      .spyOn(repository, 'publishRefresh')
      .mockRejectedValue(new Error('Synthetic persistent publish failure'));
    fixture = { ...fixture, amount: 21_000_000 };
    const failedJob = await (async () => {
      try {
        await sync.execute({ since: fixture.publishedAt });
        return await waitFor(
          'the sync drain to exhaust BullMQ retries',
          async () =>
            (await refreshQueue.getFailed(0, 500)).find(
              (job) =>
                job.name === DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME &&
                !oldFailures.has(job.id) &&
                job.attemptsMade === 3,
            ),
        );
      } finally {
        persistenceFailure.mockRestore();
      }
    })();
    expect(failedJob.failedReason).toBe('Synthetic persistent publish failure');
    expect(await runCounts()).toEqual(beforeExhaustion);
    await failedJob.retry();
    await waitForRuns(beforeExhaustion);
    await waitForIdleRefreshQueue();
  }, 35_000);
});
