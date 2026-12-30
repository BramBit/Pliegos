import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { AuthGuard } from '../modules/auth/infrastructure/security/auth.guard';
import { EvaluateParticipationRequirement } from '../modules/opportunity/application/use-cases/evaluate-participation-requirement.use-case';
import { ProposeEligibilityRequirements } from '../modules/opportunity/application/use-cases/propose-eligibility-requirements.use-case';
import { ReviewEligibilityEvidence } from '../modules/opportunity/application/use-cases/review-eligibility-evidence.use-case';
import { LocalEligibilityCandidateProposer } from '../modules/opportunity/infrastructure/adapters/identification/local-eligibility-candidate-proposer';
import { PostgresEligibilityRepository } from '../modules/opportunity/infrastructure/adapters/persistence/postgres-eligibility.repository';
import { PostgresEligibilityReviewRepository } from '../modules/opportunity/infrastructure/adapters/persistence/postgres-eligibility-review.repository';
import { EligibilityEvaluationsController } from '../modules/opportunity/infrastructure/controllers/eligibility-evaluations.controller';
import { EligibilityProposalsController } from '../modules/opportunity/infrastructure/controllers/eligibility-proposals.controller';
import { EligibilityReviewController } from '../modules/opportunity/infrastructure/controllers/eligibility-review.controller';
import { GlobalExceptionFilter } from '../modules/shared/infrastructure/http/global-exception.filter';
import { migrateTestDatabase } from '../modules/shared/testing/migrate-test-database';
import { seedOpportunity, seedProfile } from '../modules/shared/testing/seed';
import { requireTestDatabaseUrl } from '../modules/shared/testing/test-database-url';
import { setupSwaggerAndScalar } from '../setup-swagger';
import { documentUploadPdf } from './fixtures/document-upload-pdf';
import {
  senaLiquidityExcerpt,
  superfinancieraLiquidityExcerpt,
} from './fixtures/liquidity-source-excerpts';

type Operation = 'rule_review' | 'fact_review';
type Actor = 'owner' | 'reviewer' | 'admin';
interface Scope {
  readonly opportunityId: string;
  readonly profileId: string;
  readonly route: string;
}

const secret = 'synthetic-be08-review-with-32-characters';
const applicantKind = 'individual_colombian_company';
const referenceDate = '2026-12-01';
const declaration = {
  periodEnd: '2025-12-31',
  reportedRatio: '1.00',
  currentLiabilitiesCop: '1000',
};
const ruleDecision = {
  decision: 'approve',
  reason: 'Comparación manual de la regla y su evidencia.',
  applicantKind,
  documentIdentityConfirmed: true,
  coverageConfirmed: true,
};
const factDecision = {
  decision: 'approve',
  reason: 'Validación manual de los valores y el período del RUP.',
  validOn: referenceDate,
  validThrough: null,
  rupFinal: true,
  latestFiscalPeriodInRup: true,
};
const ruleText = [
  'Personas jurídicas nacionales.',
  superfinancieraLiquidityExcerpt.pages[0].text,
  `Índice de liquidez ${superfinancieraLiquidityExcerpt.pages[1].text}`,
].join('\n');
// Fixture adaptada a un mismo expediente sintético para probar su sustitución.
const adendaText = [
  'Adenda 001',
  'Se ajusta la regla financiera.',
  'RUP de personas jurídicas nacionales con corte a 31 de diciembre de 2025.',
  `Índice de liquidez: ${senaLiquidityExcerpt.pages[0].text.split('\n').at(-1)}.`,
].join('\n');
const rupText =
  'RUP sintético de prueba. Período 2025-12-31, liquidez 1.00 y pasivo corriente 1000 COP.';

describe('Eligibility approval workflow (HTTP and PostgreSQL)', () => {
  let db: Pool;
  let app: INestApplication;
  const actors = {
    owner: randomUUID(),
    reviewer: randomUUID(),
    admin: randomUUID(),
  };
  const tokens = {} as Record<Actor, string>;

  async function startApp() {
    const jwt = new JwtService({ secret });
    const eligibility = new PostgresEligibilityRepository(db);
    const module = await Test.createTestingModule({
      controllers: [
        EligibilityProposalsController,
        EligibilityReviewController,
        EligibilityEvaluationsController,
      ],
      providers: [
        { provide: JwtService, useValue: jwt },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
        {
          provide: ProposeEligibilityRequirements,
          useValue: new ProposeEligibilityRequirements(
            eligibility,
            new LocalEligibilityCandidateProposer(),
          ),
        },
        {
          provide: ReviewEligibilityEvidence,
          useValue: new ReviewEligibilityEvidence(
            new PostgresEligibilityReviewRepository(db),
          ),
        },
        {
          provide: EvaluateParticipationRequirement,
          useValue: new EvaluateParticipationRequirement(eligibility),
        },
      ],
    }).compile();
    const application = module.createNestApplication({ logger: false });
    setupSwaggerAndScalar(application);
    await application.init();
    return application;
  }

  beforeAll(async () => {
    db = new Pool({ connectionString: requireTestDatabaseUrl() });
    await migrateTestDatabase(db);
    const jwt = new JwtService({ secret });
    for (const actor of ['owner', 'reviewer', 'admin'] as const) {
      const id = actors[actor];
      const role = actor === 'admin' ? 'admin' : 'user';
      await db.query(
        'INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, $3, $4)',
        [id, `be08-review-${id}@example.test`, 'fixture', role],
      );
      tokens[actor] = jwt.sign({ sub: id, role });
    }
    app = await startApp();
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
  });

  async function createScope(
    owner: Actor = 'owner',
    existingOpportunityId?: string,
  ): Promise<Scope> {
    const opportunityId =
      existingOpportunityId ?? `CO1.REQ.BE08-${randomUUID()}`;
    const profileId = randomUUID();
    if (!existingOpportunityId) {
      await seedOpportunity(db, opportunityId);
      await db.query(
        "UPDATE opportunities SET source_name = 'SECOP' WHERE id = $1",
        [opportunityId],
      );
    }
    await seedProfile(db, profileId, actors[owner]);
    return {
      opportunityId,
      profileId,
      route: `/profiles/${profileId}/opportunities/${opportunityId}`,
    };
  }

  async function grant(scope: Scope, ...operations: Operation[]) {
    for (const operation of operations)
      await db.query(
        `INSERT INTO eligibility_reviewer_grants
          (owner_id, profile_id, opportunity_id, reviewer_id, operation) VALUES ($1,$2,$3,$4,$5)`,
        [
          actors.owner,
          scope.profileId,
          scope.opportunityId,
          actors.reviewer,
          operation,
        ],
      );
  }

  async function upload(scope: Scope, text: string, owner: Actor = 'owner') {
    const fileId = randomUUID();
    const bytes = documentUploadPdf([text.replace(/[^\x20-\x7e]/g, '?')]);
    const sha = createHash('sha256').update(bytes).digest('hex');
    await db.query(
      `INSERT INTO opportunity_document_uploads (file_id, owner_id, opportunity_id, file_name,
         size_bytes, sha256, file_content, status, extractor_version, page_count, pages)
       VALUES ($1,$2,$3,'fixture.pdf',$4,$5,$6,'extracted','fixture:pdf-v1',1,$7)`,
      [
        fileId,
        actors[owner],
        scope.opportunityId,
        bytes.length,
        sha,
        bytes,
        JSON.stringify([
          {
            pageNumber: 1,
            text,
            extractionMethod: 'digital',
            status: 'extracted',
            error: null,
          },
        ]),
      ],
    );
    return fileId;
  }

  const get = (scope: Scope, path: string, actor: Actor = 'owner') =>
    request(app.getHttpServer())
      .get(`${scope.route}/${path}`)
      .set('Authorization', `Bearer ${tokens[actor]}`);
  const post = (
    scope: Scope,
    path: string,
    body: object,
    actor: Actor = 'owner',
  ) =>
    request(app.getHttpServer())
      .post(`${scope.route}/${path}`)
      .set('Authorization', `Bearer ${tokens[actor]}`)
      .send(body);
  const propose = (scope: Scope, fileId: string) =>
    post(scope, 'eligibility-proposals', { fileId });
  const reviewRule = (
    scope: Scope,
    id: string,
    body: object = ruleDecision,
    actor: Actor = 'reviewer',
  ) => post(scope, `eligibility-proposals/${id}/review`, body, actor);
  const reviewFact = (
    scope: Scope,
    id: string,
    body: object = factDecision,
    actor: Actor = 'reviewer',
  ) => post(scope, `eligibility-accreditations/${id}/review`, body, actor);
  const evaluate = (scope: Scope, requirementId: string) =>
    post(scope, 'eligibility-evaluations', {
      requirementId,
      applicantKind,
      referenceDate,
    });
  const submit = (scope: Scope, fileId: string) =>
    post(scope, 'eligibility-accreditations', {
      declaration,
      evidence: { fileId, page: 1, start: 0, end: rupText.length },
    });

  it('persists the candidate, approved requirement and scoped accreditation, then marks evaluation stale after revocation', async () => {
    const scope = await createScope();
    const ruleFileId = await upload(scope, ruleText);
    await grant(scope, 'rule_review', 'fact_review');

    const pending = (await propose(scope, ruleFileId).expect(200)).body;
    expect(pending).toEqual([
      expect.objectContaining({
        indicator: 'liquidity',
        status: 'pending',
        supported: true,
      }),
    ]);
    const proposalId = pending[0].proposalId;
    expect((await propose(scope, ruleFileId).expect(200)).body).toEqual(
      pending,
    );
    expect(
      (await get(scope, 'eligibility-requirements').expect(200)).body,
    ).toEqual([]);

    const proposalQueue = (
      await get(scope, 'eligibility-review', 'reviewer').expect(200)
    ).body;
    expect(proposalQueue.proposals[0]).toMatchObject({
      id: proposalId,
      candidate: { rule: { operator: 'gte', threshold: '1.00' } },
    });
    for (const ref of proposalQueue.proposals[0].candidate.evidence) {
      expect(ref).toMatchObject({
        fileId: ruleFileId,
        page: 1,
        contentMatch: 'unverified',
      });
      expect(ruleText.slice(ref.start, ref.end)).toBe(ref.quote);
    }

    const approved = (await reviewRule(scope, proposalId).expect(200)).body;
    expect(approved).toMatchObject({
      id: proposalId,
      status: 'approved',
      audit: {
        actorId: actors.reviewer,
        decision: 'approve',
        reason: ruleDecision.reason,
      },
    });
    expect((await reviewRule(scope, proposalId).expect(200)).body).toEqual(
      approved,
    );

    const rupFileId = await upload(scope, rupText);
    const submission = (await submit(scope, rupFileId).expect(200)).body;
    expect(submission.status).toBe('pending');
    expect((await submit(scope, rupFileId).expect(200)).body).toEqual(
      submission,
    );
    expect(
      (await evaluate(scope, approved.requirementId).expect(200)).body
        .assessment.outcome,
    ).toBe('sin acreditar');

    const accreditation = (await reviewFact(scope, submission.id).expect(200))
      .body;
    expect(accreditation).toMatchObject({
      status: 'approved',
      audit: {
        actorId: actors.reviewer,
        decision: 'approve',
        reason: factDecision.reason,
      },
    });
    expect((await reviewFact(scope, submission.id).expect(200)).body).toEqual(
      accreditation,
    );
    const evaluation = (
      await evaluate(scope, approved.requirementId).expect(200)
    ).body;
    expect(evaluation.assessment).toMatchObject({
      outcome: 'cumple',
      ruleRevision: approved.revision,
      factIds: [accreditation.factId],
    });
    expect(
      (await evaluate(scope, approved.requirementId).expect(200)).body,
    ).toEqual(evaluation);

    const secondApp = await startApp();
    try {
      const restored = await request(secondApp.getHttpServer())
        .get(
          `${scope.route}/eligibility-evaluations/${evaluation.evaluationId}`,
        )
        .set('Authorization', `Bearer ${tokens.owner}`)
        .expect(200);
      expect(restored.body).toEqual(evaluation);
    } finally {
      await secondApp.close();
    }

    const revocation = {
      decision: 'revoke',
      reason: 'El titular retiró el soporte.',
    };
    const revoked = (
      await reviewFact(scope, submission.id, revocation).expect(200)
    ).body;
    expect(revoked).toMatchObject({
      status: 'revoked',
      factId: accreditation.factId,
      audit: {
        actorId: actors.reviewer,
        decision: 'revoke',
        reason: revocation.reason,
      },
    });
    expect(
      (await reviewFact(scope, submission.id, revocation).expect(200)).body,
    ).toEqual(revoked);
    expect(
      (
        await get(
          scope,
          `eligibility-evaluations/${evaluation.evaluationId}`,
        ).expect(200)
      ).body,
    ).toMatchObject({ status: 'stale', assessment: null });
    expect(
      (await evaluate(scope, approved.requirementId).expect(200)).body
        .assessment.outcome,
    ).toBe('sin acreditar');
    const audit = (await get(scope, 'eligibility-review').expect(200)).body;
    expect(audit.proposals[0].decisions).toHaveLength(1);
    expect(
      audit.accreditations[0].decisions.map(
        ({ decision }: { decision: string }) => decision,
      ),
    ).toEqual(['approve', 'revoke']);
  });

  it('requires a current explicit grant per operation and keeps other owners and admin claims outside the scope', async () => {
    const scope = await createScope();
    const otherScope = await createScope('admin');
    const ruleFileId = await upload(scope, ruleText);
    const proposalId = (await propose(scope, ruleFileId).expect(200)).body[0]
      .proposalId;
    const rupFileId = await upload(scope, rupText);
    const submission = (await submit(scope, rupFileId).expect(200)).body;

    await request(app.getHttpServer())
      .get(`${scope.route}/eligibility-review`)
      .expect(401);
    await reviewRule(scope, proposalId, ruleDecision, 'owner').expect(403);
    await reviewFact(scope, submission.id, factDecision, 'owner').expect(403);
    await reviewRule(scope, proposalId, ruleDecision, 'admin').expect(404);
    await get(scope, 'eligibility-review', 'admin').expect(404);
    await reviewRule(otherScope, proposalId, ruleDecision, 'reviewer').expect(
      404,
    );
    await propose(otherScope, ruleFileId).expect(404);

    await grant(scope, 'rule_review');
    const visible = (
      await get(scope, 'eligibility-review', 'reviewer').expect(200)
    ).body;
    expect(visible.proposals).toHaveLength(1);
    expect(visible.accreditations).toEqual([]);
    await reviewFact(scope, submission.id, factDecision).expect(403);
    await reviewRule(scope, proposalId).expect(200);

    await db.query(
      'UPDATE eligibility_reviewer_grants SET revoked_at = now() WHERE profile_id = $1',
      [scope.profileId],
    );
    await get(scope, 'eligibility-review', 'reviewer').expect(404);
  });

  it('records rejection once and prevents unsupported candidates or rejected declarations from becoming approved inputs', async () => {
    const scope = await createScope();
    await grant(scope, 'rule_review', 'fact_review');
    const fileId = await upload(
      scope,
      'Nivel de endeudamiento máximo del RUP.',
    );
    const [proposal] = (await propose(scope, fileId).expect(200)).body;
    expect(proposal).toMatchObject({
      indicator: 'indebtedness',
      supported: false,
      status: 'pending',
    });
    await reviewRule(scope, proposal.proposalId).expect(422);

    const reject = { decision: 'reject', reason: 'La evidencia no aplica.' };
    const rejected = (
      await reviewRule(scope, proposal.proposalId, reject).expect(200)
    ).body;
    expect(rejected).toMatchObject({
      status: 'rejected',
      audit: { actorId: actors.reviewer, decision: 'reject' },
    });
    expect(
      (await reviewRule(scope, proposal.proposalId, reject).expect(200)).body,
    ).toEqual(rejected);
    await reviewRule(scope, proposal.proposalId).expect(409);
    expect(
      (await get(scope, 'eligibility-requirements').expect(200)).body,
    ).toEqual([]);

    const submission = (
      await submit(scope, await upload(scope, rupText)).expect(200)
    ).body;
    const rejectedFact = (
      await reviewFact(scope, submission.id, reject).expect(200)
    ).body;
    expect(rejectedFact).toMatchObject({ status: 'rejected', factId: null });
    await reviewFact(scope, submission.id).expect(409);
    const facts = await db.query(
      'SELECT fact_id FROM eligibility_facts WHERE profile_id = $1',
      [scope.profileId],
    );
    expect(facts.rows).toEqual([]);
  });

  it('serializes an approval behind a concurrent grant revocation', async () => {
    const scope = await createScope();
    await grant(scope, 'fact_review');
    const submission = (
      await submit(scope, await upload(scope, rupText)).expect(200)
    ).body;
    const revocation = await db.connect();
    let approval: Promise<request.Response> | undefined;
    try {
      await revocation.query('BEGIN');
      const {
        rows: [revoker],
      } = await revocation.query<{ pid: number }>(
        'SELECT pg_backend_pid() AS pid',
      );
      await revocation.query(
        `UPDATE eligibility_reviewer_grants SET revoked_at = now()
         WHERE profile_id = $1 AND reviewer_id = $2 AND operation = 'fact_review'`,
        [scope.profileId, actors.reviewer],
      );
      approval = reviewFact(scope, submission.id).then((response) => response);
      const deadline = Date.now() + 3000;
      let blocked = false;
      while (!blocked && Date.now() < deadline) {
        const {
          rows: [state],
        } = await db.query<{ blocked: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
             WHERE $1::integer = ANY(pg_blocking_pids(pid))
               AND query LIKE '%FROM eligibility_reviewer_grants%'
               AND query LIKE '%FOR SHARE%') AS blocked`,
          [revoker.pid],
        );
        blocked = state.blocked;
        if (!blocked) await delay(20);
      }
      expect(blocked).toBe(true);
      await revocation.query('COMMIT');
      expect((await approval).status).toBe(404);
    } finally {
      await revocation.query('ROLLBACK');
      revocation.release();
      await approval;
    }
    const saved = (await get(scope, 'eligibility-review').expect(200)).body;
    expect(saved.accreditations[0]).toMatchObject({
      id: submission.id,
      status: 'pending',
      factId: null,
      decisions: [],
    });
    expect(
      (
        await db.query(
          'SELECT fact_id FROM eligibility_facts WHERE profile_id = $1',
          [scope.profileId],
        )
      ).rowCount,
    ).toBe(0);
  }, 10000);

  it('shares pending amendments across an owner’s profiles without crossing owner or opportunity boundaries', async () => {
    const original = await createScope();
    const second = await createScope('owner', original.opportunityId);
    const otherOwner = await createScope('admin', original.opportunityId);
    const otherOpportunity = await createScope();
    await grant(original, 'rule_review');
    await grant(second, 'rule_review');
    await grant(otherOpportunity, 'rule_review');

    const publish = async (scope: Scope, actor: Actor = 'owner') => {
      const file = await upload(scope, ruleText, actor);
      const [proposal] = (
        await post(
          scope,
          'eligibility-proposals',
          { fileId: file },
          actor,
        ).expect(200)
      ).body;
      if (actor === 'admin') {
        await db.query(
          `INSERT INTO eligibility_reviewer_grants
           (owner_id, profile_id, opportunity_id, reviewer_id, operation)
           VALUES ($1,$2,$3,$4,'rule_review')`,
          [actors.admin, scope.profileId, scope.opportunityId, actors.reviewer],
        );
      }
      return (await reviewRule(scope, proposal.proposalId).expect(200)).body;
    };
    const mainRule = await publish(original);
    const isolatedOwnerRule = await publish(otherOwner, 'admin');
    const isolatedOpportunityRule = await publish(otherOpportunity);

    const originalEvaluation = (
      await evaluate(original, mainRule.requirementId).expect(200)
    ).body;
    const secondEvaluation = (
      await evaluate(second, mainRule.requirementId).expect(200)
    ).body;
    const otherOpportunityEvaluation = (
      await evaluate(
        otherOpportunity,
        isolatedOpportunityRule.requirementId,
      ).expect(200)
    ).body;
    const ownerEvaluation = (
      await post(
        otherOwner,
        'eligibility-evaluations',
        {
          requirementId: isolatedOwnerRule.requirementId,
          applicantKind,
          referenceDate,
        },
        'admin',
      ).expect(200)
    ).body;

    const [amendment] = (
      await propose(second, await upload(second, adendaText)).expect(200)
    ).body;
    for (const [scope, evaluation] of [
      [original, originalEvaluation],
      [second, secondEvaluation],
    ] as const) {
      expect(
        (
          await get(
            scope,
            `eligibility-evaluations/${evaluation.evaluationId}`,
          ).expect(200)
        ).body,
      ).toMatchObject({ status: 'stale', assessment: null });
    }
    expect(
      (
        await get(
          otherOpportunity,
          `eligibility-evaluations/${otherOpportunityEvaluation.evaluationId}`,
        ).expect(200)
      ).body.status,
    ).toBe('current');
    expect(
      (
        await get(
          otherOwner,
          `eligibility-evaluations/${ownerEvaluation.evaluationId}`,
          'admin',
        ).expect(200)
      ).body.status,
    ).toBe('current');

    // Simulate the v1 result that dropped the amendment tag while keeping
    // normal threshold/period citations and the original document.
    const {
      rows: [anchored],
    } = await db.query<{ candidate: Record<string, unknown> }>(
      'SELECT candidate FROM eligibility_requirement_proposals WHERE proposal_id = $1',
      [amendment.proposalId],
    );
    await db.query(
      `UPDATE eligibility_requirement_proposals
       SET candidate = jsonb_set(candidate, '{proposerVersion}', '"local-financial-clauses-v1"') ||
         jsonb_build_object('evidence', (SELECT jsonb_agg(ref) FROM jsonb_array_elements(candidate -> 'evidence') ref
                                      WHERE ref ->> 'purpose' <> 'supersession'))
       WHERE proposal_id = $1`,
      [amendment.proposalId],
    );
    expect(
      (
        await get(
          original,
          `eligibility-evaluations/${originalEvaluation.evaluationId}`,
        ).expect(200)
      ).body,
    ).toMatchObject({ status: 'stale', assessment: null });
    await reviewRule(second, amendment.proposalId).expect(422);
    await db.query(
      'UPDATE eligibility_requirement_proposals SET candidate = $2 WHERE proposal_id = $1',
      [amendment.proposalId, anchored.candidate],
    );

    await reviewRule(second, amendment.proposalId, {
      ...ruleDecision,
      replacesProposalId: isolatedOwnerRule.id,
    }).expect(404);
    await reviewRule(second, amendment.proposalId, {
      ...ruleDecision,
      replacesProposalId: isolatedOpportunityRule.id,
    }).expect(404);
    await reviewRule(second, amendment.proposalId).expect(422);
    const updated = (
      await reviewRule(second, amendment.proposalId, {
        ...ruleDecision,
        replacesProposalId: mainRule.id,
      }).expect(200)
    ).body;
    expect(updated).toMatchObject({ requirementId: mainRule.requirementId });
    expect(
      (await evaluate(original, mainRule.requirementId).expect(200)).body
        .assessment.ruleRevision,
    ).toBe(updated.revision);
  });

  it('reuses only an intact approved quote including an original persisted anchor from legacy submissions', async () => {
    const scope = await createScope();
    await grant(scope, 'rule_review', 'fact_review');
    const [proposal] = (
      await propose(scope, await upload(scope, ruleText)).expect(200)
    ).body;
    const { requirementId } = (
      await reviewRule(scope, proposal.proposalId).expect(200)
    ).body;
    const fileId = await upload(scope, rupText);
    const submission = (await submit(scope, fileId).expect(200)).body;
    const { factId } = (await reviewFact(scope, submission.id).expect(200))
      .body;
    const { rows } = await db.query(
      "SELECT fact #> '{source,anchor}' AS anchor FROM eligibility_facts WHERE fact_id = $1",
      [factId],
    );
    expect(rows[0].anchor).toEqual({
      start: 0,
      end: rupText.length,
      quoteSha256: createHash('sha256').update(rupText).digest('hex'),
      extractorVersion: 'fixture:pdf-v1',
    });

    const earlier = (await evaluate(scope, requirementId).expect(200)).body;
    expect(earlier.assessment).toMatchObject({
      outcome: 'cumple',
      factEvidenceLevel: 'document_supported',
    });
    expect(earlier.assessment.factEvidenceUsed[0]).not.toHaveProperty('anchor');
    // A pre-fix fact can use its original stored submission evidence.
    await db.query(
      "UPDATE eligibility_facts SET fact = fact #- '{source,anchor}' WHERE fact_id = $1",
      [factId],
    );
    expect((await evaluate(scope, requirementId).expect(200)).body).toEqual(
      earlier,
    );

    // Preserve the original bytes and exact text; change only extraction provenance.
    await db.query(
      'UPDATE opportunity_document_uploads SET extractor_version = $1 WHERE file_id = $2',
      ['fixture:pdf-v2', fileId],
    );
    expect(
      (
        await get(
          scope,
          `eligibility-evaluations/${earlier.evaluationId}`,
        ).expect(200)
      ).body.status,
    ).toBe('stale');
    expect(
      (await evaluate(scope, requirementId).expect(200)).body.assessment,
    ).toMatchObject({
      outcome: 'sin acreditar',
      factEvidenceLevel: null,
      factEvidenceUsed: [],
    });

    await db.query(
      "UPDATE opportunity_document_uploads SET extractor_version = $1, pages = jsonb_set(pages, '{0,text}', to_jsonb($2::text)) WHERE file_id = $3",
      ['fixture:pdf-v1', 'Anexo: ' + rupText, fileId],
    );
    expect(
      (await evaluate(scope, requirementId).expect(200)).body.assessment,
    ).toMatchObject({
      outcome: 'sin acreditar',
      factEvidenceLevel: null,
      factEvidenceUsed: [],
    });
  });

  it('links an adenda to the preceding approved version and reevaluates with its new threshold', async () => {
    const scope = await createScope();
    await grant(scope, 'rule_review', 'fact_review');
    const originalId = (
      await propose(scope, await upload(scope, ruleText)).expect(200)
    ).body[0].proposalId;
    const original = (await reviewRule(scope, originalId).expect(200)).body;
    const submission = (
      await submit(scope, await upload(scope, rupText)).expect(200)
    ).body;
    await reviewFact(scope, submission.id).expect(200);
    const before = (await evaluate(scope, original.requirementId).expect(200))
      .body;
    expect(before.assessment.outcome).toBe('cumple');

    const adendaId = (
      await propose(scope, await upload(scope, adendaText)).expect(200)
    ).body[0].proposalId;
    const pending = await get(
      scope,
      `eligibility-evaluations/${before.evaluationId}`,
    ).expect(200);
    expect(pending.body).toMatchObject({ status: 'stale', assessment: null });
    const disputed = await evaluate(scope, original.requirementId).expect(200);
    expect(disputed.body.assessment).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['RULE_APPLICABILITY_UNRESOLVED'],
    });
    await reviewRule(scope, adendaId).expect(422);
    const updated = (
      await reviewRule(scope, adendaId, {
        ...ruleDecision,
        replacesProposalId: originalId,
      }).expect(200)
    ).body;
    expect(updated.requirementId).toBe(original.requirementId);
    expect(updated.revision).not.toBe(original.revision);
    expect(
      (
        await get(
          scope,
          `eligibility-evaluations/${before.evaluationId}`,
        ).expect(200)
      ).body.status,
    ).toBe('stale');
    expect(
      (await evaluate(scope, original.requirementId).expect(200)).body
        .assessment,
    ).toMatchObject({ outcome: 'no cumple', ruleRevision: updated.revision });
  });

  it('checks private evidence and refuses to approve after the rule extract changes', async () => {
    const scope = await createScope();
    await grant(scope, 'rule_review', 'fact_review');
    const foreignFile = await upload(scope, rupText, 'admin');
    await submit(scope, foreignFile).expect(404);
    await propose(scope, foreignFile).expect(404);
    const fileId = await upload(scope, ruleText);
    const [proposal] = (await propose(scope, fileId).expect(200)).body;
    await post(scope, 'eligibility-accreditations', {
      declaration,
      evidence: { fileId, page: 2, start: 0, end: 10 },
    }).expect(422);

    await db.query(
      "UPDATE opportunity_document_uploads SET pages = jsonb_set(pages, '{0,text}', to_jsonb('Texto alterado'::text)) WHERE file_id = $1",
      [fileId],
    );
    await reviewRule(scope, proposal.proposalId).expect(422);
    const visible = (
      await get(scope, 'eligibility-review', 'reviewer').expect(200)
    ).body;
    expect(visible.proposals[0]).toMatchObject({
      status: 'pending',
      evidenceAvailable: false,
      decisions: [],
    });
    expect(visible.proposals[0].candidate.evidence).toEqual([]);
  });

  it('binds pending accreditation to the exact span submitted for review', async () => {
    const scope = await createScope();
    await grant(scope, 'fact_review');
    const fileId = await upload(scope, rupText);
    const submission = (await submit(scope, fileId).expect(200)).body;

    // The PDF digest, extractor version and selection offsets are unchanged.
    await db.query(
      "UPDATE opportunity_document_uploads SET pages = jsonb_set(pages, '{0,text}', to_jsonb($1::text)) WHERE file_id = $2",
      [rupText.replace('1.00', '9.00'), fileId],
    );
    await reviewFact(scope, submission.id).expect(422);
    const queue = (
      await get(scope, 'eligibility-review', 'reviewer').expect(200)
    ).body;
    expect(queue.accreditations[0]).toMatchObject({
      status: 'pending',
      quote: null,
      factId: null,
      decisions: [],
    });
  });

  it('publishes JWT-protected workflow operations consistent with the versioned OpenAPI', async () => {
    const generated = (
      await request(app.getHttpServer()).get('/api-json').expect(200)
    ).body;
    const expected: typeof generated = JSON.parse(
      readFileSync(resolve(__dirname, '../../openapi.json'), 'utf8'),
    );
    const prefix = '/profiles/{profileId}/opportunities/{opportunityId}/';
    for (const [suffix, method] of [
      ['eligibility-proposals', 'post'],
      ['eligibility-review', 'get'],
      ['eligibility-proposals/{proposalId}/review', 'post'],
      ['eligibility-accreditations', 'post'],
      ['eligibility-accreditations/{submissionId}/review', 'post'],
    ] as const) {
      const operation = generated.paths[prefix + suffix][method];
      expect(operation.security).toEqual([{ bearer: [] }]);
      expect(operation).toEqual(expected.paths[prefix + suffix][method]);
    }
  });
});
