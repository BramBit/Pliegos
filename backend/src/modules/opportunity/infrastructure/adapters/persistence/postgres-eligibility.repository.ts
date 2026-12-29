import type {
  EligibilityProposalCandidate,
  EligibilityProposalRecord,
} from '../../../application/ports/eligibility-candidate-proposer.port';
import { Pool, PoolClient } from 'pg';
import {
  EligibilityRepository,
  EligibilityScope,
  EligibilitySession,
  EvaluationRecord,
  LiquidityDeclaration,
  ReviewedRule,
} from '../../../application/ports/eligibility-repository.port';
import {
  AccreditedFact,
  RequirementAssessment,
} from '../../../domain/value-objects/liquidity-assessment';
import {
  eligibilityDocumentSchema,
  liquidityDeclarationSchema,
  reviewedRuleSchema,
  verifiedLiquiditySchema,
} from '../../eligibility.schemas';

import {
  accreditationSourceSchema,
  eligibilityProposalCandidateSchema,
} from '../../eligibility-review.schemas';
import { lockEligibilityScope } from './eligibility-scope-lock';
import { findLiquidityAmendmentSignal } from '../../../domain/services/liquidity-amendment-signal';

const EVALUATION_COLUMNS = `evaluation_id AS "evaluationId", created_at AS "createdAt",
 requirement_id AS "requirementId", declaration_id AS "declarationId",
 to_char(reference_date, 'YYYY-MM-DD') AS "referenceDate", input_fingerprint AS "inputFingerprint"`;

export class PostgresEligibilityRepository implements EligibilityRepository {
  constructor(private readonly pool: Pool) {}

  async withScope<T>(
    scope: EligibilityScope,
    run: (session: EligibilitySession) => Promise<T>,
  ): Promise<T | null> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '5s'");
      const profile = await client.query(
        'SELECT id FROM profiles WHERE id = $1 AND owner_id = $2 FOR UPDATE',
        [scope.profileId, scope.ownerId],
      );
      const opportunity = profile.rowCount
        ? await client.query(
            'SELECT id FROM opportunities WHERE id = $1 FOR KEY SHARE',
            [scope.opportunityId],
          )
        : null;
      let value: T | null = null;
      if (opportunity?.rowCount) {
        await lockEligibilityScope(client, scope.ownerId, scope.opportunityId);
        value = await run(new PostgresEligibilitySession(client, scope));
      }
      await client.query('COMMIT');
      return value;
    } catch (error) {
      // Destroy the connection so PostgreSQL rolls back the entire operation.
      discard = true;
      throw error;
    } finally {
      client.release(discard);
    }
  }
}

class PostgresEligibilitySession implements EligibilitySession {
  private readonly scopeValues: readonly string[];

  constructor(
    private readonly client: PoolClient,
    private readonly scope: EligibilityScope,
  ) {
    this.scopeValues = [scope.ownerId, scope.profileId, scope.opportunityId];
  }

  async isSecopOpportunity(): Promise<boolean> {
    const { rowCount } = await this.client.query(
      "SELECT id FROM opportunities WHERE id = $1 AND source_name = 'SECOP' FOR SHARE",
      [this.scope.opportunityId],
    );
    return rowCount === 1;
  }

  async addProposals(
    proposals: readonly {
      candidate: EligibilityProposalCandidate;
      key: string;
    }[],
  ) {
    const initial: EligibilityProposalRecord[] = [];
    for (const { candidate, key } of proposals) {
      await this.client.query(
        `INSERT INTO eligibility_requirement_proposals (owner_id, profile_id, opportunity_id, proposal_key, candidate)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (owner_id, profile_id, opportunity_id, proposal_key) DO NOTHING`,
        [...this.scopeValues, key, candidate],
      );
      const { rows } = await this.client.query<
        Pick<EligibilityProposalRecord, 'proposalId' | 'status'>
      >(
        `SELECT proposal_id AS "proposalId", status FROM eligibility_requirement_proposals
         WHERE owner_id = $1 AND profile_id = $2 AND opportunity_id = $3 AND proposal_key = $4`,
        [...this.scopeValues, key],
      );
      if (!rows[0]) throw new Error('Eligibility proposal no longer available');
      if (!initial.some((entry) => entry.proposalId === rows[0].proposalId))
        initial.push({
          ...rows[0],
          indicator: candidate.indicator,
          supported: candidate.rule !== null,
        });
    }
    return initial;
  }

  async loadProposalCandidate(
    id: string,
  ): Promise<EligibilityProposalCandidate | null> {
    const { rows } = await this.client.query<{ candidate: unknown }>(
      `SELECT candidate FROM eligibility_requirement_proposals
         WHERE owner_id = $1 AND profile_id = $2 AND opportunity_id = $3
           AND proposal_id = $4 AND status <> 'rejected' FOR SHARE`,
      [...this.scopeValues, id],
    );
    return rows[0]
      ? eligibilityProposalCandidateSchema.parse(rows[0].candidate)
      : null;
  }

  async hasPendingLiquidityAmendment(): Promise<boolean> {
    const { rowCount } = await this.client.query(
      `SELECT 1 FROM eligibility_requirement_proposals
         WHERE owner_id = $1 AND opportunity_id = $2 AND profile_id IS NOT NULL AND status = 'pending'
           AND candidate ->> 'indicator' = 'liquidity'
           AND candidate -> 'evidence' @> '[{"purpose":"supersession"}]'::jsonb
         LIMIT 1 FOR SHARE`,
      [this.scope.ownerId, this.scope.opportunityId],
    );
    if (rowCount === 1) return true;

    // Older proposers could omit the amendment citation. Recheck their still
    // pending source uploads rather than reclassifying from a cropped excerpt.
    const legacy = await this.client.query<{ pages: unknown }>(
      `SELECT d.pages FROM opportunity_document_uploads d
       WHERE d.owner_id = $1 AND d.opportunity_id = $2
         AND EXISTS (
           SELECT 1 FROM eligibility_requirement_proposals p
           WHERE p.owner_id = d.owner_id AND p.opportunity_id = d.opportunity_id
             AND p.profile_id IS NOT NULL AND p.status = 'pending'
             AND (p.candidate ->> 'proposerVersion' = 'local-financial-clauses-v1'
                  OR p.candidate ->> 'proposerVersion' LIKE 'ollama-citations-v1:%')
             AND p.candidate -> 'evidence' @> jsonb_build_array(jsonb_build_object('fileId', d.file_id))
         )
       ORDER BY d.file_id LIMIT 33 FOR SHARE OF d`,
      [this.scope.ownerId, this.scope.opportunityId],
    );
    if (legacy.rows.length > 32) return true;
    return legacy.rows.some(({ pages }) => {
      const result = eligibilityDocumentSchema.shape.pages.safeParse(pages);
      return (
        !result.success ||
        result.data.some(
          (page) =>
            page.status === 'extracted' &&
            findLiquidityAmendmentSignal(page.text) !== null,
        )
      );
    });
  }

  async listRequirementIds(): Promise<readonly string[]> {
    const { rows } = await this.client.query<{ requirement_id: string }>(
      `SELECT DISTINCT requirement_id FROM eligibility_requirements
       WHERE owner_id = $1 AND opportunity_id = $2 ORDER BY requirement_id`,
      [this.scope.ownerId, this.scope.opportunityId],
    );
    return rows.map(({ requirement_id }) => requirement_id);
  }

  async loadRules(requirementId: string): Promise<readonly ReviewedRule[]> {
    const { rows } = await this.client.query<{
      revision: string;
      reviewed_by: string;
      reviewed_at: Date;
      document_coverage: ReviewedRule['documentCoverage'];
      rule: unknown;
    }>(
      `SELECT revision, reviewed_by, reviewed_at, document_coverage, rule
         FROM eligibility_requirements
         WHERE owner_id = $1 AND opportunity_id = $2 AND requirement_id = $3
         ORDER BY revision LIMIT 33 FOR SHARE`,
      [this.scope.ownerId, this.scope.opportunityId, requirementId],
    );
    if (rows.length > 32) throw new Error('Too many eligibility revisions');
    return rows.map((row) => {
      const { visuallyConfirmedPages, ...rule } = reviewedRuleSchema.parse(
        row.rule,
      );
      return {
        reviewedBy: row.reviewed_by,
        reviewedAt: row.reviewed_at.toISOString(),
        documentCoverage: row.document_coverage,
        visuallyConfirmedPages,
        candidate: {
          ...rule,
          id: requirementId,
          revision: row.revision,
          opportunityId: this.scope.opportunityId,
          review: 'reviewed',
          evidence: rule.evidence.map((ref) => ({
            ...ref,
            opportunityId: this.scope.opportunityId,
          })),
        },
      };
    });
  }

  async loadVerifiedFacts(): Promise<readonly AccreditedFact[]> {
    const { rows } = await this.client.query<{
      fact_id: string;
      fact: unknown;
      reviewEvidence: unknown;
    }>(
      `SELECT f.fact_id, f.fact,
        CASE WHEN f.fact -> 'source' -> 'anchor' IS NULL THEN
          (SELECT CASE WHEN count(*) = 1 THEN jsonb_agg(s.evidence) -> 0 END
           FROM eligibility_accreditation_submissions s
           WHERE s.fact_id = f.fact_id AND s.owner_id = f.owner_id
             AND s.profile_id = f.profile_id AND s.opportunity_id = f.opportunity_id
             AND s.status = 'approved')
        END AS "reviewEvidence"
       FROM eligibility_facts f
       WHERE f.owner_id = $1 AND f.profile_id = $2 AND f.opportunity_id = $3
         AND f.state = 'verified' AND f.revoked_at IS NULL
       ORDER BY f.fact_id LIMIT 33 FOR SHARE OF f`,
      [...this.scopeValues],
    );
    if (rows.length > 32) throw new Error('Too many accredited facts');
    return rows.map((row) => {
      const {
        subjectId,
        periodEnd,
        reportedRatio,
        currentLiabilitiesCop,
        source,
        ...accreditation
      } = verifiedLiquiditySchema.parse(row.fact);
      const recorded = accreditationSourceSchema.safeParse(
        row.reviewEvidence,
      ).data;
      // The linked approval contains the original anchor for older facts. If
      // it cannot be tied to the exact original citation, leave it unanchored.
      const anchor =
        source.anchor ??
        (recorded &&
        recorded.fileId === source.fileId &&
        recorded.sha256 === source.sha256 &&
        recorded.page === source.page
          ? {
              start: recorded.start,
              end: recorded.end,
              quoteSha256: recorded.quoteSha256,
              extractorVersion: recorded.extractorVersion,
            }
          : undefined);
      return {
        id: row.fact_id,
        profileId: this.scope.profileId,
        subjectId,
        periodEnd,
        indicator: 'liquidity',
        unit: 'ratio',
        value: { reportedRatio, currentLiabilitiesCop },
        accreditation: {
          state: 'verified',
          ...accreditation,
          source: { ...source, anchor },
        },
      };
    });
  }

  async addDeclaration(
    input: LiquidityDeclaration,
    key: string,
  ): Promise<AccreditedFact> {
    const result = await this.client.query<{ fact_id: string }>(
      `INSERT INTO eligibility_facts (owner_id, profile_id, opportunity_id, state, declaration_key, fact)
       VALUES ($1, $2, $3, 'self_declared', $4, $5)
       ON CONFLICT (owner_id, profile_id, opportunity_id, declaration_key) DO NOTHING RETURNING fact_id`,
      [...this.scopeValues, key, input],
    );
    if (result.rows[0]) return this.declaration(result.rows[0].fact_id, input);
    const { rows } = await this.client.query<{
      fact_id: string;
      fact: unknown;
    }>(
      `SELECT fact_id, fact FROM eligibility_facts
       WHERE owner_id = $1 AND profile_id = $2 AND opportunity_id = $3
         AND declaration_key = $4 AND state = 'self_declared' FOR SHARE`,
      [...this.scopeValues, key],
    );
    if (!rows[0]) throw new Error('Declaration no longer available');
    return this.declaration(
      rows[0].fact_id,
      liquidityDeclarationSchema.parse(rows[0].fact),
    );
  }

  async loadDeclaration(id: string): Promise<AccreditedFact | null> {
    const { rows } = await this.client.query<{
      fact_id: string;
      fact: unknown;
    }>(
      `SELECT fact_id, fact FROM eligibility_facts
       WHERE owner_id = $1 AND profile_id = $2 AND opportunity_id = $3
         AND fact_id = $4 AND state = 'self_declared' FOR SHARE`,
      [...this.scopeValues, id],
    );
    const row = rows[0];
    return row
      ? this.declaration(
          row.fact_id,
          liquidityDeclarationSchema.parse(row.fact),
        )
      : null;
  }

  private declaration(id: string, input: LiquidityDeclaration): AccreditedFact {
    return {
      id,
      profileId: this.scope.profileId,
      subjectId: this.scope.profileId,
      indicator: 'liquidity',
      unit: 'ratio',
      periodEnd: input.periodEnd,
      value: {
        reportedRatio: input.reportedRatio,
        currentLiabilitiesCop: input.currentLiabilitiesCop,
      },
      accreditation: { state: 'self_declared' },
    };
  }

  async loadDocuments(fileIds: readonly string[]) {
    const { rows } = await this.client.query(
      `SELECT file_id AS "fileId", sha256, official_document_id AS "officialDocumentId",
        status, page_count AS "pageCount", extractor_version AS "extractorVersion", pages, limitations
       FROM opportunity_document_uploads
       WHERE owner_id = $1 AND opportunity_id = $2 AND file_id = ANY($3::uuid[])
       ORDER BY file_id FOR SHARE`,
      [this.scope.ownerId, this.scope.opportunityId, fileIds],
    );
    return rows.map((row) => eligibilityDocumentSchema.parse(row));
  }

  async findEvaluation(id: string): Promise<EvaluationRecord | null> {
    const { rows } = await this.client.query<EvaluationRecord>(
      `SELECT ${EVALUATION_COLUMNS} FROM eligibility_evaluations
       WHERE owner_id = $1 AND profile_id = $2 AND opportunity_id = $3 AND evaluation_id = $4`,
      [...this.scopeValues, id],
    );
    return rows[0] ?? null;
  }

  async saveEvaluation(
    declarationId: string | null,
    fingerprint: string,
    result: RequirementAssessment,
  ): Promise<EvaluationRecord> {
    const { evidenceUsed, factEvidenceUsed, ...assessment } = result;
    const snapshot = {
      ...assessment,
      evidenceUsed: evidenceUsed.map(
        ({ quote: _quote, ...reference }) => reference,
      ),
      factEvidenceUsed: factEvidenceUsed.map(
        ({ quote: _quote, ...reference }) => reference,
      ),
    };
    const inserted = await this.client.query<EvaluationRecord>(
      `INSERT INTO eligibility_evaluations (owner_id, profile_id, opportunity_id, requirement_id,
        declaration_id, reference_date, input_fingerprint, evaluator_version, assessment)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (owner_id, profile_id, opportunity_id, input_fingerprint) DO NOTHING
       RETURNING ${EVALUATION_COLUMNS}`,
      [
        ...this.scopeValues,
        result.requirementId,
        declarationId,
        result.referenceDate,
        fingerprint,
        result.evaluatorVersion,
        snapshot,
      ],
    );
    if (inserted.rows[0]) return inserted.rows[0];
    const { rows } = await this.client.query<EvaluationRecord>(
      `SELECT ${EVALUATION_COLUMNS} FROM eligibility_evaluations
       WHERE owner_id = $1 AND profile_id = $2 AND opportunity_id = $3 AND input_fingerprint = $4`,
      [...this.scopeValues, fingerprint],
    );
    if (!rows[0]) throw new Error('Evaluation no longer available');
    return rows[0];
  }
}
