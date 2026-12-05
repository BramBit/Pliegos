import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getStorageToken, ThrottlerStorageService } from '@nestjs/throttler';
import { Pool, QueryResult } from 'pg';
import request from 'supertest';
import { ENV, loadEnv } from '../config/env';
import { DOCUMENT_DATASETS } from '../modules/opportunity/domain/ports/opportunity-document-source.port';
import { OpportunityRow } from '../modules/opportunity/infrastructure/adapters/persistence/postgres-opportunity.repository';
import { DATABASE_POOL } from '../modules/shared/infrastructure/persistence/database.tokens';
import { setupSwaggerAndScalar } from '../setup-swagger';

const id = 'legacy-opportunity';
const externalId = 'CO1.REQ.10316694';
const portfolio = 'CO1.BDOS.10083362';
const route = `/opportunities/${id}/documents`;
const fixture: OpportunityRow = {
  id,
  title: 'Opportunity fixture',
  description: '',
  contracting_entity_name: 'Test',
  contracting_entity_tax_id: '899999999',
  city: null,
  department: null,
  amount: 0,
  amount_known: true,
  currency: 'COP',
  contract_type: 'Test',
  procurement_modality: 'Test',
  is_competitive: true,
  category_code: null,
  published_at: new Date('2025-01-01Z'),
  last_published_at: null,
  closing_date: null,
  is_open_for_submission: true,
  status: 'Published',
  source_name: 'SECOP',
  source_external_id: externalId,
  source_human_reference: 'REFERENCE',
  source_original_url: 'https://community.secop.gov.co/',
  analysis: null,
  change_history: [],
};

function archivedRow(doc: string, name: string, contract?: string) {
  return {
    proceso: portfolio,
    id_documento: doc,
    nombre_archivo: name,
    n_mero_de_contrato: contract,
    extensi_n: 'PDF',
    fecha_carga: '2026-03-10T19:00:00.000',
    tamanno_archivo: '200',
    url_descarga_documento: {
      url: `https://community.secop.gov.co/Public/Archive/RetrieveFile/Index?DocumentId=${doc}`,
    },
  };
}

describe('Opportunity documentary index (HTTP and adapters)', () => {
  let app: INestApplication;
  let token: string;
  let fetchMock: jest.SpyInstance<
    ReturnType<typeof fetch>,
    Parameters<typeof fetch>
  >;
  const pool = new Pool({
    connectionString: 'postgres://unused:unused@127.0.0.1:1/unused',
  });
  const query = jest
    .spyOn(pool, 'query')
    .mockImplementation(
      async (
        sql: unknown,
        params?: unknown,
      ): Promise<QueryResult<OpportunityRow>> => {
        expect(sql).toBe('SELECT * FROM opportunities WHERE id = $1');
        const rows =
          JSON.stringify(params) === JSON.stringify([id]) ? [fixture] : [];
        return {
          rows,
          rowCount: rows.length,
          command: 'SELECT',
          fields: [],
          oid: 0,
        };
      },
    );
  const queue = {
    add: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
  };

  function serve({
    processes = [{ id_del_proceso: externalId, id_del_portafolio: portfolio }],
    archives = {},
  }: {
    processes?: unknown;
    archives?: Record<string, unknown>;
  } = {}) {
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://www.datos.gov.co');
      const dataset =
        url.pathname.split('/').at(-1)?.replace('.json', '') ?? '';
      if (dataset === 'p6dx-8zbt') {
        expect(url.searchParams.get('$where')).toBe(
          `id_del_proceso = '${externalId}' AND id_del_portafolio LIKE 'CO1.BDOS.%'`,
        );
        return processes instanceof Response
          ? processes
          : Response.json(processes);
      }
      expect(DOCUMENT_DATASETS).toContain(dataset);
      expect(url.searchParams.get('$where')).toBe(`proceso = '${portfolio}'`);
      const rows = archives[dataset] ?? [];
      if (Array.isArray(rows)) {
        const offset = Number(url.searchParams.get('$offset'));
        const limit = Number(url.searchParams.get('$limit'));
        return Response.json(rows.slice(offset, offset + limit));
      }
      return rows instanceof Response ? rows.clone() : Response.json(rows);
    });
  }

  beforeAll(async () => {
    const previousRole = process.env.ROLE;
    process.env.ROLE = 'api';
    let AppModule: typeof import('../app.module').AppModule;
    try {
      ({ AppModule } = await import('../app.module'));
    } finally {
      if (previousRole === undefined) delete process.env.ROLE;
      else process.env.ROLE = previousRole;
    }
    fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected HTTP request'));
    const env = loadEnv({
      NODE_ENV: 'test',
      ROLE: 'api',
      DATABASE_URL: 'postgres://unused:unused@127.0.0.1:1/unused',
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: '1',
      OLLAMA_BASE_URL: 'http://127.0.0.1:1',
      OLLAMA_EMBED_MODEL: 'test',
      OLLAMA_CHAT_MODEL: 'test',
      SYNC_OPPORTUNITIES_CRON: '0 0 * * *',
      REVIEW_FOLLOW_UP_CRON: '0 0 * * *',
      JWT_SECRET: 'document-index-test-secret-32-characters',
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DATABASE_POOL)
      .useValue(pool)
      .overrideProvider(getQueueToken('opportunity-analysis'))
      .useValue(queue)
      .overrideProvider(getQueueToken('refresh-recommendations'))
      .useValue(queue)
      .overrideProvider(getQueueToken('admin-tasks'))
      .useValue(queue)
      .compile();
    app = module.createNestApplication({ logger: false });
    setupSwaggerAndScalar(app);
    await app.init();
    token = app.get(JwtService).sign({ sub: 'fixture-user', role: 'user' });
  });

  beforeEach(() => {
    fetchMock.mockClear();
    query.mockClear();
    queue.add.mockClear();
    serve();
  });

  afterAll(async () => {
    await app?.close();
    fetchMock?.mockRestore();
  });

  it('rejects missing, invalid and expired JWT before reaching the repository or Socrata', async () => {
    await request(app.getHttpServer()).get(route).expect(401);
    await request(app.getHttpServer())
      .get(route)
      .set('Authorization', 'Bearer invalid')
      .expect(401);
    const expired = app
      .get(JwtService)
      .sign({ sub: 'fixture-user', role: 'user' }, { expiresIn: -1 });
    await request(app.getHttpServer())
      .get(route)
      .set('Authorization', `Bearer ${expired}`)
      .expect(401);
    expect(query).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enforces and reports the existing API rate limit before the lookup', async () => {
    const storage = app.get<ThrottlerStorageService>(getStorageToken());
    const hit = jest.spyOn(storage, 'increment').mockResolvedValueOnce({
      totalHits: 121,
      timeToExpire: 60,
      isBlocked: true,
      timeToBlockExpire: 60,
    });
    try {
      const response = await request(app.getHttpServer())
        .get(route)
        .set('Authorization', `Bearer ${token}`)
        .expect(429);
      expect(response.body).toMatchObject({
        statusCode: 429,
        requestId: expect.any(String),
      });
      expect(query).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      hit.mockRestore();
    }
  });

  it('rejects invalid input and returns the established error envelope for a missing opportunity', async () => {
    for (const invalid of [
      route + '?page=0',
      route + '?pageSize=101',
      route + '?page=1&page=2',
      route + '?url=https://example.com',
      '/opportunities/%20/documents',
    ]) {
      await request(app.getHttpServer())
        .get(invalid)
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
    }
    expect(query).not.toHaveBeenCalled();
    const response = await request(app.getHttpServer())
      .get('/opportunities/missing/documents')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Request-Id', 'docs-test-404')
      .expect(404);
    expect(response.body).toMatchObject({
      error: 'OpportunityNotFoundError',
      requestId: 'docs-test-404',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads the previously persisted opportunity and combines all partitions before pagination', async () => {
    serve({
      archives: {
        'h4m3-b4e2': [
          archivedRow('1001', 'Proyecto de pliego.pdf', 'CO1.PCCNTR.1'),
        ],
        'dmgg-8hin': [
          archivedRow('1001', 'Proyecto de pliego.pdf', 'CO1.PCCNTR.2'),
          archivedRow('1001', 'Proyecto de pliego.pdf', 'CO1.PCCNTR.2'),
          archivedRow('1001', 'Proyecto de pliego.pdf'),
          archivedRow('1002', 'Pliego de condiciones definitivo.pdf'),
          archivedRow('1003', 'Adenda.pdf'),
        ],
      },
    });
    const first = await request(app.getHttpServer())
      .get(route + '?pageSize=2')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const second = await request(app.getHttpServer())
      .get(route + '?page=2&pageSize=2')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(first.body).toMatchObject({
      opportunityId: id,
      portfolioId: portfolio,
      page: 1,
      pageSize: 2,
      total: 3,
      coverage: {
        status: 'complete',
        sources: DOCUMENT_DATASETS.map((sourceDataset) => ({
          sourceDataset,
          status: 'complete',
        })),
      },
      items: [
        {
          officialDocumentId: '1001',
          opportunityId: id,
          portfolioId: portfolio,
          extension: 'pdf',
          uploadedAt: '2026-03-10T19:00:00.000',
          declaredSizeBytes: 200,
          officialUrl:
            'https://community.secop.gov.co/Public/Archive/RetrieveFile/Index?DocumentId=1001',
          inferredType: 'draft_specifications',
          availability: 'indexed_unverified',
          contractIds: ['CO1.PCCNTR.1', 'CO1.PCCNTR.2'],
          associations: [
            { sourceDataset: 'dmgg-8hin', contractId: null },
            { sourceDataset: 'dmgg-8hin', contractId: 'CO1.PCCNTR.2' },
            { sourceDataset: 'h4m3-b4e2', contractId: 'CO1.PCCNTR.1' },
          ],
        },
        { officialDocumentId: '1002', inferredType: 'final_specifications' },
      ],
    });
    expect(second.body).toMatchObject({
      page: 2,
      total: 3,
      items: [{ officialDocumentId: '1003', inferredType: 'amendment' }],
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(14);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('distinguishes empty, unresolved and partially successful replies', async () => {
    const empty = await request(app.getHttpServer())
      .get(route)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(empty.body).toMatchObject({
      total: 0,
      items: [],
      coverage: { status: 'complete' },
    });
    serve({ processes: [] });
    const unresolved = await request(app.getHttpServer())
      .get(route)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(unresolved.body).toMatchObject({
      portfolioId: null,
      coverage: {
        status: 'portfolio_unresolved',
        portfolioReason: 'not_found',
        sources: [],
      },
    });
    serve({
      archives: {
        'h4m3-b4e2': [archivedRow('1001', 'Estudios previos.pdf')],
        'dmgg-8hin': new Response(null, { status: 503 }),
      },
    });
    const partial = await request(app.getHttpServer())
      .get(route)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(partial.body).toMatchObject({
      total: 1,
      coverage: { status: 'partial' },
    });
    expect(partial.body.coverage.sources).toContainEqual({
      sourceDataset: 'dmgg-8hin',
      status: 'failed',
      reason: 'unavailable',
    });
  });

  it('maps upstream outage, malformed responses and timeout to safe errors', async () => {
    serve({
      archives: Object.fromEntries(
        DOCUMENT_DATASETS.map((dataset) => [
          dataset,
          new Response(null, { status: 503 }),
        ]),
      ),
    });
    const down = await request(app.getHttpServer())
      .get(route)
      .set('Authorization', `Bearer ${token}`)
      .expect(502);
    expect(down.body).toMatchObject({
      error: 'DocumentSourceUnavailable',
      details: { reason: 'unavailable', sources: expect.any(Array) },
    });
    serve({
      archives: Object.fromEntries(
        DOCUMENT_DATASETS.map((dataset, index) => [
          dataset,
          index === 0
            ? { invalid: 'upstream data' }
            : new Response(null, { status: 429 }),
        ]),
      ),
    });
    const mixed = await request(app.getHttpServer())
      .get(route)
      .set('Authorization', `Bearer ${token}`)
      .expect(502);
    expect(mixed.body).toMatchObject({
      error: 'DocumentSourcesFailed',
      details: { reason: 'mixed_failures', sources: expect.any(Array) },
    });
    serve({ processes: { invalid: 'upstream data' } });
    const invalid = await request(app.getHttpServer())
      .get(route)
      .set('Authorization', `Bearer ${token}`)
      .expect(502);
    expect(invalid.body).toMatchObject({
      error: 'DocumentSourceInvalidResponse',
      details: { reason: 'invalid_response' },
    });

    const deadline = AbortSignal.abort();
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(deadline);
    fetchMock.mockImplementation(async (_input, options) => {
      options?.signal?.throwIfAborted();
      return Response.json([]);
    });
    try {
      const timedOut = await request(app.getHttpServer())
        .get(route)
        .set('Authorization', `Bearer ${token}`)
        .expect(504);
      expect(timedOut.body).toMatchObject({
        error: 'DocumentSourceTimeout',
        details: { reason: 'timeout' },
      });
      expect(fetchMock.mock.lastCall?.[1]?.signal).toBe(deadline);
    } finally {
      timeout.mockRestore();
    }
  });

  it('reports the partition row cap and keeps response pagination independent', async () => {
    serve({
      archives: {
        'dmgg-8hin': Array.from({ length: 2001 }, (_, index) =>
          archivedRow(String(10000 + index), 'Índice documental.pdf'),
        ),
      },
    });
    const response = await request(app.getHttpServer())
      .get(route + '?page=2&pageSize=1')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(response.body).toMatchObject({
      total: 2000,
      page: 2,
      pageSize: 1,
      coverage: { status: 'partial' },
      items: [{ officialDocumentId: '10001' }],
    });
    expect(response.body.coverage.sources).toContainEqual({
      sourceDataset: 'dmgg-8hin',
      status: 'partial',
      reason: 'row_limit',
    });
    expect(fetchMock).toHaveBeenCalledTimes(15);
  });

  it('publishes the documented secured route alongside the existing detail operation', async () => {
    const response = await request(app.getHttpServer())
      .get('/api-json')
      .expect(200);
    expect(response.body.paths['/opportunities/{id}'].get).toBeDefined();
    const operation =
      response.body.paths['/opportunities/{opportunityId}/documents'].get;
    expect(operation.security).toEqual([{ bearer: [] }]);
    expect(Object.keys(operation.responses)).toEqual([
      '200',
      '400',
      '401',
      '404',
      '429',
      '502',
      '504',
    ]);
    expect(
      response.body.components.schemas.OpportunityDocumentsPageDto.properties
        .coverage,
    ).toBeDefined();
    const published = JSON.parse(
      readFileSync(resolve(__dirname, '../../openapi.json'), 'utf8'),
    );
    expect(operation).toEqual(
      published.paths['/opportunities/{opportunityId}/documents'].get,
    );
    for (const schema of [
      'DocumentAssociationDto',
      'OpportunityDocumentDto',
      'DocumentDatasetCoverageDto',
      'DocumentCoverageDto',
      'OpportunityDocumentsPageDto',
    ]) {
      expect(response.body.components.schemas[schema]).toEqual(
        published.components.schemas[schema],
      );
    }
  });
});
