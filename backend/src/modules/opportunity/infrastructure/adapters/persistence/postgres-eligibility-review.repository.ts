import type { Pool, PoolClient } from 'pg';
import type { LiquidityDeclaration } from '../../../application/ports/eligibility-repository.port';
import type {
  AccreditationStatus,
  AccreditationSource,
  AccreditationSubmission,
  ApprovedRulePayload,
  AuditDecision,
  EligibilityProposal,
  EligibilityReviewOperation,
  EligibilityReviewRepository,
  EligibilityReviewSession,
  ProposalStatus,
  ReviewAccess,
  ReviewActorScope,
  ReviewedFactPayload,
  ReviewResult,
  ReviewRevision,
  ReviewTarget,
} from '../../../application/ports/eligibility-review.port';
import { ELIGIBILITY_REVIEW_OPERATIONS } from '../../../application/ports/eligibility-review.port';
import {
  accreditationSourceSchema,
  eligibilityProposalCandidateSchema,
} from '../../eligibility-review.schemas';
import {
  eligibilityDocumentSchema,
  liquidityDeclarationSchema,
} from '../../eligibility.schemas';

import { lockEligibilityScope } from './eligibility-scope-lock';

interface ProposalRow {
  proposal_id: string;
  candidate: unknown;
  status: ProposalStatus;
  requirement_id: string | null;
  revision: string | null;
}

interface SubmissionRow {
  submission_id: string;
  declaration: unknown;
  evidence: unknown;
  status: AccreditationStatus;
  fact_id: string | null;
}

interface DecisionRow {
  decision_id: string;
  actor_id: string;
  decision: AuditDecision['decision'];
  reason: string;
  decided_at: Date;
}

function mapProposal(row: ProposalRow): EligibilityProposal {
  return {
    id: row.proposal_id,
    candidate: eligibilityProposalCandidateSchema.parse(row.candidate),
    status: row.status,
    requirementId: row.requirement_id,
    revision: row.revision,
  };
}

function mapSubmission(row: SubmissionRow): AccreditationSubmission {
  return {
    id: row.submission_id,
    declaration: liquidityDeclarationSchema.parse(row.declaration),
    evidence: accreditationSourceSchema.parse(row.evidence),
    status: row.status,
    factId: row.fact_id,
  };
}

function mapAudit(row: DecisionRow): AuditDecision {
  return {
    id: row.decision_id,
    actorId: row.actor_id,
    decision: row.decision,
    reason: row.reason,
    decidedAt: row.decided_at.toISOString(),
  };
}

export class PostgresEligibilityReviewRepository
  implements EligibilityReviewRepository
{
  constructor(private readonly pool: Pool) {}

  async withAccess<T>(
    scope: ReviewActorScope,
    access: ReviewAccess,
    run: (session: EligibilityReviewSession) => Promise<ReviewResult<T>>,
  ): Promise<ReviewResult<T>> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '5s'");
      const result = await this.runScoped(client, scope, access, run);
      await client.query(result.ok ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (error) {
      discard = true;
      throw error;
    } finally {
      client.release(discard);
    }
  }

  private async runScoped<T>(
    client: PoolClient,
    scope: ReviewActorScope,
    access: ReviewAccess,
    run: (session: EligibilityReviewSession) => Promise<ReviewResult<T>>,
  ): Promise<ReviewResult<T>> {
    // Use the same lock and ordering as evaluation to serialize decisions with
    // evaluation snapshots. The grant is locked until the decision commits.
    const { rows } = await client.query<{ owner_id: string }>(
      `SELECT p.owner_id FROM profiles p WHERE p.id = $1 AND (
         p.owner_id = $2::text OR EXISTS (
           SELECT 1 FROM eligibility_reviewer_grants g WHERE g.profile_id = p.id
             AND g.owner_id::text = p.owner_id AND g.reviewer_id = $2::uuid
             AND g.opportunity_id = $3 AND g.revoked_at IS NULL
         )
       ) FOR UPDATE`,
      [scope.profileId, scope.actorId, scope.opportunityId],
    );
    const ownerId = rows[0]?.owner_id;
    if (!ownerId || (access === 'owner' && ownerId !== scope.actorId)) {
      return { ok: false, error: 'not_found' };
    }
    const opportunity = await client.query(
      "SELECT id FROM opportunities WHERE id = $1 AND source_name = 'SECOP' FOR KEY SHARE",
      [scope.opportunityId],
    );
    if (!opportunity.rowCount) return { ok: false, error: 'not_found' };
    const isOwner = ownerId === scope.actorId;
    if (isOwner && access !== 'owner' && access !== 'read') {
      return { ok: false, error: 'forbidden' };
    }
    await lockEligibilityScope(client, ownerId, scope.opportunityId);
    const operations = isOwner
      ? ELIGIBILITY_REVIEW_OPERATIONS
      : (
          await client.query<{ operation: EligibilityReviewOperation }>(
            `SELECT operation FROM eligibility_reviewer_grants
           WHERE owner_id = $1 AND profile_id = $2 AND opportunity_id = $3 AND reviewer_id = $4
             AND revoked_at IS NULL FOR SHARE`,
            [ownerId, scope.profileId, scope.opportunityId, scope.actorId],
          )
        ).rows.map(({ operation }) => operation);
    if (!operations.length) return { ok: false, error: 'not_found' };
    if (
      access !== 'owner' &&
      access !== 'read' &&
      !operations.includes(access)
    ) {
      return { ok: false, error: 'forbidden' };
    }
    return run(
      new PostgresEligibilityReviewSession(client, scope, ownerId, operations),
    );
  }
}

const SCOPE = 'owner_id = $1 AND profile_id = $2 AND opportunity_id = $3';
const PROPOSAL_FIELDS =
  'proposal_id, candidate, status, requirement_id, revision';
const SUBMISSION_FIELDS =
  'submission_id, declaration, evidence, status, fact_id';
const AUDIT_FIELDS = 'decision_id, actor_id, decision, reason, decided_at';

function reviewTargetColumn({
  kind,
}: ReviewTarget): 'proposal_id' | 'submission_id' {
  return kind === 'rule_review' ? 'proposal_id' : 'submission_id';
}

class PostgresEligibilityReviewSession implements EligibilityReviewSession {
  private readonly values: [string, string, string];

  constructor(
    private readonly client: PoolClient,
    private readonly scope: ReviewActorScope,
    private readonly ownerId: string,
    readonly operations: readonly EligibilityReviewOperation[],
  ) {
    this.values = [ownerId, scope.profileId, scope.opportunityId];
  }

  async listProposals(page: number): Promise<readonly EligibilityProposal[]> {
    const { rows } = await this.client.query<ProposalRow>(
      `SELECT ${PROPOSAL_FIELDS} FROM eligibility_requirement_proposals WHERE ${SCOPE}
       ORDER BY created_at DESC, proposal_id DESC LIMIT 25 OFFSET $4`,
      [...this.values, (page - 1) * 25],
    );
    return rows.map(mapProposal);
  }

  async listSubmissions(
    page: number,
  ): Promise<readonly AccreditationSubmission[]> {
    const { rows } = await this.client.query<SubmissionRow>(
      `SELECT ${SUBMISSION_FIELDS} FROM eligibility_accreditation_submissions WHERE ${SCOPE}
       ORDER BY created_at DESC, submission_id DESC LIMIT 25 OFFSET $4`,
      [...this.values, (page - 1) * 25],
    );
    return rows.map(mapSubmission);
  }

  async proposal(id: string): Promise<EligibilityProposal | null> {
    const { rows } = await this.client.query<ProposalRow>(
      `SELECT ${PROPOSAL_FIELDS} FROM eligibility_requirement_proposals
       WHERE ${SCOPE} AND proposal_id = $4 FOR UPDATE`,
      [...this.values, id],
    );
    return rows[0] ? mapProposal(rows[0]) : null;
  }

  async submission(id: string): Promise<AccreditationSubmission | null> {
    const { rows } = await this.client.query<SubmissionRow>(
      `SELECT ${SUBMISSION_FIELDS} FROM eligibility_accreditation_submissions
       WHERE ${SCOPE} AND submission_id = $4 FOR UPDATE`,
      [...this.values, id],
    );
    return rows[0] ? mapSubmission(rows[0]) : null;
  }

  async loadDocuments(ids: readonly string[]) {
    if (!ids.length) return [];
    const { rows } = await this.client.query(
      `SELECT file_id AS "fileId", sha256, official_document_id AS "officialDocumentId",
        status, page_count AS "pageCount", extractor_version AS "extractorVersion", pages, limitations
       FROM opportunity_document_uploads
       WHERE owner_id = $1 AND opportunity_id = $2 AND file_id = ANY($3::uuid[])
       ORDER BY file_id FOR SHARE`,
      [this.ownerId, this.scope.opportunityId, ids],
    );
    return rows.map((row) => eligibilityDocumentSchema.parse(row));
  }

  async addSubmission(
    declaration: LiquidityDeclaration,
    evidence: AccreditationSource,
    key: string,
  ): Promise<AccreditationSubmission> {
    const result = await this.client.query<SubmissionRow>(
      `INSERT INTO eligibility_accreditation_submissions (owner_id, profile_id, opportunity_id,
        submission_key, declaration, evidence) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (owner_id, profile_id, opportunity_id, submission_key) DO NOTHING
       RETURNING ${SUBMISSION_FIELDS}`,
      [...this.values, key, declaration, evidence],
    );
    if (result.rows[0]) return mapSubmission(result.rows[0]);
    const { rows } = await this.client.query<SubmissionRow>(
      `SELECT ${SUBMISSION_FIELDS} FROM eligibility_accreditation_submissions
       WHERE ${SCOPE} AND submission_key = $4`,
      [...this.values, key],
    );
    if (!rows[0])
      throw new Error('Accreditation submission no longer available');
    return mapSubmission(rows[0]);
  }

  async activeReplacement(
    proposalId: string,
  ): Promise<ReviewResult<ReviewRevision>> {
    // A reviewer acts through the authorized destination profile. Only an
    // already-published proposal can be selected from another profile, and
    // only from the same owner and opportunity as the shared rule.
    const previous = await this.client.query<
      Pick<ProposalRow, 'status' | 'requirement_id' | 'revision'>
    >(
      `SELECT status, requirement_id, revision FROM eligibility_requirement_proposals
       WHERE owner_id = $1 AND opportunity_id = $3 AND proposal_id = $4
         AND (profile_id = $2 OR status = 'approved')`,
      [...this.values, proposalId],
    );
    const proposal = previous.rows[0];
    if (!proposal) return { ok: false, error: 'not_found' };
    if (
      proposal.status !== 'approved' ||
      !proposal.requirement_id ||
      !proposal.revision
    )
      return { ok: false, error: 'conflict' };
    const { rows } = await this.client.query<{
      requirement_id: string;
      revision: string;
    }>(
      `SELECT requirement_id, revision FROM eligibility_requirements
       WHERE owner_id = $1 AND opportunity_id = $2 AND requirement_id = $3 AND revision = $4
         AND rule->>'applicability' = 'applicable'
         AND (SELECT count(*) FROM eligibility_requirements
              WHERE owner_id = $1 AND opportunity_id = $2 AND requirement_id = $3) < 32
       FOR UPDATE`,
      [
        this.ownerId,
        this.scope.opportunityId,
        proposal.requirement_id,
        proposal.revision,
      ],
    );
    const predecessor = rows[0];
    return predecessor
      ? {
          ok: true,
          value: {
            requirementId: predecessor.requirement_id,
            revision: predecessor.revision,
          },
        }
      : { ok: false, error: 'conflict' };
  }

  async publishRule(
    revision: ReviewRevision,
    rule: ApprovedRulePayload,
  ): Promise<void> {
    const values = [
      this.ownerId,
      this.scope.opportunityId,
      revision.requirementId,
    ];
    if (rule.supersedesRevision) {
      const update = await this.client.query(
        `UPDATE eligibility_requirements SET rule = jsonb_set(rule, '{applicability}', '"superseded"')
         WHERE owner_id = $1 AND opportunity_id = $2 AND requirement_id = $3
           AND revision = $4 AND rule->>'applicability' = 'applicable'`,
        [...values, rule.supersedesRevision],
      );
      if (update.rowCount !== 1)
        throw new Error('Active predecessor changed during review');
    }
    await this.client.query(
      `INSERT INTO eligibility_requirements (owner_id, opportunity_id, requirement_id,
        revision, reviewed_by, document_coverage, rule)
       VALUES ($1, $2, $3, $4, $5, 'complete', $6)`,
      [...values, revision.revision, this.scope.actorId, rule],
    );
  }

  async approveFact(fact: ReviewedFactPayload): Promise<string | null> {
    const { rows } = await this.client.query<{ fact_id: string }>(
      `INSERT INTO eligibility_facts (owner_id, profile_id, opportunity_id, state, fact)
       SELECT $1::uuid, $2::varchar, $3::varchar, 'verified', $4::jsonb || jsonb_build_object(
         'subjectId', $2::varchar, 'verifiedBy', $5::text, 'verifiedAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')
       )
       WHERE (SELECT count(*) FROM eligibility_facts WHERE ${SCOPE} AND state = 'verified' AND revoked_at IS NULL) < 32
       RETURNING fact_id`,
      [...this.values, fact, this.scope.actorId],
    );
    return rows[0]?.fact_id ?? null;
  }

  async revokeFact(id: string): Promise<boolean> {
    const result = await this.client.query(
      `UPDATE eligibility_facts SET revoked_at = now()
       WHERE ${SCOPE} AND fact_id = $4 AND state = 'verified' AND revoked_at IS NULL`,
      [...this.values, id],
    );
    return result.rowCount === 1;
  }

  async setProposalState(
    id: string,
    revision: ReviewRevision | null,
  ): Promise<void> {
    await this.client.query(
      `UPDATE eligibility_requirement_proposals SET status = $5, requirement_id = $6, revision = $7
       WHERE ${SCOPE} AND proposal_id = $4`,
      [
        ...this.values,
        id,
        revision ? 'approved' : 'rejected',
        revision?.requirementId ?? null,
        revision?.revision ?? null,
      ],
    );
  }

  async setSubmissionState(
    id: string,
    state: Exclude<AccreditationStatus, 'pending'>,
    factId: string | null,
  ): Promise<void> {
    await this.client.query(
      `UPDATE eligibility_accreditation_submissions SET status = $5, fact_id = $6
       WHERE ${SCOPE} AND submission_id = $4`,
      [...this.values, id, state, factId],
    );
  }

  async decisions(target: ReviewTarget): Promise<readonly AuditDecision[]> {
    const { rows } = await this.client.query<DecisionRow>(
      `SELECT ${AUDIT_FIELDS} FROM eligibility_review_decisions
       WHERE ${reviewTargetColumn(target)} = $1 ORDER BY decided_at, decision_id`,
      [target.id],
    );
    return rows.map(mapAudit);
  }

  async previousDecision(
    target: ReviewTarget,
    key: string,
  ): Promise<AuditDecision | null> {
    const { rows } = await this.client.query<DecisionRow>(
      `SELECT ${AUDIT_FIELDS} FROM eligibility_review_decisions
       WHERE ${reviewTargetColumn(target)} = $1 AND input_key = $2`,
      [target.id, key],
    );
    return rows[0] ? mapAudit(rows[0]) : null;
  }

  async addDecision(
    target: ReviewTarget,
    decision: AuditDecision['decision'],
    reason: string,
    key: string,
  ): Promise<AuditDecision> {
    const { rows } = await this.client.query<DecisionRow>(
      `INSERT INTO eligibility_review_decisions (${reviewTargetColumn(target)}, actor_id, decision, reason, input_key)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${AUDIT_FIELDS}`,
      [target.id, this.scope.actorId, decision, reason, key],
    );
    return mapAudit(rows[0]);
  }
}
