import { createHash } from 'node:crypto';
import { confirmedZeroLiabilityBehavior } from '../../domain/services/zero-liability-clause';
import {
  compareDeclaredLiquidity,
  evaluateLiquidity,
  LIQUIDITY_EVALUATOR_VERSION,
} from '../../domain/services/liquidity-evaluator';
import {
  AccreditedFact,
  EvaluateLiquidityInput,
  EvidencePage,
  RequirementAssessment,
  PreliminaryLiquidityComparison,
  DocumentEvidenceRef,
} from '../../domain/value-objects/liquidity-assessment';
import {
  EligibilityRepository,
  EligibilityScope,
  EligibilitySession,
  EvaluationRecord,
  LiquidityDeclaration,
  ReviewedRule,
} from '../ports/eligibility-repository.port';

type EvaluationView =
  | { readonly status: 'current'; readonly assessment: RequirementAssessment }
  | { readonly status: 'stale'; readonly assessment: null };

export type ParticipationEvaluation = EvaluationView & {
  readonly evaluationId: string;
  readonly requirementId: string;
  readonly referenceDate: string;
  readonly createdAt: string;
};

function digest(data: unknown): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function view(
  record: EvaluationRecord,
  assessment: RequirementAssessment | null,
): ParticipationEvaluation {
  const metadata = {
    evaluationId: record.evaluationId,
    requirementId: record.requirementId,
    referenceDate: record.referenceDate,
    createdAt: record.createdAt.toISOString(),
  };
  return assessment === null
    ? { ...metadata, status: 'stale', assessment: null }
    : { ...metadata, status: 'current', assessment };
}

export class EvaluateParticipationRequirement {
  constructor(private readonly repository: EligibilityRepository) {}

  comparePreliminary(
    scope: EligibilityScope,
    proposalId: string,
    declaration: LiquidityDeclaration,
  ): Promise<{
    proposalId: string;
    comparison: PreliminaryLiquidityComparison | null;
    citations: readonly DocumentEvidenceRef[];
  } | null> {
    return this.repository.withScope(scope, async (session) => {
      const candidate = await session.loadProposalCandidate(proposalId);
      if (!candidate) return null;
      const documents = await session.loadDocuments([
        ...new Set(candidate.evidence.map(({ fileId }) => fileId)),
      ]);
      const citations = candidate.evidence.flatMap((ref) => {
        const document = documents.find(({ fileId }) => ref.fileId === fileId);
        const page = document?.pages.find(
          ({ pageNumber }) => pageNumber === ref.page,
        );
        return document?.status === 'extracted' &&
          document.sha256 === ref.sha256 &&
          document.extractorVersion === ref.extractorVersion &&
          document.officialDocumentId === ref.officialDocumentId &&
          page?.status === 'extracted' &&
          page.extractionMethod === 'digital' &&
          page.text.slice(ref.start, ref.end) === ref.quote
          ? [{ ...ref, opportunityId: scope.opportunityId }]
          : [];
      });
      const comparable =
        candidate.indicator === 'liquidity' &&
        candidate.applicantKind === 'individual_colombian_company' &&
        citations.length === candidate.evidence.length;
      const rule = candidate.rule && {
        ...candidate.rule,
        zeroCurrentLiabilities:
          candidate.rule.zeroCurrentLiabilities === 'explicitly_complies'
            ? confirmedZeroLiabilityBehavior(
                citations,
                documents.flatMap(({ pages }) => pages),
              )
            : candidate.rule.zeroCurrentLiabilities,
      };
      return {
        proposalId,
        comparison:
          comparable && rule
            ? compareDeclaredLiquidity(rule, declaration)
            : null,
        citations,
      };
    });
  }

  listRequirements(scope: EligibilityScope): Promise<readonly string[] | null> {
    return this.repository.withScope(scope, (session) =>
      session.listRequirementIds(),
    );
  }

  execute(
    scope: EligibilityScope,
    input: {
      readonly requirementId: string;
      readonly referenceDate: string;
      readonly declaration?: LiquidityDeclaration;
    },
  ): Promise<ParticipationEvaluation | null> {
    return this.repository.withScope(scope, async (session) => {
      const rules = await session.loadRules(input.requirementId);
      if (!rules.length) return null;
      const declaration = input.declaration
        ? await session.addDeclaration(
            input.declaration,
            digest(input.declaration),
          )
        : null;
      const data = await this.prepare(
        session,
        scope,
        input,
        rules,
        declaration,
      );
      const assessment = evaluateLiquidity(data.input);
      const record = await session.saveEvaluation(
        declaration?.id ?? null,
        data.fingerprint,
        assessment,
      );
      return view(record, assessment);
    });
  }

  get(
    scope: EligibilityScope,
    evaluationId: string,
  ): Promise<ParticipationEvaluation | null> {
    return this.repository.withScope(scope, async (session) => {
      const record = await session.findEvaluation(evaluationId);
      if (!record) return null;
      const rules = await session.loadRules(record.requirementId);
      const declaration = record.declarationId
        ? await session.loadDeclaration(record.declarationId)
        : null;
      if (!rules.length || (record.declarationId && !declaration))
        return view(record, null);
      const data = await this.prepare(
        session,
        scope,
        record,
        rules,
        declaration,
      );
      return view(
        record,
        record.inputFingerprint === data.fingerprint
          ? evaluateLiquidity(data.input)
          : null,
      );
    });
  }

  private async prepare(
    session: EligibilitySession,
    scope: EligibilityScope,
    input: Pick<EvaluateLiquidityInput, 'requirementId' | 'referenceDate'>,
    rules: readonly ReviewedRule[],
    declaration: AccreditedFact | null,
  ) {
    const pendingAmendment = await session.hasPendingLiquidityAmendment();
    const facts = [...(await session.loadVerifiedFacts())];
    if (declaration) facts.push(declaration);
    const sources = rules.flatMap(({ candidate }) => candidate.evidence);
    // Include the full extracted text of documents used to claim a zero-liability
    // exception so the evaluator can detect contradictory clauses on other pages.
    const zeroExceptionFiles = new Set(
      rules.flatMap(({ candidate }) =>
        candidate.applicability === 'applicable' &&
        candidate.rule.zeroCurrentLiabilities === 'explicitly_complies'
          ? candidate.evidence.map(({ fileId }) => fileId)
          : [],
      ),
    );
    const refs = [
      ...sources,
      ...facts.flatMap(({ accreditation }) =>
        accreditation.state === 'verified' ? [accreditation.source] : [],
      ),
    ];
    const documents = await session.loadDocuments(
      [...new Set(refs.map(({ fileId }) => fileId))].sort(),
    );
    const pages: EvidencePage[] = [];
    for (const document of documents) {
      // The BE-07 status can be "extracted" on a historical upload with page gaps.
      const complete =
        document.status === 'extracted' &&
        document.pageCount !== null &&
        new Set(document.pages.map(({ pageNumber }) => pageNumber)).size ===
          document.pageCount &&
        document.pages.length === document.pageCount &&
        document.pages.every(
          ({ pageNumber }) =>
            pageNumber >= 1 && pageNumber <= (document.pageCount ?? 0),
        ) &&
        document.limitations.every(
          (limitation) => limitation === 'no_text_layer',
        );
      for (const page of document.pages) {
        if (
          !zeroExceptionFiles.has(document.fileId) &&
          !refs.some(
            (ref) =>
              ref.fileId === document.fileId && ref.page === page.pageNumber,
          )
        )
          continue;
        pages.push({
          fileId: document.fileId,
          sha256: document.sha256,
          digestOf: 'original_pdf',
          officialDocumentId: document.officialDocumentId,
          page: page.pageNumber,
          pageCount: document.pageCount,
          text: page.text,
          status: complete ? page.status : 'partial',
          extractionMethod: page.extractionMethod,
          extractorVersion: document.extractorVersion,
          visuallyConfirmed: rules.some(
            ({ candidate, visuallyConfirmedPages }) =>
              candidate.applicability === 'applicable' &&
              visuallyConfirmedPages.some(
                (confirmation) =>
                  confirmation.fileId === document.fileId &&
                  confirmation.page === page.pageNumber,
              ) &&
              candidate.evidence.some(
                (ref) =>
                  ref.fileId === document.fileId &&
                  ref.page === page.pageNumber &&
                  ref.sha256 === document.sha256 &&
                  ref.extractorVersion === document.extractorVersion &&
                  ref.contentMatch === 'verified' &&
                  page.text.slice(ref.start, ref.end) === ref.quote,
              ),
          ),
        });
      }
    }
    const candidates = rules.map(({ candidate }) => ({
      ...candidate,
      evidence: candidate.evidence.map((ref) => {
        const document = documents.find(({ fileId }) => fileId === ref.fileId);
        // Index membership alone does not verify the PDF. The trusted review must also
        // bind the exact upload and all its observed provenance.
        return ref.officialDocumentId === (document?.officialDocumentId ?? null)
          ? ref
          : { ...ref, contentMatch: 'unverified' as const };
      }),
    }));
    const applicable = rules.filter(
      ({ candidate }) => candidate.applicability === 'applicable',
    );
    const ruleFilesIncomplete = applicable.some(({ candidate }) =>
      candidate.evidence.some(
        (ref) =>
          !pages.some(
            (page) =>
              page.fileId === ref.fileId &&
              page.page === ref.page &&
              page.status === 'extracted',
          ),
      ),
    );
    const evaluationInput: EvaluateLiquidityInput = {
      requirementId: input.requirementId,
      referenceDate: input.referenceDate,
      opportunityId: scope.opportunityId,
      profileId: scope.profileId,
      subjectId: scope.profileId,
      applicantKind: 'individual_colombian_company',
      candidates,
      facts,
      pages,
      documentCoverage:
        pendingAmendment || applicable.length !== 1
          ? 'unresolved'
          : ruleFilesIncomplete && applicable[0].documentCoverage === 'complete'
            ? 'incomplete'
            : applicable[0].documentCoverage,
    };
    const fingerprint = digest({
      evaluatorVersion: LIQUIDITY_EVALUATOR_VERSION,
      rules,
      input: evaluationInput,
    });
    return { input: evaluationInput, fingerprint };
  }
}
