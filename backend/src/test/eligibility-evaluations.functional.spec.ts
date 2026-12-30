import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { AuthGuard } from '../modules/auth/infrastructure/security/auth.guard';
import { EvaluateParticipationRequirement } from '../modules/opportunity/application/use-cases/evaluate-participation-requirement.use-case';
import { PostgresEligibilityRepository } from '../modules/opportunity/infrastructure/adapters/persistence/postgres-eligibility.repository';
import { EligibilityEvaluationsController } from '../modules/opportunity/infrastructure/controllers/eligibility-evaluations.controller';
import { GlobalExceptionFilter } from '../modules/shared/infrastructure/http/global-exception.filter';
import { migrateTestDatabase } from '../modules/shared/testing/migrate-test-database';
import { seedOpportunity, seedProfile } from '../modules/shared/testing/seed';
import { requireTestDatabaseUrl } from '../modules/shared/testing/test-database-url';
import { setupSwaggerAndScalar } from '../setup-swagger';
import { documentUploadPdf } from './fixtures/document-upload-pdf';

const owner = 'be080000-0000-4000-a000-000000000001';
const outsider = 'be080000-0000-4000-a000-000000000002';
const profile = 'be080000-0000-4000-a000-000000000011';
const outsiderProfile = 'be080000-0000-4000-a000-000000000012';
const requirementId = 'be080000-0000-4000-a000-000000000021';
const ruleFile = 'be080000-0000-4000-a000-000000000031';
const factFile = 'be080000-0000-4000-a000-000000000032';
const foreignFile = 'be080000-0000-4000-a000-000000000033';
const opportunity = 'CO1.REQ.8080001';
const unrelatedOpportunity = 'CO1.REQ.8080002';
const route = `/profiles/${profile}/opportunities/${opportunity}/eligibility-evaluations`;
const fixtureDate = '2026-12-01';
const payload = {
  requirementId,
  referenceDate: fixtureDate,
  applicantKind: 'individual_colombian_company',
};
const secret = 'synthetic-eligibility-test-secret-with-32-characters';

// Superfinanciera 899368097, pp. 45–46. The uploaded fixture is a synthetic PDF,
// not a copy of the official original, and carries no official index association.
const periodQuote = 'último año fiscal que se refleje en el RUP';
const clause = 'mayor o igual a 1,00';
const exception =
  'Cuando el pasivo corriente sea cero (0), los proponentes cumplirán con el indicador.';
const factQuote = 'RUP sintético de la empresa de prueba';
const supersession = 'La revisión sintética r2 sustituye a r1.';
const ruleText = [periodQuote, clause, exception, supersession].join('\n');
const extractorVersion = 'fixture:pdf-v1';

describe('Private eligibility evaluations (HTTP and PostgreSQL)', () => {
  let db: Pool;
  let app: INestApplication;
  let ownerToken: string;
  let outsiderToken: string;

  async function insertUpload(fileId: string, ownerId: string, text: string) {
    const bytes = documentUploadPdf([text.replace(/[^\x20-\x7e]/g, '?')]);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const pages = [
      {
        pageNumber: 1,
        text,
        extractionMethod: 'digital',
        status: 'extracted',
        error: null,
      },
    ];
    await db.query(
      `INSERT INTO opportunity_document_uploads (file_id, owner_id, opportunity_id, file_name,
        size_bytes, sha256, file_content, status, extractor_version, page_count, pages)
       VALUES ($1,$2,$3,'fixture.pdf',$4,$5,$6,'extracted',$7,1,$8)`,
      [
        fileId,
        ownerId,
        opportunity,
        bytes.length,
        sha256,
        bytes,
        extractorVersion,
        JSON.stringify(pages),
      ],
    );
    return sha256;
  }

  async function seedRule(
    fileId = ruleFile,
    ownerId = owner,
    contentMatch = 'verified',
  ) {
    const sha256 = await insertUpload(fileId, ownerId, ruleText);
    const references = [
      { purpose: 'period', quote: periodQuote },
      { purpose: 'threshold', quote: clause },
      { purpose: 'exception', quote: exception },
    ].map(({ purpose, quote }) => ({
      purpose,
      quote,
      fileId,
      sha256,
      page: 1,
      digestOf: 'original_pdf',
      origin: 'manual_upload',
      officialDocumentId: null,
      contentMatch,
      documentVersion: null,
      documentDate: null,
      start: ruleText.indexOf(quote),
      end: ruleText.indexOf(quote) + quote.length,
      extractorVersion,
    }));
    const reviewedRule = {
      originalClause: clause,
      indicator: 'liquidity',
      applicantKind: 'individual_colombian_company',
      rule: {
        operator: 'gte',
        threshold: '1.00',
        unit: 'ratio',
        period: { kind: 'latest_fiscal_period_in_rup' },
        zeroCurrentLiabilities: 'explicitly_complies',
      },
      applicability: 'applicable',
      supersedesRevision: null,
      visuallyConfirmedPages: [],
      evidence: references,
    };
    await db.query(
      `INSERT INTO eligibility_requirements (owner_id, opportunity_id, requirement_id, revision, reviewed_by, document_coverage, rule)
       VALUES ($1,$2,$3,'r1','fixture-reviewer','complete',$4)`,
      [owner, opportunity, requirementId, reviewedRule],
    );
    return reviewedRule;
  }

  async function seedFact(
    ratio: string | null,
    liabilities: string,
    subjectId = profile,
  ) {
    const sha256 = await insertUpload(factFile, owner, factQuote);
    await db.query(
      `INSERT INTO eligibility_facts (owner_id, profile_id, opportunity_id, state, fact)
       VALUES ($1,$2,$3,'verified',$4)`,
      [
        owner,
        profile,
        opportunity,
        {
          subjectId,
          periodEnd: '2025-12-31',
          reportedRatio: ratio,
          currentLiabilitiesCop: liabilities,
          source: {
            fileId: factFile,
            sha256,
            page: 1,
            quote: factQuote,
            anchor: {
              start: 0,
              end: factQuote.length,
              quoteSha256: createHash('sha256').update(factQuote).digest('hex'),
              extractorVersion,
            },
          },
          verifiedBy: 'fixture-reviewer',
          verifiedAt: fixtureDate,
          validOn: fixtureDate,
          validThrough: null,
          rupFinal: true,
          latestFiscalPeriodInRup: true,
        },
      ],
    );
  }

  const post = (body: object = payload, token = ownerToken, path = route) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  const get = (id: string, token = ownerToken, path = route) =>
    request(app.getHttpServer())
      .get(`${path}/${id}`)
      .set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    db = new Pool({ connectionString: requireTestDatabaseUrl() });
    await migrateTestDatabase(db);
    await seedOpportunity(db, opportunity);
    await seedOpportunity(db, unrelatedOpportunity);
    await db.query(
      `INSERT INTO users (id, email, password_hash, role)
       VALUES ($1,'owner.be08@example.test','fixture','user'),($2,'admin.be08@example.test','fixture','admin')
       ON CONFLICT (id) DO NOTHING`,
      [owner, outsider],
    );
    await seedProfile(db, profile, owner);
    await seedProfile(db, outsiderProfile, outsider);
    const jwt = new JwtService({ secret });
    ownerToken = jwt.sign({ sub: owner, role: 'user' });
    outsiderToken = jwt.sign({ sub: outsider, role: 'admin' });
    const module = await Test.createTestingModule({
      controllers: [EligibilityEvaluationsController],
      providers: [
        { provide: JwtService, useValue: jwt },
        {
          provide: EvaluateParticipationRequirement,
          useValue: new EvaluateParticipationRequirement(
            new PostgresEligibilityRepository(db),
          ),
        },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    setupSwaggerAndScalar(app);
    await app.init();
  });

  beforeEach(async () => {
    for (const query of [
      'DELETE FROM eligibility_evaluations WHERE owner_id = $1 OR owner_id = $2',
      'DELETE FROM eligibility_facts WHERE owner_id = $1 OR owner_id = $2',
      'DELETE FROM eligibility_requirements WHERE owner_id = $1 OR owner_id = $2',
      'DELETE FROM opportunity_document_uploads WHERE owner_id = $1 OR owner_id = $2',
    ])
      await db.query(query, [owner, outsider]);
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
  });

  it.each([
    ['1.00', '1000', 'cumple', 'THRESHOLD_MET'],
    ['0.999999999999999999', '1000', 'no cumple', 'THRESHOLD_NOT_MET'],
    [null, '0', 'cumple', 'ZERO_LIABILITY_EXCEPTION'],
  ])(
    'persists reproducible decisions for %s and pasivo %s',
    async (ratio, liabilities, outcome, reason) => {
      await seedRule();
      await seedFact(ratio, liabilities);
      const [first, duplicate] = await Promise.all([post(), post()]);
      expect(first.status).toBe(200);
      expect(duplicate.status).toBe(200);
      expect(duplicate.body).toEqual(first.body);
      expect(first.headers['cache-control']).toBe('private, no-store');
      expect(first.body).toMatchObject({
        status: 'current',
        assessment: {
          outcome,
          reasons: [reason],
          ruleRevision: 'r1',
          documentCoverage: 'complete',
          factEvidenceUsed: [expect.objectContaining({ fileId: factFile })],
          evidenceUsed: expect.arrayContaining([
            expect.objectContaining({ quote: clause, fileId: ruleFile }),
          ]),
        },
      });
      expect((await get(first.body.evaluationId)).body).toEqual(first.body);
      const count = await db.query<{ count: number }>(
        'SELECT count(*)::int FROM eligibility_evaluations WHERE owner_id = $1',
        [owner],
      );
      expect(count.rows[0].count).toBe(1);
    },
  );

  it('compares scoped declarations against pending proposals and drops obsolete citations', async () => {
    const sha256 = await insertUpload(ruleFile, owner, ruleText);
    const result = await db.query<{ proposal_id: string }>(
      `INSERT INTO eligibility_requirement_proposals (owner_id, profile_id, opportunity_id, proposal_key, candidate)
       VALUES ($1,$2,$3,$4,$5) RETURNING proposal_id`,
      [
        owner,
        profile,
        opportunity,
        'a'.repeat(64),
        {
          indicator: 'liquidity',
          applicantKind: 'individual_colombian_company',
          proposerVersion: 'test',
          rule: {
            operator: 'gte',
            unit: 'ratio',
            threshold: '1.00',
            period: { kind: 'latest_fiscal_period_in_rup' },
            zeroCurrentLiabilities: 'unresolved',
          },
          evidence: [
            {
              purpose: 'threshold',
              quote: clause,
              fileId: ruleFile,
              sha256,
              page: 1,
              digestOf: 'original_pdf',
              origin: 'manual_upload',
              officialDocumentId: null,
              contentMatch: 'unverified',
              documentVersion: null,
              documentDate: null,
              start: ruleText.indexOf(clause),
              end: ruleText.indexOf(clause) + clause.length,
              extractorVersion,
            },
          ],
        },
      ],
    );
    const comparisonRoute = route.replace(
      'eligibility-evaluations',
      `eligibility-proposals/${result.rows[0].proposal_id}/preliminary-comparison`,
    );
    const declared = {
      periodEnd: '2025-12-31',
      reportedRatio: '1.25',
      currentLiabilitiesCop: '100',
    };
    const compare = (token: string) =>
      request(app.getHttpServer())
        .post(comparisonRoute)
        .set('Authorization', `Bearer ${token}`)
        .send(declared);
    await compare(outsiderToken).expect(404);
    const supported = await compare(ownerToken).expect(200);
    expect(supported.body).toMatchObject({
      comparison: {
        comparison: 'meets_threshold',
        evidenceLevel: 'self_declared',
        threshold: '1.00',
      },
      citations: [{ fileId: ruleFile, sha256, quote: clause }],
    });
    await db.query(
      'UPDATE opportunity_document_uploads SET extractor_version = $1 WHERE file_id = $2',
      ['changed', ruleFile],
    );
    const obsolete = await compare(ownerToken).expect(200);
    expect(obsolete.body).toMatchObject({ comparison: null, citations: [] });
  });

  it('persists self declarations and rejects attempts to set accreditation through HTTP', async () => {
    await seedRule();
    const declaration = {
      periodEnd: '2025-12-31',
      reportedRatio: '9.00',
      currentLiabilitiesCop: '100',
    };
    const result = await post({ ...payload, declaration }).expect(200);
    expect(result.body.assessment).toMatchObject({
      outcome: 'sin acreditar',
      reasons: ['SELF_DECLARED'],
    });
    expect((await post({ ...payload, declaration }).expect(200)).body).toEqual(
      result.body,
    );
    const uppercaseReplay = await post({
      ...payload,
      requirementId: requirementId.toUpperCase(),
      declaration,
    }).expect(200);
    expect(uppercaseReplay.body).toEqual(result.body);
    await post({
      ...payload,
      declaration: { ...declaration, state: 'verified' },
    }).expect(400);
    await post({
      ...payload,
      ownerId: outsider,
      documentCoverage: 'complete',
    }).expect(400);
    await post({ ...payload, referenceDate: '2026-02-30' }).expect(400);
    await post({ ...payload, referenceDate: '0000-01-01' }).expect(400);
    const states = await db.query<{ state: string }>(
      'SELECT state FROM eligibility_facts WHERE owner_id = $1',
      [owner],
    );
    expect(states.rows).toEqual([{ state: 'self_declared' }]);
  });

  it('returns 404 for cross-owner profiles, requirements and evaluations, including admin', async () => {
    await seedRule();
    const own = await post().expect(200);
    await request(app.getHttpServer()).post(route).send(payload).expect(401);
    await post(payload, 'invalid-token').expect(401);
    await post(payload, outsiderToken).expect(404);
    await post(
      payload,
      outsiderToken,
      route.replace(profile, outsiderProfile),
    ).expect(404);
    await get(own.body.evaluationId, outsiderToken).expect(404);
    await get(
      own.body.evaluationId,
      ownerToken,
      route.replace(opportunity, unrelatedOpportunity),
    ).expect(404);
  });

  it('does not return evidence owned by another user even when the database review references it', async () => {
    await seedRule(foreignFile, outsider);
    await seedFact('10', '1');
    const result = await post().expect(200);
    expect(result.body.assessment.outcome).toBe('no evaluable');
    expect(result.body.assessment.evidenceUsed).toEqual([]);
    expect(JSON.stringify(result.body)).not.toContain(foreignFile);
  });

  it('abstains when the reviewed reference still has an unverified PDF identity', async () => {
    await seedRule(ruleFile, owner, 'unverified');
    await seedFact('10', '1');
    const result = await post().expect(200);
    expect(result.body.assessment).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['DOCUMENT_REFERENCE_INVALID'],
    });
  });

  it('requires the active review to confirm the OCR used by its own citations', async () => {
    const reviewedRule = await seedRule();
    await seedFact('1.00', '1000');
    await db.query(
      `UPDATE opportunity_document_uploads
       SET pages = jsonb_set(pages, '{0,extractionMethod}', '"ocr"')
       WHERE file_id = $1`,
      [ruleFile],
    );
    const confirmations = [{ fileId: ruleFile, page: 1 }];
    await db.query(
      `UPDATE eligibility_requirements SET rule = $4
       WHERE owner_id = $1 AND opportunity_id = $2 AND requirement_id = $3 AND revision = 'r1'`,
      [
        owner,
        opportunity,
        requirementId,
        {
          ...reviewedRule,
          applicability: 'superseded',
          visuallyConfirmedPages: confirmations,
          evidence: reviewedRule.evidence.map((citation) => ({
            ...citation,
            extractorVersion: 'older-fixture-extractor',
          })),
        },
      ],
    );
    const supersessionOffset = ruleText.indexOf(supersession);
    const activeReview = {
      ...reviewedRule,
      supersedesRevision: 'r1',
      evidence: [
        ...reviewedRule.evidence,
        {
          ...reviewedRule.evidence[0],
          purpose: 'supersession',
          quote: supersession,
          start: supersessionOffset,
          end: supersessionOffset + supersession.length,
        },
      ],
    };
    await db.query(
      `INSERT INTO eligibility_requirements (owner_id, opportunity_id, requirement_id, revision, reviewed_by, document_coverage, rule)
       VALUES ($1,$2,$3,'r2','fixture-reviewer','complete',$4)`,
      [owner, opportunity, requirementId, activeReview],
    );

    const unresolved = await post().expect(200);
    expect(unresolved.body.assessment).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['OCR_AMBIGUOUS'],
      ruleRevision: 'r2',
      evidenceUsed: [],
    });

    await db.query(
      `UPDATE eligibility_requirements SET rule = $4
       WHERE owner_id = $1 AND opportunity_id = $2 AND requirement_id = $3 AND revision = 'r2'`,
      [
        owner,
        opportunity,
        requirementId,
        { ...activeReview, visuallyConfirmedPages: confirmations },
      ],
    );
    const confirmed = await post().expect(200);
    expect(confirmed.body.assessment).toMatchObject({
      outcome: 'cumple',
      reasons: ['THRESHOLD_MET'],
      ruleRevision: 'r2',
    });
  });

  it('makes historical evaluations stale on evidence edits and removes citations from the read', async () => {
    await seedRule();
    await seedFact('1', '1000');
    const first = await post().expect(200);
    await db.query(
      'UPDATE opportunity_document_uploads SET extractor_version = $1 WHERE file_id = $2',
      ['rerun', ruleFile],
    );
    const stale = await get(first.body.evaluationId).expect(200);
    expect(stale.body).toMatchObject({ status: 'stale', assessment: null });
    const second = await post().expect(200);
    expect(second.body.evaluationId).not.toBe(first.body.evaluationId);
    expect(second.body.assessment).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['DOCUMENT_REFERENCE_INVALID'],
    });
  });

  it('marks an assessment stale when its supporting upload disappears', async () => {
    await seedRule();
    await seedFact('1.00', '1000');
    const first = await post().expect(200);
    expect(first.body.assessment).toMatchObject({
      outcome: 'cumple',
      evidenceUsed: expect.arrayContaining([
        expect.objectContaining({ fileId: ruleFile, quote: clause }),
      ]),
    });

    await db.query(
      'DELETE FROM opportunity_document_uploads WHERE file_id = $1 AND owner_id = $2',
      [ruleFile, owner],
    );
    const stale = await get(first.body.evaluationId).expect(200);
    expect(stale.body).toMatchObject({ status: 'stale', assessment: null });
    expect(JSON.stringify(stale.body)).not.toContain(clause);

    const refreshed = await post().expect(200);
    expect(refreshed.body.evaluationId).not.toBe(first.body.evaluationId);
    expect(refreshed.body.assessment).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['DOCUMENT_INCOMPLETE'],
      evidenceUsed: [],
    });
  });

  it('stores citation references without duplicating excerpts in the evaluation snapshot', async () => {
    await seedRule();
    await seedFact('1.00', '1000');
    const response = await post().expect(200);
    expect(response.body.assessment).toMatchObject({
      evidenceUsed: expect.arrayContaining([
        expect.objectContaining({ fileId: ruleFile, quote: clause }),
      ]),
      factEvidenceUsed: [
        expect.objectContaining({ fileId: factFile, quote: factQuote }),
      ],
    });
    const result = await db.query<{ assessment: unknown }>(
      'SELECT assessment FROM eligibility_evaluations WHERE evaluation_id = $1 AND owner_id = $2',
      [response.body.evaluationId, owner],
    );
    const snapshot = result.rows[0].assessment;
    expect(snapshot).toMatchObject({
      outcome: 'cumple',
      evidenceUsed: expect.arrayContaining([
        expect.objectContaining({ fileId: ruleFile, purpose: 'threshold' }),
      ]),
      factEvidenceUsed: [expect.objectContaining({ fileId: factFile })],
    });
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('"quote"');
    expect(serialized).not.toContain(clause);
    expect(serialized).not.toContain(factQuote);
  });

  it('does not apply a reviewed fact from a different subject', async () => {
    await seedRule();
    await seedFact('10', '10', outsiderProfile);
    const result = await post().expect(200);
    expect(result.body.assessment).toMatchObject({
      outcome: 'sin acreditar',
      factEvidenceUsed: [],
    });
  });

  it('detaches historical evaluations from a deleted profile without deleting the snapshot', async () => {
    await seedRule();
    const evaluation = await post().expect(200);
    await db.query('DELETE FROM profiles WHERE id = $1', [profile]);
    try {
      await get(evaluation.body.evaluationId).expect(404);
      const result = await db.query<{ profile_id: string | null }>(
        'SELECT profile_id FROM eligibility_evaluations WHERE evaluation_id = $1',
        [evaluation.body.evaluationId],
      );
      expect(result.rows).toEqual([{ profile_id: null }]);
      await seedProfile(db, profile, owner);
      await get(evaluation.body.evaluationId).expect(404);
    } finally {
      await seedProfile(db, profile, owner);
    }
  });

  it('lists reviewed requirement identifiers only inside the owner scope', async () => {
    await seedRule();
    const discovery = route.replace(
      'eligibility-evaluations',
      'eligibility-requirements',
    );
    const own = await request(app.getHttpServer())
      .get(discovery)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(own.body).toEqual([{ requirementId, indicator: 'liquidity' }]);
    await request(app.getHttpServer())
      .get(discovery)
      .set('Authorization', `Bearer ${outsiderToken}`)
      .expect(404);
    const other = await request(app.getHttpServer())
      .get(discovery.replace(profile, outsiderProfile))
      .set('Authorization', `Bearer ${outsiderToken}`)
      .expect(200);
    expect(other.body).toEqual([]);
  });

  it('publishes secured POST and GET contracts identical to the checked-in operations', async () => {
    const generated = (
      await request(app.getHttpServer()).get('/api-json').expect(200)
    ).body;
    const stored = JSON.parse(
      readFileSync(resolve(__dirname, '../../openapi.json'), 'utf8'),
    );
    const path =
      '/profiles/{profileId}/opportunities/{opportunityId}/eligibility-evaluations';
    for (const [operationPath, method] of [
      [path, 'post'],
      [path + '/{evaluationId}', 'get'],
      [
        path.replace('eligibility-evaluations', 'eligibility-requirements'),
        'get',
      ],
    ]) {
      const operation = generated.paths[operationPath][method];
      expect(operation.security).toEqual([{ bearer: [] }]);
      expect(operation).toEqual(stored.paths[operationPath][method]);
    }
    expect(generated.components.schemas.EligibilityEvaluationDto).toEqual(
      stored.components.schemas.EligibilityEvaluationDto,
    );
  });
});
