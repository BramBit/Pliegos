import { createHash } from 'node:crypto';
import {
  senaLiquidityExcerpt,
  superfinancieraLiquidityExcerpt,
} from '../../../../test/fixtures/liquidity-source-excerpts';
import { asOpportunityId, asProfileId } from '../../../shared/domain/typed-id';
import type {
  AccreditedFact,
  DocumentEvidenceRef,
  EvaluateLiquidityInput,
  EvidencePage,
  RequirementCandidate,
} from '../value-objects/liquidity-assessment';
import {
  compareDeclaredLiquidity,
  evaluateLiquidity,
  LIQUIDITY_EVALUATOR_VERSION,
} from './liquidity-evaluator';

const PROFILE = asProfileId('profile-a');
const SUBJECT = 'synthetic-contractor-a';
const REFERENCE_DATE = '2026-05-15';
const EXTRACTOR_VERSION = 'fixture-excerpt-v1';
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

function sourcePages(
  excerpt: typeof superfinancieraLiquidityExcerpt | typeof senaLiquidityExcerpt,
): EvidencePage[] {
  return excerpt.pages.map((page) => ({
    fileId: `fixture-${excerpt.officialDocumentId}`,
    sha256: excerpt.sha256,
    digestOf: 'fixture_excerpt',
    officialDocumentId: excerpt.officialDocumentId,
    page: page.page,
    // A single-page SENA fixture snapshot carries only the confirmed excerpt.
    pageCount: page.pageCount ?? 1,
    text: page.text,
    status: 'extracted',
    extractionMethod: 'digital',
    extractorVersion: EXTRACTOR_VERSION,
    visuallyConfirmed: false,
  }));
}

function citation(
  opportunityId: EvaluateLiquidityInput['opportunityId'],
  page: EvidencePage,
  purpose: DocumentEvidenceRef['purpose'],
  quote: string,
): DocumentEvidenceRef {
  const start = page.text.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  return {
    opportunityId,
    fileId: page.fileId,
    sha256: page.sha256,
    digestOf: page.digestOf,
    officialDocumentId: page.officialDocumentId ?? null,
    origin: 'official_excerpt_fixture',
    contentMatch: 'verified',
    documentVersion: null,
    documentDate: null,
    page: page.page,
    quote,
    start,
    end: start + quote.length,
    extractorVersion: page.extractorVersion,
    purpose,
  };
}

function verifiedFact(
  reportedRatio: string | null,
  {
    currentLiabilitiesCop = '150000',
    periodEnd = '2025-12-31',
    id = 'synthetic-rup-a',
    validOn = REFERENCE_DATE,
    validThrough = null,
    rupFinal = true,
    latestFiscalPeriodInRup = true,
  }: {
    currentLiabilitiesCop?: string | null;
    periodEnd?: string;
    id?: string;
    validOn?: string;
    validThrough?: string | null;
    rupFinal?: boolean;
    latestFiscalPeriodInRup?: boolean;
  } = {},
): { fact: AccreditedFact; page: EvidencePage } {
  const text = `RUP sintético ${SUBJECT}, ${periodEnd}, liquidez: ${reportedRatio}, pasivo: ${currentLiabilitiesCop}`;
  const sha256 = digest(text);
  const fileId = `${id}-evidence`;
  return {
    fact: {
      id,
      profileId: PROFILE,
      subjectId: SUBJECT,
      indicator: 'liquidity',
      periodEnd,
      unit: 'ratio',
      value: { reportedRatio, currentLiabilitiesCop },
      accreditation: {
        state: 'verified',
        source: {
          fileId,
          sha256,
          page: 1,
          quote: text,
          anchor: {
            start: 0,
            end: text.length,
            quoteSha256: digest(text),
            extractorVersion: EXTRACTOR_VERSION,
          },
        },
        verifiedBy: 'synthetic-reviewer',
        verifiedAt: validOn,
        validOn,
        validThrough,
        rupFinal,
        latestFiscalPeriodInRup,
      },
    },
    page: {
      fileId,
      sha256,
      digestOf: 'fixture_excerpt',
      page: 1,
      pageCount: 1,
      text,
      status: 'extracted',
      extractionMethod: 'digital',
      extractorVersion: EXTRACTOR_VERSION,
      visuallyConfirmed: false,
    },
  };
}

function superfinanciera(
  facts: ReturnType<typeof verifiedFact>[] = [verifiedFact('1.00')],
) {
  const opportunityId = asOpportunityId(
    superfinancieraLiquidityExcerpt.process,
  );
  const pages = sourcePages(superfinancieraLiquidityExcerpt);
  const originalClause = 'mayor o igual a 1,00';
  const candidate: RequirementCandidate = {
    id: 'liquidity',
    revision: 'synthetic-review-1',
    opportunityId,
    originalClause,
    indicator: 'liquidity',
    applicantKind: 'individual_colombian_company',
    rule: {
      operator: 'gte',
      threshold: '1.00',
      unit: 'ratio',
      period: { kind: 'latest_fiscal_period_in_rup' },
      zeroCurrentLiabilities: 'explicitly_complies',
    },
    review: 'reviewed',
    applicability: 'applicable',
    supersedesRevision: null,
    evidence: [
      citation(opportunityId, pages[0], 'period', pages[0].text),
      citation(opportunityId, pages[1], 'threshold', originalClause),
      citation(
        opportunityId,
        pages[1],
        'exception',
        'pasivo corriente sea cero (0), cumplirán con el indicador',
      ),
    ],
  };

  const input: EvaluateLiquidityInput = {
    requirementId: candidate.id,
    opportunityId,
    profileId: PROFILE,
    subjectId: SUBJECT,
    applicantKind: candidate.applicantKind,
    referenceDate: REFERENCE_DATE,
    candidates: [candidate],
    facts: facts.map(({ fact }) => fact),
    pages: [...pages, ...facts.map(({ page }) => page)],
    documentCoverage: 'complete',
  };
  return { input, candidate };
}

function sena(fact = verifiedFact('2.25')) {
  const opportunityId = asOpportunityId(senaLiquidityExcerpt.process);
  const [page] = sourcePages(senaLiquidityExcerpt);
  const originalClause = 'Mayor o igual a 2,5';
  const candidate: RequirementCandidate = {
    ...superfinanciera().candidate,
    revision: 'synthetic-review-adenda-001',
    opportunityId,
    originalClause,
    supersedesRevision: 'synthetic-prior-revision',
    rule: {
      operator: 'gte',
      threshold: '2.50',
      unit: 'ratio',
      period: { kind: 'exact_cutoff', date: '2025-12-31' },
      zeroCurrentLiabilities: 'unresolved',
    },
    evidence: [
      citation(opportunityId, page, 'threshold', originalClause),
      citation(
        opportunityId,
        page,
        'period',
        'con corte a 31 de diciembre de 2025',
      ),
      citation(
        opportunityId,
        page,
        'supersession',
        'requiere modificar el pliego definitivo de condiciones',
      ),
    ],
  };
  const predecessor: RequirementCandidate = {
    ...candidate,
    revision: 'synthetic-prior-revision',
    originalClause: 'Umbral anterior sintético: 2.00',
    evidence: [],
    applicability: 'superseded',
    supersedesRevision: null,
    rule: { ...candidate.rule, threshold: '2.00' },
  };
  const input: EvaluateLiquidityInput = {
    ...superfinanciera().input,
    opportunityId,
    candidates: [predecessor, candidate],
    facts: [fact.fact],
    pages: [page, fact.page],
  };
  return { input, candidate, predecessor };
}

describe('evaluateLiquidity', () => {
  it.each([superfinancieraLiquidityExcerpt, senaLiquidityExcerpt])(
    'verifies excerpt hashes for $process',
    (fixture) => {
      expect(digest(fixture.pages.map(({ text }) => text).join('\f'))).toBe(
        fixture.sha256,
      );
      for (const page of fixture.pages) {
        expect(digest(page.text)).toBe(page.sha256);
      }
    },
  );

  it.each([
    ['1', 'cumple', 'THRESHOLD_MET'],
    ['1.00', 'cumple', 'THRESHOLD_MET'],
    ['0.99', 'no cumple', 'THRESHOLD_NOT_MET'],
    ['0.999999999999999999', 'no cumple', 'THRESHOLD_NOT_MET'],
    ['999999999999999999999999.01', 'cumple', 'THRESHOLD_MET'],
  ])('compares %s using exact decimals', (ratio, outcome, reason) => {
    const { input, candidate } = superfinanciera([verifiedFact(ratio)]);
    const assessment = evaluateLiquidity(input);
    expect(assessment).toMatchObject({
      outcome,
      reasons: [reason],
      ruleRevision: candidate.revision,
      evaluatorVersion: LIQUIDITY_EVALUATOR_VERSION,
      factIds: ['synthetic-rup-a'],
      factEvidenceUsed: [{ fileId: 'synthetic-rup-a-evidence' }],
    });
    expect(assessment.justification).toContain(ratio);
    expect(assessment.evidenceUsed).toHaveLength(3);
  });

  it('applies the expressly accredited zero-liability exception', () => {
    const { input } = superfinanciera([
      verifiedFact(null, { currentLiabilitiesCop: '0.00' }),
    ]);
    expect(evaluateLiquidity(input)).toMatchObject({
      outcome: 'cumple',
      reasons: ['ZERO_LIABILITY_EXCEPTION'],
      evidenceUsed: expect.arrayContaining([
        expect.objectContaining({ purpose: 'exception' }),
      ]),
    });
  });

  it.each([
    'Si el pasivo corriente es cero, el proponente no cumple.',
    'Cuando no exista pasivo corriente, el proponente no cumple.',
  ])(
    'does not reuse a stored affirmative rule when another extracted page says %s',
    (text) => {
      const { input } = superfinanciera([
        verifiedFact(null, { currentLiabilitiesCop: '0' }),
      ]);
      const originalPage = input.pages[1];
      expect(
        evaluateLiquidity({
          ...input,
          pages: [
            ...input.pages,
            {
              ...originalPage,
              page: 47,
              text,
            },
          ],
        }),
      ).toMatchObject({
        outcome: 'no evaluable',
        reasons: ['ZERO_LIABILITY_RULE_UNRESOLVED'],
      });
    },
  );

  it('abstains on zero liabilities without a resolved exception', () => {
    const { input } = sena(verifiedFact(null, { currentLiabilitiesCop: '0' }));
    expect(evaluateLiquidity(input)).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['ZERO_LIABILITY_RULE_UNRESOLVED'],
    });
  });

  it.each([
    [
      'a shifted excerpt',
      (page: EvidencePage) => ({ ...page, text: 'Anexo: ' + page.text }),
    ],
    [
      'changed text at the same offset',
      (page: EvidencePage) => ({ ...page, text: '0' + page.text.slice(1) }),
    ],
    [
      'a different extractor',
      (page: EvidencePage) => ({ ...page, extractorVersion: 'v2' }),
    ],
    [
      'a different extraction method',
      (page: EvidencePage) => ({
        ...page,
        extractionMethod: 'ocr' as const,
        visuallyConfirmed: true,
      }),
    ],
  ])('does not reuse an approved fact after %s', (_label, changed) => {
    const evidence = verifiedFact('1.25');
    const { input } = superfinanciera([evidence]);
    expect(evaluateLiquidity(input)).toMatchObject({
      outcome: 'cumple',
      factEvidenceLevel: 'document_supported',
    });
    expect(
      evaluateLiquidity({
        ...input,
        pages: input.pages.map((page) =>
          page.fileId === evidence.page.fileId ? changed(page) : page,
        ),
      }),
    ).toMatchObject({
      outcome: 'sin acreditar',
      factEvidenceLevel: null,
      factEvidenceUsed: [],
    });
  });

  it('does not support facts with a mismatched quote hash or without an actual recorded anchor', () => {
    const evidence = verifiedFact('1.25');
    const { input } = superfinanciera([evidence]);
    const { accreditation } = evidence.fact;
    if (accreditation.state !== 'verified')
      throw new Error('Fixture has no accreditation');
    const { source } = accreditation;
    const { anchor } = source;
    if (!anchor) throw new Error('Fixture has no anchor');
    for (const revised of [
      undefined,
      { ...anchor, quoteSha256: 'a'.repeat(64) },
    ]) {
      expect(
        evaluateLiquidity({
          ...input,
          facts: [
            {
              ...evidence.fact,
              accreditation: {
                ...accreditation,
                source: { ...source, anchor: revised },
              },
            },
          ],
        }),
      ).toMatchObject({ outcome: 'sin acreditar', factEvidenceLevel: null });
    }
  });

  it('keeps self-declarations unaccredited', () => {
    const { input } = superfinanciera();
    expect(
      evaluateLiquidity({
        ...input,
        facts: input.facts.map((fact) => ({
          ...fact,
          accreditation: { state: 'self_declared' },
        })),
      }),
    ).toMatchObject({
      outcome: 'sin acreditar',
      reasons: ['SELF_DECLARED'],
      factIds: [],
    });
  });

  it.each([
    [
      'ACCREDITATION_EXPIRED',
      verifiedFact('1.5', {
        validOn: '2026-04-01',
        validThrough: '2026-05-14',
      }),
    ],
    ['MISSING_ACCREDITATION', verifiedFact('1.5', { rupFinal: false })],
    [
      'FACT_PERIOD_MISMATCH',
      verifiedFact('1.5', { latestFiscalPeriodInRup: false }),
    ],
    [
      'MISSING_ACCREDITATION',
      verifiedFact('1.5', { currentLiabilitiesCop: null }),
    ],
    ['MISSING_ACCREDITATION', verifiedFact('1e2')],
  ])('does not decide based on %s', (reason, fact) => {
    expect(evaluateLiquidity(superfinanciera([fact]).input)).toMatchObject({
      outcome: 'sin acreditar',
      reasons: [reason],
    });
  });

  it('rejects a missing source for a verified fact', () => {
    const { input } = superfinanciera();
    expect(
      evaluateLiquidity({ ...input, pages: input.pages.slice(0, 2) }),
    ).toMatchObject({
      outcome: 'sin acreditar',
      reasons: ['MISSING_ACCREDITATION'],
      factIds: [],
    });
  });

  it('checks the exact SENA cutoff and ignores the superseded threshold', () => {
    const { input, candidate } = sena();
    expect(evaluateLiquidity(input)).toMatchObject({
      outcome: 'no cumple',
      ruleRevision: candidate.revision,
      reasons: ['THRESHOLD_NOT_MET'],
    });
    expect(
      evaluateLiquidity(
        sena(verifiedFact('3.0', { periodEnd: '2024-12-31' })).input,
      ),
    ).toMatchObject({
      outcome: 'sin acreditar',
      reasons: ['FACT_PERIOD_MISMATCH'],
    });
  });

  it('abstains when competing revisions or an unresolved adenda exist', () => {
    const { input, candidate, predecessor } = sena();
    for (const applicability of ['applicable', 'unresolved'] as const) {
      expect(
        evaluateLiquidity({
          ...input,
          candidates: [candidate, { ...predecessor, applicability }],
        }),
      ).toMatchObject({
        outcome: 'no evaluable',
        reasons: ['RULE_APPLICABILITY_UNRESOLVED'],
      });
    }
  });

  it('abstains when the review points to an unavailable predecessor', () => {
    const { input, candidate } = sena();
    expect(
      evaluateLiquidity({ ...input, candidates: [candidate] }),
    ).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['RULE_APPLICABILITY_UNRESOLVED'],
    });
  });

  it('requires a connected acyclic chain of reviewed predecessors', () => {
    const { input, candidate, predecessor } = sena();
    const conflictingHistories: RequirementCandidate[][] = [
      [candidate, { ...predecessor, supersedesRevision: candidate.revision }],
      [
        candidate,
        predecessor,
        { ...predecessor, revision: 'orphaned-revision' },
      ],
      [candidate, predecessor, predecessor],
    ];
    for (const candidates of conflictingHistories) {
      expect(evaluateLiquidity({ ...input, candidates })).toMatchObject({
        outcome: 'no evaluable',
        reasons: ['RULE_APPLICABILITY_UNRESOLVED'],
      });
    }
  });

  it('abstains on competing snapshots for the same cited page', () => {
    const { input } = superfinanciera();
    expect(
      evaluateLiquidity({
        ...input,
        pages: [
          ...input.pages,
          { ...input.pages[1], text: 'Texto discrepante' },
        ],
      }),
    ).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['DOCUMENT_INCOMPLETE'],
    });
  });

  it('abstains when coverage or a referenced page is incomplete', () => {
    const { input } = superfinanciera();
    expect(
      evaluateLiquidity({ ...input, documentCoverage: 'incomplete' }),
    ).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['DOCUMENT_INCOMPLETE'],
    });
    expect(
      evaluateLiquidity({
        ...input,
        pages: input.pages.filter((page) => page.page !== 45),
      }),
    ).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['DOCUMENT_INCOMPLETE'],
    });
  });

  it('requires visual confirmation of quoted OCR text', () => {
    const { input } = superfinanciera();
    const pages = input.pages.map(
      (page): EvidencePage =>
        page.page === 46 ? { ...page, extractionMethod: 'ocr' } : page,
    );
    expect(evaluateLiquidity({ ...input, pages })).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['OCR_AMBIGUOUS'],
    });
    expect(
      evaluateLiquidity({
        ...input,
        pages: pages.map((page) => ({ ...page, visuallyConfirmed: true })),
      }).outcome,
    ).toBe('cumple');
  });

  it.each([
    { sha256: 'f'.repeat(64) },
    { sha256: 'invalid' },
    { quote: 'not present' },
    { start: -1 },
    { end: 9999 },
    { officialDocumentId: 'unrelated' },
    { extractorVersion: 'stale-extractor-version' },
    { contentMatch: 'unverified' },
  ] satisfies Partial<DocumentEvidenceRef>[])(
    'rejects invalid citation metadata %j',
    (changes) => {
      const { input, candidate } = superfinanciera();
      const [first, ...remaining] = candidate.evidence;
      const invalid = { ...first, ...changes };
      const result = evaluateLiquidity({
        ...input,
        candidates: [{ ...candidate, evidence: [invalid, ...remaining] }],
      });
      expect(result).toMatchObject({
        outcome: 'no evaluable',
        reasons: ['DOCUMENT_REFERENCE_INVALID'],
      });
      expect(result.evidenceUsed).not.toContainEqual(invalid);
    },
  );

  it('keeps equal duplicate facts and repeated evaluations deterministic', () => {
    const first = verifiedFact('1.00');
    const second = verifiedFact('1.0', { id: 'synthetic-rup-b' });
    const before = superfinanciera([second, first, first]).input;
    const copy = structuredClone(before);
    const result = evaluateLiquidity(before);
    expect(result).toEqual(evaluateLiquidity(before));
    expect(result).toEqual(
      evaluateLiquidity({ ...before, facts: [...before.facts].reverse() }),
    );
    expect(before).toEqual(copy);
    expect(result).toMatchObject({
      outcome: 'cumple',
      factIds: ['synthetic-rup-a', 'synthetic-rup-b'],
    });
    expect(result.factEvidenceUsed).toHaveLength(2);
  });

  it('abstains on contradictory accredited values', () => {
    const { input } = superfinanciera([
      verifiedFact('1'),
      verifiedFact('0.8', { id: 'synthetic-rup-b' }),
    ]);
    expect(evaluateLiquidity(input)).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['FACT_CONFLICT'],
      factIds: ['synthetic-rup-a', 'synthetic-rup-b'],
    });
  });

  it('ignores facts for a different profile or subject and rejects unsupported applicants', () => {
    const { input } = superfinanciera();
    for (const mismatch of [
      { subjectId: 'another-contractor' },
      { profileId: asProfileId('profile-b') },
    ]) {
      expect(evaluateLiquidity({ ...input, ...mismatch })).toMatchObject({
        outcome: 'sin acreditar',
        reasons: ['MISSING_ACCREDITATION'],
      });
    }
    expect(
      evaluateLiquidity({ ...input, applicantKind: 'consortium' }),
    ).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['UNSUPPORTED_APPLICANT'],
    });
  });

  it('rejects invalid calendar dates and pending reviews', () => {
    const { input, candidate } = superfinanciera();
    expect(
      evaluateLiquidity({ ...input, referenceDate: '2026-02-30' }),
    ).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['INVALID_REFERENCE_DATE'],
    });
    expect(
      evaluateLiquidity({
        ...input,
        candidates: [{ ...candidate, review: 'pending' }],
      }),
    ).toMatchObject({
      outcome: 'no evaluable',
      reasons: ['RULE_NOT_REVIEWED'],
    });
  });
});

describe('compareDeclaredLiquidity', () => {
  const rule = {
    operator: 'gte',
    unit: 'ratio',
    threshold: '1.25',
    period: { kind: 'exact_cutoff', date: '2025-12-31' },
    zeroCurrentLiabilities: 'unresolved',
  } as const;

  it.each([
    ['1.25', '100', '2025-12-31', 'meets_threshold'],
    ['1.249999999999999999', '100', '2025-12-31', 'below_threshold'],
    ['5', '100', '2024-12-31', 'undetermined'],
    [null, '0', '2025-12-31', 'undetermined'],
  ])(
    'compares ratio %s, liabilities %s and period %s',
    (reportedRatio, currentLiabilitiesCop, periodEnd, comparison) => {
      expect(
        compareDeclaredLiquidity(rule, {
          reportedRatio,
          currentLiabilitiesCop,
          periodEnd,
        }),
      ).toEqual({
        evidenceLevel: 'self_declared',
        comparison,
        reportedRatio,
        threshold: rule.threshold,
      });
    },
  );
});
