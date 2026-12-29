import { createHash } from 'node:crypto';
import { findLiquidityAmendmentSignal } from '../../domain/services/liquidity-amendment-signal';
import { confirmedZeroLiabilityBehavior } from '../../domain/services/zero-liability-clause';
import type {
  AccreditationEvidence,
  AccreditationReviewDecision,
  AccreditationSource,
  AccreditationStatus,
  AuditDecision,
  EligibilityProposal,
  EligibilityReviewRepository,
  EligibilityReviewSession,
  ReviewActorScope,
  ReviewError,
  ReviewResult,
  ReviewRevision,
  ReviewTarget,
  RuleReviewDecision,
} from '../ports/eligibility-review.port';
import type {
  EligibilityDocument,
  LiquidityDeclaration,
} from '../ports/eligibility-repository.port';

function approved<T>(value: T): ReviewResult<T> {
  return { ok: true, value };
}

function rejected(error: ReviewError): ReviewResult<never> {
  return { ok: false, error };
}

function fingerprint(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function quoteHash(quote: string): string {
  return createHash('sha256').update(quote).digest('hex');
}

function resolvePage(
  document: EligibilityDocument,
  ref: AccreditationEvidence,
) {
  if (
    document.status !== 'extracted' ||
    document.pageCount === null ||
    document.limitations.some((item) => item !== 'no_text_layer') ||
    document.pages.length !== document.pageCount ||
    new Set(document.pages.map(({ pageNumber }) => pageNumber)).size !==
      document.pageCount ||
    document.pages.some(
      ({ pageNumber }) =>
        pageNumber < 1 || pageNumber > (document.pageCount ?? 0),
    )
  ) {
    return null;
  }
  const page = document.pages.find((item) => item.pageNumber === ref.page);
  if (page?.status !== 'extracted' || ref.end > page.text.length) return null;
  const quote = page.text.slice(ref.start, ref.end);
  return quote.trim()
    ? { quote, needsVisualConfirmation: page.extractionMethod !== 'digital' }
    : null;
}

function resolveCitation(
  documents: readonly EligibilityDocument[],
  ref: EligibilityProposal['candidate']['evidence'][number],
) {
  const document = documents.find(({ fileId }) => fileId === ref.fileId);
  if (
    !document ||
    document.sha256 !== ref.sha256 ||
    document.extractorVersion !== ref.extractorVersion ||
    document.officialDocumentId !== ref.officialDocumentId
  ) {
    return null;
  }
  const page = resolvePage(document, ref);
  return page?.quote === ref.quote ? page : null;
}

function resolveAccreditation(
  document: EligibilityDocument | undefined,
  source: AccreditationSource,
) {
  if (
    !document ||
    document.sha256 !== source.sha256 ||
    source.extractorVersion === null ||
    document.extractorVersion !== source.extractorVersion
  )
    return null;
  const page = resolvePage(document, source);
  // The current evaluator has no explicit visual-confirmation channel for RUP.
  return page &&
    !page.needsVisualConfirmation &&
    quoteHash(page.quote) === source.quoteSha256
    ? page.quote
    : null;
}

function isCompatible({ candidate }: EligibilityProposal) {
  return (
    candidate.indicator === 'liquidity' &&
    candidate.rule !== null &&
    (candidate.applicantKind === null ||
      candidate.applicantKind === 'individual_colombian_company')
  );
}

export class ReviewEligibilityEvidence {
  constructor(private readonly repository: EligibilityReviewRepository) {}

  read(scope: ReviewActorScope, page: number) {
    return this.repository.withAccess(scope, 'read', async (session) => {
      const proposals = session.operations.includes('rule_review')
        ? await session.listProposals(page)
        : [];
      const submissions = session.operations.includes('fact_review')
        ? await session.listSubmissions(page)
        : [];
      const ids = new Set(submissions.map(({ evidence }) => evidence.fileId));
      for (const proposal of proposals) {
        for (const { fileId } of proposal.candidate.evidence) ids.add(fileId);
      }
      const documents = await session.loadDocuments([...ids]);
      return approved({
        proposals: await Promise.all(
          proposals.map(async (proposal) => {
            const evidence = proposal.candidate.evidence.filter(
              (ref) => resolveCitation(documents, ref) !== null,
            );
            return {
              ...proposal,
              compatible: isCompatible(proposal),
              evidenceAvailable:
                evidence.length === proposal.candidate.evidence.length,
              candidate: { ...proposal.candidate, evidence },
              decisions: await session.decisions({
                kind: 'rule_review',
                id: proposal.id,
              }),
            };
          }),
        ),
        accreditations: await Promise.all(
          submissions.map(async (submission) => {
            const document = documents.find(
              ({ fileId }) => fileId === submission.evidence.fileId,
            );
            return {
              ...submission,
              quote: resolveAccreditation(document, submission.evidence),
              decisions: await session.decisions({
                kind: 'fact_review',
                id: submission.id,
              }),
            };
          }),
        ),
      });
    });
  }

  submitAccreditation(
    scope: ReviewActorScope,
    declaration: LiquidityDeclaration,
    evidence: AccreditationEvidence,
  ) {
    return this.repository.withAccess(scope, 'owner', async (session) => {
      const [document] = await session.loadDocuments([evidence.fileId]);
      if (!document) return rejected('not_found');
      const page = resolvePage(document, evidence);
      if (
        !page ||
        page.needsVisualConfirmation ||
        document.extractorVersion === null
      )
        return rejected('invalid_evidence');
      const source = {
        ...evidence,
        sha256: document.sha256,
        quoteSha256: quoteHash(page.quote),
        extractorVersion: document.extractorVersion,
      };
      const submission = await session.addSubmission(
        declaration,
        source,
        fingerprint({ declaration, source }),
      );
      return approved({ id: submission.id, status: submission.status });
    });
  }

  reviewProposal(
    scope: ReviewActorScope,
    id: string,
    input: RuleReviewDecision,
  ) {
    return this.repository.withAccess(scope, 'rule_review', async (session) => {
      const proposal = await session.proposal(id);
      if (!proposal) return rejected('not_found');
      const target: ReviewTarget = { kind: 'rule_review', id };
      const key = fingerprint({ reviewer: scope.actorId, input });
      if (proposal.status !== 'pending') {
        const prior = await session.previousDecision(target, key);
        return prior
          ? approved({
              id,
              status: proposal.status,
              requirementId: proposal.requirementId,
              revision: proposal.revision,
              audit: prior,
            })
          : rejected('conflict');
      }
      let published: ReviewRevision | null = null;
      if (input.decision === 'approve') {
        const result = await this.publishRule(session, proposal, input);
        if (!result.ok) return result;
        published = result.value;
      }
      await session.setProposalState(id, published);
      const audit = await session.addDecision(
        target,
        input.decision,
        input.reason,
        key,
      );
      return approved({
        id,
        status: published ? ('approved' as const) : ('rejected' as const),
        requirementId: published?.requirementId ?? null,
        revision: published?.revision ?? null,
        audit,
      });
    });
  }

  private async publishRule(
    session: EligibilityReviewSession,
    proposal: EligibilityProposal,
    input: Extract<RuleReviewDecision, { decision: 'approve' }>,
  ): Promise<ReviewResult<ReviewRevision>> {
    const { candidate } = proposal;
    const threshold = candidate.evidence.find(
      (ref) => ref.purpose === 'threshold',
    );
    const purposes = new Set(candidate.evidence.map(({ purpose }) => purpose));
    if (
      candidate.rule === null ||
      !isCompatible(proposal) ||
      !threshold ||
      !purposes.has('period') ||
      (candidate.rule.zeroCurrentLiabilities === 'explicitly_complies' &&
        !purposes.has('exception'))
    ) {
      return rejected('unsupported_rule');
    }
    if (
      purposes.has('supersession') !==
      (input.replacesProposalId !== undefined)
    ) {
      return rejected('invalid_evidence');
    }
    const documents = await session.loadDocuments([
      ...new Set(candidate.evidence.map(({ fileId }) => fileId)),
    ]);
    // A previously persisted proposal can lack the amendment citation. Ask
    // for a fresh identification so the reviewer sees and confirms the anchor.
    if (
      !purposes.has('supersession') &&
      documents.some(({ pages }) =>
        pages.some(
          (page) =>
            page.status === 'extracted' &&
            findLiquidityAmendmentSignal(page.text) !== null,
        ),
      )
    )
      return rejected('invalid_evidence');
    const visuallyConfirmedPages: { fileId: string; page: number }[] = [];
    for (const ref of candidate.evidence) {
      const page = resolveCitation(documents, ref);
      if (
        !page ||
        (page.needsVisualConfirmation && input.ocrConfirmed !== true)
      ) {
        return rejected('invalid_evidence');
      }
      if (page.needsVisualConfirmation)
        visuallyConfirmedPages.push({ fileId: ref.fileId, page: ref.page });
    }
    let predecessor: ReviewRevision | null = null;
    if (input.replacesProposalId !== undefined) {
      const replacement = await session.activeReplacement(
        input.replacesProposalId,
      );
      if (!replacement.ok) return replacement;
      predecessor = replacement.value;
    }
    const revision = {
      requirementId: predecessor?.requirementId ?? proposal.id,
      revision: proposal.id,
    };
    await session.publishRule(revision, {
      originalClause: threshold.quote,
      indicator: 'liquidity',
      applicantKind: input.applicantKind,
      rule: {
        ...candidate.rule,
        zeroCurrentLiabilities:
          candidate.rule.zeroCurrentLiabilities === 'explicitly_complies'
            ? confirmedZeroLiabilityBehavior(
                candidate.evidence,
                documents.flatMap(({ pages }) => pages),
              )
            : candidate.rule.zeroCurrentLiabilities,
      },
      applicability: 'applicable',
      supersedesRevision: predecessor?.revision ?? null,
      evidence: candidate.evidence.map((ref) => ({
        ...ref,
        contentMatch: 'verified',
      })),
      visuallyConfirmedPages,
    });
    return approved(revision);
  }

  reviewAccreditation(
    scope: ReviewActorScope,
    id: string,
    input: AccreditationReviewDecision,
  ) {
    return this.repository.withAccess(scope, 'fact_review', async (session) => {
      const submission = await session.submission(id);
      if (!submission) return rejected('not_found');
      const target: ReviewTarget = { kind: 'fact_review', id };
      const key = fingerprint({ reviewer: scope.actorId, input });
      const state: Exclude<AccreditationStatus, 'pending'> =
        input.decision === 'approve'
          ? 'approved'
          : input.decision === 'reject'
            ? 'rejected'
            : 'revoked';
      if (submission.status === state) {
        const prior = await session.previousDecision(target, key);
        return prior
          ? approved({
              id,
              status: state,
              factId: submission.factId,
              audit: prior,
            })
          : rejected('conflict');
      }
      let factId = submission.factId;
      if (input.decision === 'revoke') {
        if (
          submission.status !== 'approved' ||
          !factId ||
          !(await session.revokeFact(factId))
        )
          return rejected('conflict');
      } else {
        if (submission.status !== 'pending') return rejected('conflict');
        if (input.decision === 'approve') {
          const [document] = await session.loadDocuments([
            submission.evidence.fileId,
          ]);
          const quote = resolveAccreditation(document, submission.evidence);
          if (
            quote === null ||
            submission.declaration.periodEnd > input.validOn
          )
            return rejected('invalid_evidence');
          const { fileId, sha256, page, ...anchor } = submission.evidence;
          factId = await session.approveFact({
            ...submission.declaration,
            source: { fileId, sha256, page, quote, anchor },
            validOn: input.validOn,
            validThrough: input.validThrough,
            rupFinal: input.rupFinal,
            latestFiscalPeriodInRup: input.latestFiscalPeriodInRup,
          });
          if (factId === null) return rejected('conflict');
        }
      }
      await session.setSubmissionState(id, state, factId);
      const audit = await session.addDecision(
        target,
        input.decision,
        input.reason,
        key,
      );
      return approved({ id, status: state, factId, audit });
    });
  }
}

export type EligibilityReviewQueue = Extract<
  Awaited<ReturnType<ReviewEligibilityEvidence['read']>>,
  { ok: true }
>['value'];
export type RuleDecisionView = Pick<
  EligibilityProposal,
  'id' | 'status' | 'requirementId' | 'revision'
> & { readonly audit: AuditDecision };
