import { createHash } from 'node:crypto';
import { confirmedZeroLiabilityBehavior } from './zero-liability-clause';
import type {
  AccreditedFact,
  AssessmentOutcome,
  AssessmentReason,
  AssessmentUncertainty,
  DocumentEvidenceRef,
  EvaluateLiquidityInput,
  EvidencePage,
  MissingEvidence,
  PreliminaryLiquidityComparison,
  RequirementAssessment,
  RequirementCandidate,
} from '../value-objects/liquidity-assessment';

export const LIQUIDITY_EVALUATOR_VERSION = 'liquidity-v3';

export function compareDeclaredLiquidity(
  rule: RequirementCandidate['rule'],
  input: {
    periodEnd: string;
    reportedRatio: string | null;
    currentLiabilitiesCop: string | null;
  },
): PreliminaryLiquidityComparison {
  const { reportedRatio, currentLiabilitiesCop } = input;
  const comparablePeriod =
    rule.period.kind === 'latest_fiscal_period_in_rup' ||
    rule.period.date === input.periodEnd;
  let comparison: PreliminaryLiquidityComparison['comparison'] = 'undetermined';
  if (comparablePeriod && currentLiabilitiesCop !== null) {
    if (compareDecimal(currentLiabilitiesCop, '0') === 0) {
      if (rule.zeroCurrentLiabilities === 'explicitly_complies')
        comparison = 'meets_threshold';
    } else if (reportedRatio !== null) {
      comparison =
        compareDecimal(reportedRatio, rule.threshold) >= 0
          ? 'meets_threshold'
          : 'below_threshold';
    }
  }
  return {
    evidenceLevel: 'self_declared',
    comparison,
    threshold: rule.threshold,
    reportedRatio,
  };
}

export function isAssessmentCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    return false;
  }

  const date = new Date(value + 'T00:00:00.000Z');
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export function isLiquidityDecimal(value: string): boolean {
  return /^(?:0|[1-9]\d{0,23})(?:\.\d{1,18})?$/.test(value);
}

function compareDecimal(left: string, right: string): number {
  const [leftWhole, leftFraction = ''] = left.split('.');
  const [rightWhole, rightFraction = ''] = right.split('.');
  const scale = Math.max(leftFraction.length, rightFraction.length);
  const leftScaled = BigInt(leftWhole + leftFraction.padEnd(scale, '0'));
  const rightScaled = BigInt(rightWhole + rightFraction.padEnd(scale, '0'));
  if (leftScaled < rightScaled) return -1;
  if (leftScaled > rightScaled) return 1;
  return 0;
}

function byText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isHash(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

interface Decision {
  readonly outcome: AssessmentOutcome;
  readonly reason: AssessmentReason;
  readonly justification: string;
  readonly missing?: readonly MissingEvidence[];
  readonly uncertainties?: readonly AssessmentUncertainty[];
}

function abstain(
  reason: AssessmentReason,
  justification: string,
  missing: readonly MissingEvidence[] = [],
  uncertainty: AssessmentUncertainty = 'documentary',
): Decision {
  return {
    outcome: 'no evaluable',
    reason,
    justification,
    missing,
    uncertainties: [uncertainty],
  };
}

function unaccredited(
  reason: AssessmentReason,
  justification: string,
  missing: MissingEvidence = 'verified_rup',
): Decision {
  return {
    outcome: 'sin acreditar',
    reason,
    justification,
    missing: [missing],
    uncertainties: ['accreditation'],
  };
}

function coverageFailure(
  coverage: EvaluateLiquidityInput['documentCoverage'],
): Decision | null {
  if (coverage === 'incomplete') {
    return abstain(
      'DOCUMENT_INCOMPLETE',
      'Faltan documentos necesarios para revisar la regla.',
      ['applicable_document'],
    );
  }
  if (coverage === 'unresolved') {
    return abstain(
      'RULE_APPLICABILITY_UNRESOLVED',
      'La cobertura del requisito sigue sin resolverse.',
      ['applicable_document'],
    );
  }
  return null;
}

function isReviewCoherent(
  candidate: RequirementCandidate,
  candidates: readonly RequirementCandidate[],
): boolean {
  const byRevision = new Map(
    candidates.map((entry) => [entry.revision, entry]),
  );
  if (byRevision.size !== candidates.length) return false;

  const visited = new Set([candidate.revision]);
  let predecessor = candidate.supersedesRevision;
  while (predecessor !== null) {
    const previous = byRevision.get(predecessor);
    if (
      !previous ||
      visited.has(predecessor) ||
      previous.review !== 'reviewed' ||
      previous.applicability !== 'superseded'
    ) {
      return false;
    }
    visited.add(predecessor);
    predecessor = previous.supersedesRevision;
  }
  return visited.size === candidates.length;
}

function findPage(
  pages: readonly EvidencePage[],
  fileId: string,
  page: number,
): EvidencePage | undefined {
  const matches = pages.filter(
    (entry) => entry.fileId === fileId && entry.page === page,
  );
  const [first, ...duplicates] = matches;
  if (!first) return undefined;
  const consistent = duplicates.every(
    (other) =>
      other.sha256 === first.sha256 &&
      other.digestOf === first.digestOf &&
      other.officialDocumentId === first.officialDocumentId &&
      other.pageCount === first.pageCount &&
      other.text === first.text &&
      other.status === first.status &&
      other.extractionMethod === first.extractionMethod &&
      other.extractorVersion === first.extractorVersion &&
      other.visuallyConfirmed === first.visuallyConfirmed,
  );
  return consistent ? first : undefined;
}

function issueInCitation(
  reference: DocumentEvidenceRef,
  input: EvaluateLiquidityInput,
): Decision | null {
  const structureValid =
    reference.opportunityId === input.opportunityId &&
    isHash(reference.sha256) &&
    Number.isSafeInteger(reference.page) &&
    reference.page > 0 &&
    Number.isSafeInteger(reference.start) &&
    reference.start >= 0 &&
    Number.isSafeInteger(reference.end) &&
    reference.end > reference.start &&
    reference.quote.trim().length > 0 &&
    (reference.documentDate === null ||
      isAssessmentCalendarDate(reference.documentDate)) &&
    ((reference.origin === 'official_excerpt_fixture' &&
      reference.digestOf === 'fixture_excerpt') ||
      (reference.origin === 'manual_upload' &&
        reference.digestOf === 'original_pdf'));
  if (!structureValid) return invalidCitation();

  if (reference.contentMatch !== 'verified') {
    return abstain(
      'DOCUMENT_REFERENCE_INVALID',
      'La identidad del contenido documental sigue sin comprobarse.',
      ['verified_document_identity'],
    );
  }

  const page = findPage(input.pages, reference.fileId, reference.page);
  if (!page || page.status !== 'extracted' || page.pageCount === null) {
    return abstain(
      'DOCUMENT_INCOMPLETE',
      'Falta una página extraída necesaria para el requisito.',
      ['confirmed_page_text'],
    );
  }
  if (
    !Number.isSafeInteger(page.pageCount) ||
    reference.page > page.pageCount ||
    page.sha256 !== reference.sha256 ||
    page.digestOf !== reference.digestOf ||
    page.extractorVersion !== reference.extractorVersion ||
    (page.officialDocumentId !== undefined &&
      page.officialDocumentId !== reference.officialDocumentId) ||
    reference.end > page.text.length ||
    page.text.slice(reference.start, reference.end) !== reference.quote
  ) {
    return invalidCitation();
  }
  if (page.extractionMethod !== 'digital' && !page.visuallyConfirmed) {
    return abstain(
      'OCR_AMBIGUOUS',
      'La cita obtenida por OCR necesita confirmación visual.',
      ['confirmed_page_text'],
    );
  }
  return null;
}

function invalidCitation(): Decision {
  return abstain(
    'DOCUMENT_REFERENCE_INVALID',
    'La referencia documental no corresponde a la página o a la cita registrada.',
    ['confirmed_page_text'],
  );
}

function hasNecessaryCitations(
  candidate: RequirementCandidate,
  evidence: readonly DocumentEvidenceRef[],
): boolean {
  const purposes = new Set(evidence.map(({ purpose }) => purpose));
  return (
    purposes.has('period') &&
    evidence.some(
      (ref) =>
        ref.purpose === 'threshold' && ref.quote === candidate.originalClause,
    ) &&
    (candidate.rule.zeroCurrentLiabilities !== 'explicitly_complies' ||
      purposes.has('exception')) &&
    (candidate.supersedesRevision === null || purposes.has('supersession'))
  );
}

type VerifiedFact = AccreditedFact & {
  readonly accreditation: Extract<
    AccreditedFact['accreditation'],
    { state: 'verified' }
  >;
};

function isVerifiedFact(fact: AccreditedFact): fact is VerifiedFact {
  return fact.accreditation.state === 'verified';
}

function hasRupEvidence(
  fact: VerifiedFact,
  pages: readonly EvidencePage[],
): boolean {
  const { source, verifiedBy, verifiedAt, validOn, validThrough, rupFinal } =
    fact.accreditation;
  if (
    !verifiedBy.trim() ||
    !rupFinal ||
    !isAssessmentCalendarDate(verifiedAt) ||
    !isAssessmentCalendarDate(validOn) ||
    (validThrough !== null &&
      (!isAssessmentCalendarDate(validThrough) || validThrough < validOn)) ||
    !Number.isSafeInteger(source.page) ||
    source.page < 1 ||
    !isHash(source.sha256) ||
    !source.quote.trim()
  ) {
    return false;
  }

  const { anchor } = source;
  if (
    !anchor ||
    !anchor.extractorVersion ||
    !Number.isSafeInteger(anchor.start) ||
    !Number.isSafeInteger(anchor.end) ||
    anchor.start < 0 ||
    anchor.end - anchor.start !== source.quote.length ||
    !isHash(anchor.quoteSha256) ||
    createHash('sha256').update(source.quote).digest('hex') !==
      anchor.quoteSha256
  )
    return false;

  const page = findPage(pages, source.fileId, source.page);
  return (
    page !== undefined &&
    page.sha256 === source.sha256 &&
    page.status === 'extracted' &&
    page.pageCount !== null &&
    Number.isSafeInteger(page.pageCount) &&
    page.page >= 1 &&
    page.page <= page.pageCount &&
    page.extractionMethod === 'digital' &&
    page.extractorVersion === anchor.extractorVersion &&
    anchor.end <= page.text.length &&
    page.text.slice(anchor.start, anchor.end) === source.quote
  );
}

function matchesPeriod(
  fact: VerifiedFact,
  candidate: RequirementCandidate,
  referenceDate: string,
): boolean {
  if (
    !isAssessmentCalendarDate(fact.periodEnd) ||
    fact.periodEnd > referenceDate
  )
    return false;
  const period = candidate.rule.period;
  return period.kind === 'exact_cutoff'
    ? fact.periodEnd === period.date
    : fact.accreditation.latestFiscalPeriodInRup;
}

function accreditationCoversDate(
  fact: VerifiedFact,
  referenceDate: string,
): boolean {
  const { validOn, validThrough } = fact.accreditation;
  return validOn <= referenceDate && referenceDate <= (validThrough ?? validOn);
}

function comparableValues(fact: VerifiedFact): boolean {
  const { currentLiabilitiesCop, reportedRatio } = fact.value;
  return (
    currentLiabilitiesCop !== null &&
    isLiquidityDecimal(currentLiabilitiesCop) &&
    (reportedRatio === null
      ? compareDecimal(currentLiabilitiesCop, '0') === 0
      : isLiquidityDecimal(reportedRatio))
  );
}

function differingValue(left: string | null, right: string | null): boolean {
  return (
    left !== null &&
    right !== null &&
    isLiquidityDecimal(left) &&
    isLiquidityDecimal(right) &&
    compareDecimal(left, right) !== 0
  );
}

function hasConflict(facts: readonly VerifiedFact[]): boolean {
  return facts.some((left, index) =>
    facts
      .slice(index + 1)
      .some(
        (right) =>
          left.periodEnd !== right.periodEnd ||
          differingValue(left.value.reportedRatio, right.value.reportedRatio) ||
          differingValue(
            left.value.currentLiabilitiesCop,
            right.value.currentLiabilitiesCop,
          ),
      ),
  );
}

function decideLiquidity(
  fact: VerifiedFact,
  candidate: RequirementCandidate,
  evidencePages: readonly EvidencePage[],
): Decision {
  const { currentLiabilitiesCop, reportedRatio } = fact.value;
  if (
    currentLiabilitiesCop === null ||
    !isLiquidityDecimal(currentLiabilitiesCop)
  ) {
    return unaccredited(
      'MISSING_ACCREDITATION',
      'Falta acreditar el pasivo corriente comparable.',
      'liquidity_values',
    );
  }
  if (compareDecimal(currentLiabilitiesCop, '0') === 0) {
    if (
      candidate.rule.zeroCurrentLiabilities === 'explicitly_complies' &&
      confirmedZeroLiabilityBehavior(
        candidate.evidence,
        evidencePages.filter((page) =>
          candidate.evidence.some((ref) => ref.fileId === page.fileId),
        ),
      ) === 'explicitly_complies'
    ) {
      return {
        outcome: 'cumple',
        reason: 'ZERO_LIABILITY_EXCEPTION',
        justification:
          'El pasivo corriente acreditado es cero y la cláusula revisada contempla la excepción.',
      };
    }
    return abstain(
      'ZERO_LIABILITY_RULE_UNRESOLVED',
      'La regla revisada carece de un tratamiento aplicable al pasivo corriente cero.',
    );
  }
  if (reportedRatio === null || !isLiquidityDecimal(reportedRatio)) {
    return unaccredited(
      'MISSING_ACCREDITATION',
      'Falta acreditar el indicador de liquidez comparable.',
      'liquidity_values',
    );
  }

  const threshold = candidate.rule.threshold;
  const meetsThreshold = compareDecimal(reportedRatio, threshold) >= 0;
  return {
    outcome: meetsThreshold ? 'cumple' : 'no cumple',
    reason: meetsThreshold ? 'THRESHOLD_MET' : 'THRESHOLD_NOT_MET',
    justification: `El índice de liquidez acreditado ${reportedRatio} ${meetsThreshold ? 'alcanza' : 'es inferior a'} el umbral ${threshold}.`,
  };
}

function selectFacts(
  candidate: RequirementCandidate,
  input: EvaluateLiquidityInput,
): {
  readonly facts: readonly VerifiedFact[];
  readonly issue: Decision | null;
} {
  const matchingFacts = input.facts.filter(
    (fact) =>
      fact.profileId === input.profileId &&
      fact.subjectId === input.subjectId &&
      fact.indicator === candidate.indicator &&
      fact.unit === candidate.rule.unit,
  );

  const accredited = matchingFacts
    .filter(isVerifiedFact)
    .filter((fact) => hasRupEvidence(fact, input.pages));
  if (accredited.length === 0) {
    const declared = matchingFacts.some(
      (fact) => fact.accreditation.state === 'self_declared',
    );
    return {
      facts: [],
      issue: declared
        ? unaccredited(
            'SELF_DECLARED',
            'El valor declarado requiere acreditación documental.',
          )
        : unaccredited(
            'MISSING_ACCREDITATION',
            'Falta un RUP en firme con evidencia verificada para el sujeto.',
          ),
    };
  }

  const inPeriod = accredited.filter((fact) =>
    matchesPeriod(fact, candidate, input.referenceDate),
  );
  if (inPeriod.length === 0) {
    return {
      facts: [],
      issue: unaccredited(
        'FACT_PERIOD_MISMATCH',
        'La evidencia acreditada no cubre el período financiero exigido.',
        'applicable_period_fact',
      ),
    };
  }

  const current = inPeriod.filter((fact) =>
    accreditationCoversDate(fact, input.referenceDate),
  );
  if (current.length === 0) {
    const expired = inPeriod.some(
      ({ accreditation }) =>
        accreditation.validThrough !== null &&
        accreditation.validThrough < input.referenceDate,
    );
    return {
      facts: [],
      issue: expired
        ? unaccredited(
            'ACCREDITATION_EXPIRED',
            'La acreditación estaba vencida en la fecha de referencia.',
          )
        : unaccredited(
            'MISSING_ACCREDITATION',
            'Falta verificar la vigencia del RUP en la fecha de referencia.',
          ),
    };
  }
  if (hasConflict(current)) {
    return {
      facts: current,
      issue: abstain(
        'FACT_CONFLICT',
        'Los hechos acreditados comparables presentan datos incompatibles.',
        [],
        'conflict',
      ),
    };
  }

  const comparable = current.filter(comparableValues);
  return comparable.length > 0
    ? { facts: comparable, issue: null }
    : {
        facts: current,
        issue: unaccredited(
          'MISSING_ACCREDITATION',
          'Faltan el pasivo corriente o el indicador reportado.',
          'liquidity_values',
        ),
      };
}

export function evaluateLiquidity(
  input: EvaluateLiquidityInput,
): RequirementAssessment {
  const evidenceUsed: DocumentEvidenceRef[] = [];
  let revision: string | null = null;
  let facts: readonly VerifiedFact[] = [];

  function assessment(decision: Decision): RequirementAssessment {
    return {
      requirementId: input.requirementId,
      ruleRevision: revision,
      evaluatorVersion: LIQUIDITY_EVALUATOR_VERSION,
      referenceDate: input.referenceDate,
      documentCoverage:
        decision.reason === 'DOCUMENT_INCOMPLETE'
          ? 'incomplete'
          : decision.reason === 'DOCUMENT_REFERENCE_INVALID' ||
              decision.reason === 'OCR_AMBIGUOUS' ||
              decision.reason === 'RULE_APPLICABILITY_UNRESOLVED'
            ? 'unresolved'
            : input.documentCoverage,
      outcome: decision.outcome,
      factEvidenceLevel: facts.length
        ? 'document_supported'
        : input.facts.some(
              ({ accreditation }) => accreditation.state === 'self_declared',
            )
          ? 'self_declared'
          : null,
      reasons: [decision.reason],
      justification: decision.justification,
      evidenceUsed,
      factIds: [...new Set(facts.map(({ id }) => id))].sort(byText),
      factEvidenceUsed: facts
        .map(
          ({
            accreditation: {
              source: { fileId, sha256, page, quote },
            },
          }) => ({ fileId, sha256, page, quote }),
        )
        .filter(
          (source, index, sources) =>
            sources.findIndex(
              (other) =>
                other.fileId === source.fileId &&
                other.sha256 === source.sha256 &&
                other.page === source.page &&
                other.quote === source.quote,
            ) === index,
        )
        .sort(
          (a, b) =>
            byText(a.fileId, b.fileId) ||
            a.page - b.page ||
            byText(a.quote, b.quote),
        ),
      missing: decision.missing ?? [],
      uncertainties: decision.uncertainties ?? [],
    };
  }

  if (!isAssessmentCalendarDate(input.referenceDate)) {
    return assessment(
      abstain('INVALID_REFERENCE_DATE', 'La fecha de referencia no es válida.'),
    );
  }
  if (input.applicantKind !== 'individual_colombian_company') {
    return assessment(
      abstain(
        'UNSUPPORTED_APPLICANT',
        'La regla admite únicamente personas jurídicas colombianas que se presentan individualmente.',
      ),
    );
  }

  const candidates = input.candidates.filter(
    (candidate) =>
      candidate.id === input.requirementId &&
      candidate.opportunityId === input.opportunityId,
  );
  const applicable = candidates.filter(
    ({ applicability }) => applicability === 'applicable',
  );
  const candidate = applicable[0];
  if (
    applicable.length !== 1 ||
    !candidate ||
    candidates.some(({ applicability }) => applicability === 'unresolved') ||
    !isReviewCoherent(candidate, candidates)
  ) {
    return assessment(
      abstain(
        'RULE_APPLICABILITY_UNRESOLVED',
        'Falta una única revisión aplicable con las sustituciones resueltas.',
        ['applicable_document'],
      ),
    );
  }
  revision = candidate.revision;
  if (candidate.review !== 'reviewed') {
    return assessment(
      abstain(
        'RULE_NOT_REVIEWED',
        'La cláusula requiere revisión antes de evaluar.',
        ['applicable_document'],
      ),
    );
  }
  if (
    candidate.applicantKind !== input.applicantKind ||
    candidate.indicator !== 'liquidity' ||
    candidate.rule.operator !== 'gte' ||
    candidate.rule.unit !== 'ratio' ||
    !isLiquidityDecimal(candidate.rule.threshold) ||
    (candidate.rule.period.kind === 'exact_cutoff' &&
      !isAssessmentCalendarDate(candidate.rule.period.date))
  ) {
    return assessment(
      abstain(
        'RULE_APPLICABILITY_UNRESOLVED',
        'La regla revisada tiene un umbral, alcance o período no comparable.',
        ['applicable_document'],
      ),
    );
  }

  const citations = [...candidate.evidence].sort(
    (a, b) =>
      byText(a.fileId, b.fileId) ||
      a.page - b.page ||
      a.start - b.start ||
      byText(a.purpose, b.purpose),
  );
  const issues = citations.map((reference) => {
    const issue = issueInCitation(reference, input);
    if (!issue) evidenceUsed.push(reference);
    return issue;
  });
  const issue = issues.find((entry) => entry !== null);
  if (issue) return assessment(issue);
  const coverageIssue = coverageFailure(input.documentCoverage);
  if (coverageIssue) return assessment(coverageIssue);
  if (!hasNecessaryCitations(candidate, evidenceUsed)) {
    return assessment(
      abstain(
        'DOCUMENT_INCOMPLETE',
        'La cláusula revisada carece de una cita necesaria.',
        ['confirmed_page_text'],
      ),
    );
  }

  const selection = selectFacts(candidate, input);
  facts = selection.facts;
  if (selection.issue) return assessment(selection.issue);
  const [fact] = [...facts].sort(
    (a, b) =>
      byText(a.id, b.id) ||
      byText(a.value.reportedRatio ?? '', b.value.reportedRatio ?? '') ||
      byText(
        a.value.currentLiabilitiesCop ?? '',
        b.value.currentLiabilitiesCop ?? '',
      ),
  );
  return assessment(decideLiquidity(fact, candidate, input.pages));
}
