import { createHash } from 'node:crypto';
import { findLiquidityAmendmentSignal } from '../../domain/services/liquidity-amendment-signal';
import { err, ok, Result } from '../../../shared/domain/result';
import {
  isAssessmentCalendarDate,
  isLiquidityDecimal,
} from '../../domain/services/liquidity-evaluator';
import { confirmedZeroLiabilityBehavior } from '../../domain/services/zero-liability-clause';
import type { RequirementCandidate } from '../../domain/value-objects/liquidity-assessment';
import type {
  CandidateDraft,
  CandidatePage,
  EligibilityCandidateProposer,
  EligibilityProposalCandidate,
  EligibilityProposalRecord,
  ProposalProviderError,
} from '../ports/eligibility-candidate-proposer.port';
import type {
  EligibilityDocument,
  EligibilityRepository,
  EligibilityScope,
} from '../ports/eligibility-repository.port';

export type ProposalError =
  | ProposalProviderError
  | 'not_found'
  | 'document_incomplete'
  | 'document_changed'
  | 'ambiguous_ocr'
  | 'invalid_citation';

export const FINANCIAL_SECTIONS =
  /liquidez|endeudamiento|rentabilidad|cobertura de intereses|r\.?u\.?p\.?\b|registro único de proponentes|pasivo corriente|adenda/i;
export const LIQUIDITY_THRESHOLD =
  /(?:mayor\s+o\s+igual\s+a|>=|≥)\s*(\d{1,12}(?:[,.]\d{1,18})?)(?!\d|[,.]\d)/i;
export const LATEST_PERIOD = /último\s+año\s+fiscal/i;
export const EXACT_PERIOD =
  /(?:corte\s+(?:al?|a fecha de)\s+)(\d{4}-\d{2}-\d{2}|\d{1,2}\s+de\s+[a-z]+\s+de\s+\d{4})/i;
const SUBJECT =
  /(?:personas?\s+jur[ií]dicas?(?:\s+nacionales|\s+colombianas)|personas?\s+naturales\s+o\s+jur[ií]dicas\s+nacionales)/i;
const PRIMARY_SECTIONS =
  /liquidez|endeudamiento|rentabilidad|cobertura de intereses/i;
const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function selectPages(
  document: EligibilityDocument,
): Result<readonly CandidatePage[], 'document_incomplete' | 'ambiguous_ocr'> {
  if (
    document.status !== 'extracted' ||
    document.pageCount === null ||
    document.pages.length !== document.pageCount ||
    new Set(document.pages.map((page) => page.pageNumber)).size !==
      document.pageCount ||
    document.pages.some(
      (page) =>
        page.pageNumber < 1 ||
        page.pageNumber > (document.pageCount ?? 0) ||
        page.status === 'failed' ||
        page.status === 'partial',
    ) ||
    document.limitations.some((limitation) => limitation !== 'no_text_layer')
  ) {
    return err('document_incomplete');
  }
  const matching = document.pages.filter(
    (page) => page.status === 'extracted' && FINANCIAL_SECTIONS.test(page.text),
  );
  if (matching.some((page) => page.extractionMethod !== 'digital'))
    return err('ambiguous_ocr');
  return ok(
    matching
      .sort(
        (a, b) =>
          rankPage(b.text) - rankPage(a.text) || a.pageNumber - b.pageNumber,
      )
      .slice(0, 8)
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map((page) => {
        const primary = page.text.search(PRIMARY_SECTIONS);
        const index =
          primary >= 0 ? primary : page.text.search(FINANCIAL_SECTIONS);
        const start = Math.max(0, index - 150);
        return {
          page: page.pageNumber,
          text: page.text.slice(start, start + 3500),
        };
      }),
  );
}

function rankPage(text: string): number {
  return (
    Number(PRIMARY_SECTIONS.test(text)) * 4 +
    Number(LIQUIDITY_THRESHOLD.test(text)) * 2 +
    Number(LATEST_PERIOD.test(text) || EXACT_PERIOD.test(text))
  );
}

function cutoff(text: string): string | null {
  const captured = text.match(EXACT_PERIOD)?.[1];
  if (!captured) return null;
  if (isAssessmentCalendarDate(captured)) return captured;
  const parts = captured.toLowerCase().split(/\s+de\s+/);
  if (parts.length !== 3) return null;
  const month = MONTHS.indexOf(parts[1]) + 1;
  const date = `${parts[2]}-${String(month).padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
  return isAssessmentCalendarDate(date) ? date : null;
}

function normalizeRule(
  draft: CandidateDraft,
  document: EligibilityDocument,
): RequirementCandidate['rule'] | null {
  if (draft.indicator !== 'liquidity') return null;
  const thresholds = draft.citations.filter(
    (ref) => ref.purpose === 'threshold',
  );
  if (thresholds.length !== 1 || !/liquidez/i.test(thresholds[0].quote))
    return null;
  const threshold = thresholds[0].quote
    .match(LIQUIDITY_THRESHOLD)?.[1]
    ?.replace(',', '.');
  if (!threshold || !isLiquidityDecimal(threshold)) return null;
  const periods = draft.citations.filter((ref) => ref.purpose === 'period');
  const dates = [
    ...new Set(periods.flatMap(({ quote }) => cutoff(quote) ?? [])),
  ];
  const latest = periods.some(({ quote }) => LATEST_PERIOD.test(quote));
  if (
    dates.length > 1 ||
    (latest && dates.length) ||
    (!latest && !dates.length)
  )
    return null;
  return {
    operator: 'gte',
    threshold,
    unit: 'ratio',
    period: latest
      ? { kind: 'latest_fiscal_period_in_rup' }
      : { kind: 'exact_cutoff', date: dates[0] },
    zeroCurrentLiabilities: confirmedZeroLiabilityBehavior(
      draft.citations,
      document.pages,
    ),
  };
}

function documentCitation(
  document: EligibilityDocument,
  fileId: string,
  citation: CandidateDraft['citations'][number],
  start: number,
): EligibilityProposalCandidate['evidence'][number] {
  return {
    ...citation,
    fileId,
    sha256: document.sha256,
    digestOf: 'original_pdf',
    officialDocumentId: document.officialDocumentId,
    origin: 'manual_upload',
    contentMatch: 'unverified',
    documentVersion: null,
    documentDate: null,
    start,
    end: start + citation.quote.length,
    extractorVersion: document.extractorVersion,
  };
}

function findAmendment(document: EligibilityDocument, fileId: string) {
  for (const page of document.pages) {
    if (page.status !== 'extracted') continue;
    const signal = findLiquidityAmendmentSignal(page.text);
    if (!signal) continue;
    const quote = signal[0].trim();
    const start = signal.index + signal[0].indexOf(quote);
    return documentCitation(
      document,
      fileId,
      {
        page: page.pageNumber,
        purpose: 'supersession',
        quote,
      },
      start,
    );
  }
  return null;
}

export class ProposeEligibilityRequirements {
  constructor(
    private readonly repository: EligibilityRepository,
    private readonly proposer: EligibilityCandidateProposer,
  ) {}

  async execute(
    scope: EligibilityScope,
    fileId: string,
  ): Promise<Result<readonly EligibilityProposalRecord[], ProposalError>> {
    const original = await this.repository.withScope(scope, async (session) =>
      (await session.isSecopOpportunity())
        ? ((await session.loadDocuments([fileId]))[0] ?? null)
        : null,
    );
    if (!original) return err('not_found');
    const amendment = findAmendment(original, fileId);
    const selected = selectPages(original);
    if (!selected.ok && !amendment) return selected;
    if (selected.ok && !selected.value.length && !amendment) return ok([]);
    const response =
      selected.ok && selected.value.length
        ? await this.proposer.propose(selected.value)
        : ok([]);
    if (!response.ok && !amendment) return response;

    const candidates: EligibilityProposalCandidate[] = [];
    for (const draft of response.ok ? response.value : []) {
      const citations = draft.citations;
      const evidence = citations.flatMap((citation) => {
        const window =
          selected.ok &&
          selected.value.find((page) => page.page === citation.page);
        const page = original.pages.find(
          (entry) => entry.pageNumber === citation.page,
        );
        if (
          !window ||
          !page ||
          !citation.quote.trim() ||
          !window.text.includes(citation.quote)
        ) {
          return [];
        }
        const start = page.text.indexOf(citation.quote);
        if (start < 0 || page.text.indexOf(citation.quote, start + 1) !== -1)
          return [];
        return [documentCitation(original, fileId, citation, start)];
      });
      if (!evidence.length || evidence.length !== citations.length) {
        if (amendment) continue;
        return err('invalid_citation');
      }
      const anchored =
        amendment &&
        draft.indicator === 'liquidity' &&
        !evidence.some(({ purpose }) => purpose === 'supersession')
          ? [amendment, ...evidence]
          : evidence;
      candidates.push({
        indicator: draft.indicator,
        rule: normalizeRule({ ...draft, citations: anchored }, original),
        applicantKind: evidence.some(({ quote }) => SUBJECT.test(quote))
          ? 'individual_colombian_company'
          : null,
        evidence: anchored,
        proposerVersion: this.proposer.version,
      });
    }
    if (
      amendment &&
      candidates.every(
        ({ indicator, evidence }) =>
          indicator !== 'liquidity' ||
          !evidence.some(({ purpose }) => purpose === 'supersession'),
      )
    ) {
      candidates.push({
        indicator: 'liquidity',
        rule: null,
        applicantKind: null,
        evidence: [amendment],
        proposerVersion: 'document-amendment-signal-v1',
      });
    }
    const result = await this.repository.withScope(scope, async (session) => {
      if (!(await session.isSecopOpportunity()))
        return err('not_found' as const);
      const [current] = await session.loadDocuments([fileId]);
      if (!current || digest(current) !== digest(original))
        return err('document_changed' as const);
      return ok(
        await session.addProposals(
          candidates.map((candidate) => ({
            candidate,
            key: digest(candidate),
          })),
        ),
      );
    });
    return result ?? err('not_found');
  }
}
