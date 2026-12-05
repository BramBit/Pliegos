import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import { Global, INestApplication, Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getStorageToken, ThrottlerStorageService } from '@nestjs/throttler';
import { Pool } from 'pg';
import request from 'supertest';
import { ENV, loadEnv } from '../config/env';
import { ProcessOpportunityDocument } from '../modules/opportunity/application/use-cases/document-upload.use-cases';
import {
  DOCUMENT_UPLOAD_REPOSITORY,
  DocumentUploadRepository,
  PDF_EXTRACTOR,
  PdfExtractor,
  PdfPage,
} from '../modules/opportunity/domain/ports/document-upload.port';
import {
  DOCUMENT_DATASETS,
  OPPORTUNITY_DOCUMENT_SOURCE_PORT,
} from '../modules/opportunity/domain/ports/opportunity-document-source.port';
import { SecopDocumentIndexAdapter } from '../modules/opportunity/infrastructure/adapters/secop/secop-document-index.adapter';
import { asOpportunityId } from '../modules/shared/domain/typed-id';
import { DATABASE_POOL } from '../modules/shared/infrastructure/persistence/database.tokens';
import { migrateTestDatabase } from '../modules/shared/testing/migrate-test-database';
import { seedOpportunity } from '../modules/shared/testing/seed';
import { requireTestDatabaseUrl } from '../modules/shared/testing/test-database-url';
import { setupSwaggerAndScalar } from '../setup-swagger';
import { documentUploadPdf } from './fixtures/document-upload-pdf';

const ownerId = 'be070000-0000-4000-a000-000000000001';
const otherOwnerId = 'be070000-0000-4000-a000-000000000002';
const opportunityId = 'CO1.REQ.7070001';
const otherOpportunityId = 'CO1.REQ.7070002';
const portfolioId = 'CO1.BDOS.707001';
const otherPortfolioId = 'CO1.BDOS.707002';
const route = `/opportunities/${opportunityId}/document-uploads`;
const otherRoute = `/opportunities/${otherOpportunityId}/document-uploads`;
const pdf = documentUploadPdf(['First page', null, 'Third page']);
const scan = documentUploadPdf([null]);
const corrupt = Buffer.from('%PDF-1.4\nnot a document\n%%EOF\n');
const sha256 = createHash('sha256').update(pdf).digest('hex');
const version = 'fixture 1.0';
const pages: PdfPage[] = [
  {
    pageNumber: 1,
    text: 'First page',
    extractionMethod: 'digital',
    status: 'extracted',
    error: null,
  },
  {
    pageNumber: 3,
    text: 'Third page',
    extractionMethod: 'digital',
    status: 'extracted',
    error: null,
  },
];
const errorLogger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

@Global()
@Module({
  providers: [{ provide: 'EXCEPTION_FILTER_LOGGER', useValue: errorLogger }],
  exports: ['EXCEPTION_FILTER_LOGGER'],
})
class TestExceptionLoggerModule {}

describe('Opportunity manual uploads (HTTP, worker use case and PostgreSQL)', () => {
  let app: INestApplication;
  let AppModule: typeof import('../app.module').AppModule;
  let pool: Pool;
  let ownerToken: string;
  let otherToken: string;
  let repository: DocumentUploadRepository;
  const fetchMock = jest.fn<
    ReturnType<typeof fetch>,
    Parameters<typeof fetch>
  >();
  const extractor: jest.Mocked<PdfExtractor> = {
    inspect: jest.fn(),
    extract: jest.fn(),
  };

  async function startApi() {
    const testDbUrl = requireTestDatabaseUrl();
    const appPool = new Pool({ connectionString: testDbUrl });
    const env = loadEnv({
      NODE_ENV: 'test',
      ROLE: 'api',
      DATABASE_URL: testDbUrl,
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: '1',
      OLLAMA_BASE_URL: 'http://127.0.0.1:1',
      OLLAMA_EMBED_MODEL: 'test',
      OLLAMA_CHAT_MODEL: 'test',
      SYNC_OPPORTUNITIES_CRON: '0 0 * * *',
      REVIEW_FOLLOW_UP_CRON: '0 0 * * *',
      JWT_SECRET: 'document-upload-test-secret-32-characters',
      DOCUMENT_PDF_MAX_BYTES: '4096',
    });
    const queue = {
      add: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const module = await Test.createTestingModule({
      imports: [AppModule, TestExceptionLoggerModule],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DATABASE_POOL)
      .useValue(appPool)
      .overrideProvider(PDF_EXTRACTOR)
      .useValue(extractor)
      .overrideProvider(OPPORTUNITY_DOCUMENT_SOURCE_PORT)
      .useValue(new SecopDocumentIndexAdapter(undefined, fetchMock))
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
    repository = app.get(DOCUMENT_UPLOAD_REPOSITORY);
    const jwt = app.get(JwtService);
    ownerToken = jwt.sign({ sub: ownerId, role: 'user' });
    otherToken = jwt.sign({ sub: otherOwnerId, role: 'admin' });
  }

  function send(
    content = pdf,
    destination = route,
    token = ownerToken,
    filename = 'specifications.pdf',
    contentType = 'application/pdf',
  ) {
    return request(app.getHttpServer())
      .post(destination)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', content, { filename, contentType });
  }

  function read(fileId: string, destination = route, token = ownerToken) {
    return request(app.getHttpServer())
      .get(`${destination}/${fileId}`)
      .set('Authorization', `Bearer ${token}`);
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: requireTestDatabaseUrl() });
    await migrateTestDatabase(pool);
    await seedOpportunity(pool, opportunityId);
    await seedOpportunity(pool, otherOpportunityId);
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role)
       VALUES ($1, 'owner.be07@example.test', 'fixture', 'user'),
              ($2, 'admin.be07@example.test', 'fixture', 'admin')
       ON CONFLICT (id) DO NOTHING`,
      [ownerId, otherOwnerId],
    );
    const previousRole = process.env.ROLE;
    process.env.ROLE = 'api';
    try {
      ({ AppModule } = await import('../app.module'));
    } finally {
      if (previousRole === undefined) delete process.env.ROLE;
      else process.env.ROLE = previousRole;
    }
    await startApi();
  });

  beforeEach(async () => {
    app.get<ThrottlerStorageService>(getStorageToken()).onApplicationShutdown();
    await pool.query(
      'DELETE FROM opportunity_document_uploads WHERE owner_id IN ($1, $2)',
      [ownerId, otherOwnerId],
    );
    jest.clearAllMocks();
    extractor.inspect.mockImplementation(async (content) =>
      Buffer.from(content).equals(corrupt)
        ? { ok: false, error: 'malformed_pdf', version }
        : {
            ok: true,
            version,
            pageCount: Buffer.from(content).equals(scan) ? 1 : 3,
          },
    );
    extractor.extract.mockImplementation(async (content) =>
      Buffer.from(content).equals(scan)
        ? {
            ok: true,
            version,
            pageCount: 1,
            pages: [],
            limitations: ['no_text_layer'],
          }
        : { ok: true, version, pageCount: 3, pages, limitations: [] },
    );
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://www.datos.gov.co');
      const dataset = url.pathname.split('/').at(-1)?.replace('.json', '');
      const filter = url.searchParams.get('$where');
      if (dataset === 'p6dx-8zbt') {
        const externalId = filter?.includes(otherOpportunityId)
          ? otherOpportunityId
          : opportunityId;
        return Response.json([
          {
            id_del_proceso: externalId,
            id_del_portafolio:
              externalId === otherOpportunityId
                ? otherPortfolioId
                : portfolioId,
          },
        ]);
      }
      expect(DOCUMENT_DATASETS).toContain(dataset);
      const otherPortfolio = filter?.includes(otherPortfolioId);
      expect(filter).toContain(otherPortfolio ? otherPortfolioId : portfolioId);
      return Response.json(
        dataset === DOCUMENT_DATASETS[0]
          ? [
              {
                proceso: otherPortfolio ? otherPortfolioId : portfolioId,
                id_documento: otherPortfolio ? '7702' : '7701',
                nombre_archivo: 'Documento oficial con otros bytes.pdf',
              },
            ]
          : [],
      );
    });
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await app?.close();
    if (pool) {
      try {
        await pool.query('DELETE FROM users WHERE id IN ($1, $2)', [
          ownerId,
          otherOwnerId,
        ]);
        await pool.query('DELETE FROM opportunities WHERE id IN ($1, $2)', [
          opportunityId,
          otherOpportunityId,
        ]);
      } finally {
        await pool.end();
      }
    }
  });

  it('requires a valid JWT for upload and lookup before processing input', async () => {
    const unknownId = 'be070000-0000-4000-a000-000000000009';
    const expired = app
      .get(JwtService)
      .sign({ sub: ownerId, role: 'user' }, { expiresIn: -1 });
    await request(app.getHttpServer())
      .post(route)
      .attach('file', pdf, 'test.pdf')
      .expect(401);
    await request(app.getHttpServer()).get(`${route}/${unknownId}`).expect(401);
    for (const token of ['invalid-token', expired]) {
      await send(pdf, route, token).expect(401);
      await read(unknownId, route, token).expect(401);
    }
    expect(extractor.inspect).not.toHaveBeenCalled();
  });

  it('returns an ErrorEnvelope for nonexistent opportunities and rejects client ownership fields', async () => {
    const response = await send(
      pdf,
      '/opportunities/be07-missing/document-uploads',
    )
      .set('X-Request-Id', 'be07-missing-opportunity')
      .expect(404);
    expect(response.body).toMatchObject({
      statusCode: 404,
      error: expect.any(String),
      message: expect.any(String),
      requestId: 'be07-missing-opportunity',
    });
    await send().field('ownerId', otherOwnerId).expect(400);
    await send().field('storageKey', '/private/client-path').expect(400);
    expect(extractor.inspect).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('isolates identical stored bytes by owner and opportunity even for admins', async () => {
    const upload = await send().expect(202);
    expect(upload.body).toMatchObject({
      fileId: expect.any(String),
      opportunityId,
      source: 'manual_upload',
      fileName: 'specifications.pdf',
      sizeBytes: pdf.length,
      sha256,
      status: 'pending',
      officialDocumentId: null,
      associationStatus: 'none',
    });
    const ownerView = await read(upload.body.fileId).expect(200);
    expect(ownerView.body).toMatchObject(upload.body);
    expect(ownerView.body).not.toHaveProperty('storageKey');
    expect(ownerView.body).not.toHaveProperty('fileContent');
    await read(upload.body.fileId, route, otherToken).expect(404);
    await read(upload.body.fileId, otherRoute).expect(404);
    const secondOwner = await send(pdf, route, otherToken).expect(202);
    const secondOpportunity = await send(pdf, otherRoute).expect(202);
    expect(
      new Set([
        upload.body.fileId,
        secondOwner.body.fileId,
        secondOpportunity.body.fileId,
      ]).size,
    ).toBe(3);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates official membership against the exact portfolio without certifying matching bytes', async () => {
    await send().field('officialDocumentId', '7702').expect(422);
    const attached = await send()
      .field('officialDocumentId', '7701')
      .expect(202);
    expect(attached.body).toMatchObject({
      officialDocumentId: '7701',
      validatedPortfolioId: portfolioId,
      associationStatus: 'index_validated',
      associationValidatedAt: expect.any(String),
      contentMatch: 'unverified',
      sha256,
    });
    await send(pdf, otherRoute).field('officialDocumentId', '7701').expect(422);
    await send(pdf, otherRoute).field('officialDocumentId', '7702').expect(202);
  });

  it('reports incomplete SECOP verification without persisting an official association', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/p6dx-8zbt.json')) {
        return Response.json([
          { id_del_proceso: opportunityId, id_del_portafolio: portfolioId },
        ]);
      }
      return new Response(null, { status: 503 });
    });
    await send().field('officialDocumentId', '7701').expect(503);
    await send()
      .expect(202)
      .expect(({ body }) => {
        expect(body.officialDocumentId).toBeNull();
      });
  });

  it('rejects unsupported types, empty, corrupt, oversized or missing files', async () => {
    await send(pdf, route, ownerToken, 'fake.txt').expect(415);
    await send(pdf, route, ownerToken, 'fake.pdf', 'text/plain').expect(415);
    await send(Buffer.alloc(0)).expect(422);
    await send(corrupt).expect(422);
    await send(Buffer.alloc(4097)).expect(413);
    await request(app.getHttpServer())
      .post(route)
      .set('Authorization', `Bearer ${ownerToken}`)
      .field('officialDocumentId', '7701')
      .expect(400);
    expect(extractor.inspect).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    const exactSize = Buffer.concat([
      pdf,
      Buffer.alloc(4096 - pdf.length, ' '),
    ]);
    await send(exactSize).expect(202);
  });

  it('deduplicates concurrent submits and preserves the pending record across a fresh API pool', async () => {
    const results = await Promise.all([
      send().expect(202),
      send().expect(202),
      send().expect(202),
    ]);
    const fileId = results[0].body.fileId;
    expect(results.map((result) => result.body.fileId)).toEqual([
      fileId,
      fileId,
      fileId,
    ]);
    const rows = await pool.query<{ file_content: Buffer }>(
      'SELECT file_content FROM opportunity_document_uploads WHERE owner_id = $1 AND opportunity_id = $2 AND sha256 = $3',
      [ownerId, opportunityId, sha256],
    );
    expect(rows.rows).toEqual([{ file_content: pdf }]);

    await app.close();
    await startApi();
    await read(fileId)
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('pending');
      });
    await send()
      .expect(202)
      .expect(({ body }) => {
        expect(body.fileId).toBe(fileId);
      });
  });

  it('claims work once, preserves page numbers with gaps, and replays terminal reads idempotently', async () => {
    const { body: upload } = await send().expect(202);
    const worker = new ProcessOpportunityDocument(
      repository,
      extractor,
      60_000,
    );
    const claimed = await Promise.all([worker.execute(), worker.execute()]);
    expect(claimed.sort()).toEqual([false, true]);
    expect(extractor.extract).toHaveBeenCalledTimes(1);
    expect(Buffer.from(extractor.extract.mock.calls[0][0])).toEqual(pdf);
    const { body: extracted } = await read(upload.fileId).expect(200);
    expect(extracted).toMatchObject({
      status: 'extracted',
      pages: pages.map((page) => ({ ...page, fileId: upload.fileId })),
      extractorVersion: version,
      processedAt: expect.any(String),
      pageCount: 3,
      sha256,
    });
    await send()
      .expect(202)
      .expect(({ body }) => {
        expect(body.fileId).toBe(upload.fileId);
        expect(body.status).toBe('extracted');
      });
    expect(await worker.execute()).toBe(false);
    expect(extractor.extract).toHaveBeenCalledTimes(1);
  });

  it('records a scan without text and an extractor timeout as distinct terminal results', async () => {
    const { body: image } = await send(scan).expect(202);
    const worker = new ProcessOpportunityDocument(
      repository,
      extractor,
      60_000,
    );
    expect(await worker.execute()).toBe(true);
    await read(image.fileId)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          status: 'no_extractable_text',
          pageCount: 1,
          pages: [],
          error: null,
          limitations: ['no_text_layer'],
        });
      });
    extractor.extract.mockResolvedValueOnce({
      ok: false,
      version,
      error: 'extractor_timeout',
    });
    const { body: timedOut } = await send().expect(202);
    expect(await worker.execute()).toBe(true);
    await read(timedOut.fileId)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          status: 'failed',
          pages: [],
          error: 'extractor_timeout',
        });
      });
  });

  it('keeps a recoverable extractor failure pending and retries after backoff', async () => {
    const { body } = await send().expect(202);
    extractor.extract.mockResolvedValueOnce({
      ok: false,
      version: null,
      error: 'infrastructure_unavailable',
    });
    const worker = new ProcessOpportunityDocument(
      repository,
      extractor,
      60_000,
    );
    expect(await worker.execute()).toBe(true);
    await read(body.fileId)
      .expect(200)
      .expect((response) => {
        expect(response.body.status).toBe('pending');
        expect(response.body.processedAt).toBeNull();
      });
    expect(await worker.execute()).toBe(false);
    await pool.query(
      "UPDATE opportunity_document_uploads SET available_at = now() - interval '1 second' WHERE file_id = $1",
      [body.fileId],
    );
    expect(await worker.execute()).toBe(true);
    await read(body.fileId)
      .expect(200)
      .expect((response) => {
        expect(response.body.status).toBe('extracted');
        expect(response.body.error).toBeNull();
      });
  });

  it('stores partial extraction without losing valid text or per-page errors', async () => {
    const { body: upload } = await send().expect(202);
    const partial: PdfPage[] = [
      pages[0],
      {
        pageNumber: 2,
        text: '',
        extractionMethod: 'ocr',
        status: 'failed',
        error: 'extractor_timeout',
      },
      pages[1],
    ];
    extractor.extract.mockResolvedValueOnce({
      ok: true,
      version,
      pageCount: 3,
      pages: partial,
      limitations: ['incomplete_page_coverage'],
    });
    const worker = new ProcessOpportunityDocument(
      repository,
      extractor,
      60_000,
    );
    expect(await worker.execute()).toBe(true);
    expect(await worker.execute()).toBe(false);
    const { body } = await read(upload.fileId).expect(200);
    expect(body).toMatchObject({
      status: 'partially_extracted',
      error: 'extractor_timeout',
      limitations: ['incomplete_page_coverage'],
      pages: partial.map((page) => ({ ...page, fileId: upload.fileId })),
    });
  });

  it('reports controlled persistence errors without leaking details to HTTP or error logs', async () => {
    const internal = 'be07-sensitive-internal-storage-reference';
    jest.spyOn(repository, 'insert').mockRejectedValueOnce(new Error(internal));
    const failed = await send().expect(503);
    expect(failed.body).toMatchObject({
      statusCode: 503,
      requestId: expect.any(String),
    });
    expect(failed.text).not.toContain(internal);
    const upload = await send().expect(202);
    jest
      .spyOn(repository, 'findOwned')
      .mockRejectedValueOnce(new Error(internal));
    const lookup = await read(upload.body.fileId).expect(503);
    expect(lookup.text).not.toContain(internal);
    expect(errorLogger.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(errorLogger.error.mock.calls)).not.toContain(
      internal,
    );
  });

  it('recovers an interrupted lease without allowing the stale worker to overwrite results', async () => {
    const { body: upload } = await send().expect(202);
    const stale = await repository.claim(60_000);
    if (!stale) throw new Error('Expected a claim');
    await read(upload.fileId)
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('processing');
      });
    await pool.query(
      "UPDATE opportunity_document_uploads SET available_at = now() - interval '1 second' WHERE file_id = $1",
      [upload.fileId],
    );
    const worker = new ProcessOpportunityDocument(
      repository,
      extractor,
      60_000,
    );
    expect(await worker.execute()).toBe(true);
    await repository.finish(stale, {
      ok: false,
      version,
      error: 'malformed_pdf',
    });
    await read(upload.fileId)
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('extracted');
        expect(body.error).toBeNull();
      });
    const owned = await repository.findOwned(
      { ownerId, opportunityId: asOpportunityId(opportunityId) },
      stale.fileId,
    );
    expect(owned?.pages).toEqual(pages);
  });

  it('bounds blocked opportunity and document reads and recovers after both locks are released', async () => {
    const stored = await send().expect(202);
    const lock = await pool.connect();
    try {
      await lock.query('BEGIN');
      await lock.query(
        'LOCK TABLE opportunities, opportunity_document_uploads IN ACCESS EXCLUSIVE MODE',
      );
      await Promise.all([
        read(stored.body.fileId).expect(503),
        send().expect(503),
      ]);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    await read(stored.body.fileId).expect(200);
    await send().expect(202);
  }, 12_000);

  it('publishes bearer authentication and multipart upload in the checked-in OpenAPI', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/api-json')
      .expect(200);
    const published = JSON.parse(
      readFileSync(resolve(__dirname, '../../openapi.json'), 'utf8'),
    );
    const collectionPath = '/opportunities/{opportunityId}/document-uploads';
    const detailPath = `${collectionPath}/{fileId}`;
    const post = body.paths[collectionPath].post;
    expect(post.security).toEqual([{ bearer: [] }]);
    expect(
      post.requestBody.content['multipart/form-data'].schema.properties.file,
    ).toEqual({ type: 'string', format: 'binary' });
    expect(post.responses['202']).toBeDefined();
    expect(post).toEqual(published.paths[collectionPath].post);
    const get = body.paths[detailPath].get;
    expect(get.security).toEqual([{ bearer: [] }]);
    expect(get.responses['200']).toBeDefined();
    expect(get).toEqual(published.paths[detailPath].get);
  });
});
