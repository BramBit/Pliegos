import { eligibilityProposalCandidateSchema } from '../modules/opportunity/infrastructure/eligibility-review.schemas';
import {
  asOpportunityId,
  asProfileId,
} from '../modules/shared/domain/typed-id';
import { ok } from '../modules/shared/domain/result';
import type { EligibilityCandidateProposer } from '../modules/opportunity/application/ports/eligibility-candidate-proposer.port';
import type {
  EligibilityDocument,
  EligibilityRepository,
  EligibilitySession,
} from '../modules/opportunity/application/ports/eligibility-repository.port';
import { LocalEligibilityCandidateProposer } from '../modules/opportunity/infrastructure/adapters/identification/local-eligibility-candidate-proposer';
import { classifyZeroLiabilityClause } from '../modules/opportunity/domain/services/zero-liability-clause';
import { compareDeclaredLiquidity } from '../modules/opportunity/domain/services/liquidity-evaluator';
import { ProposeEligibilityRequirements } from '../modules/opportunity/application/use-cases/propose-eligibility-requirements.use-case';

const scope = {
  ownerId: 'owner',
  profileId: asProfileId('profile'),
  opportunityId: asOpportunityId('SECOP'),
};
const text =
  'Personas jurídicas nacionales. Último año fiscal del RUP. Índice de liquidez mayor o igual a 1,00. Si el pasivo corriente es cero, cumple.';
const page = {
  pageNumber: 1,
  text,
  status: 'extracted',
  extractionMethod: 'digital',
  error: null,
} as const;
const document: EligibilityDocument = {
  fileId: 'file',
  sha256: 'a'.repeat(64),
  officialDocumentId: 'official',
  extractorVersion: 'test',
  status: 'extracted',
  pageCount: 1,
  limitations: [],
  pages: [page],
};

function fixture() {
  const session: jest.Mocked<EligibilitySession> = {
    isSecopOpportunity: jest.fn().mockResolvedValue(true),
    loadDocuments: jest.fn().mockResolvedValue([document]),
    addProposals: jest.fn().mockResolvedValue([
      {
        proposalId: 'pending',
        status: 'pending',
        indicator: 'liquidity',
        supported: true,
      },
    ]),
    listRequirementIds: jest.fn(),
    loadRules: jest.fn(),
    loadVerifiedFacts: jest.fn(),
    hasPendingLiquidityAmendment: jest.fn(),
    loadProposalCandidate: jest.fn(),
    addDeclaration: jest.fn(),
    loadDeclaration: jest.fn(),
    findEvaluation: jest.fn(),
    saveEvaluation: jest.fn(),
  };
  const repo: EligibilityRepository = {
    withScope: (_scope, run) => run(session),
  };
  return { repo, session };
}

describe('ProposeEligibilityRequirements', () => {
  it('normalizes cited values and persists only unverified, exact references', async () => {
    const { repo, session } = fixture();
    const useCase = new ProposeEligibilityRequirements(
      repo,
      new LocalEligibilityCandidateProposer(),
    );
    expect(await useCase.execute(scope, 'file')).toMatchObject({
      ok: true,
      value: [{ status: 'pending' }],
    });
    const [{ candidate }] = session.addProposals.mock.calls[0][0];
    expect(candidate).toMatchObject({
      indicator: 'liquidity',
      applicantKind: 'individual_colombian_company',
      rule: {
        operator: 'gte',
        threshold: '1.00',
        period: { kind: 'latest_fiscal_period_in_rup' },
        zeroCurrentLiabilities: 'explicitly_complies',
      },
    });
    expect(
      candidate.evidence.every(
        (ref) =>
          ref.contentMatch === 'unverified' &&
          ref.extractorVersion === 'test' &&
          text.slice(ref.start, ref.end) === ref.quote,
      ),
    ).toBe(true);
  });

  it('keeps an adenda citation preceding the liquidity excerpt', async () => {
    const { repo, session } = fixture();
    const revised = [
      'Adenda 001. La entidad requiere modificar el pliego definitivo.',
      'Antecedentes de la modificación. '.repeat(8),
      text,
    ].join('\n');
    session.loadDocuments.mockResolvedValue([
      { ...document, pages: [{ ...page, text: revised }] },
    ]);
    await new ProposeEligibilityRequirements(
      repo,
      new LocalEligibilityCandidateProposer(),
    ).execute(scope, 'file');
    expect(session.addProposals.mock.calls[0][0][0].candidate.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          purpose: 'supersession',
          quote: expect.stringContaining('Adenda 001'),
        }),
      ]),
    );
  });

  it.each([
    ['Se ajusta la regla financiera.', 'Se ajusta la regla financiera'],
    ['ADENDA 02: Aclaraciones.', 'ADENDA 02: Aclaraciones'],
    [
      'Se rectifican los requisitos financieros.',
      'Se rectifican los requisitos financieros',
    ],
    [
      'La regla financiera queda ajustada a las condiciones del nuevo cronograma.',
      'La regla financiera queda ajustada',
    ],
  ])(
    'retains an anchored amendment signal even when identification returns no draft: %s',
    async (content, quote) => {
      const { repo, session } = fixture();
      session.loadDocuments.mockResolvedValue([
        { ...document, pages: [{ ...page, text: content }] },
      ]);
      const proposer: EligibilityCandidateProposer = {
        version: 'fixture',
        propose: async () => ok([]),
      };
      await new ProposeEligibilityRequirements(repo, proposer).execute(
        scope,
        'file',
      );
      expect(session.addProposals.mock.calls[0][0][0].candidate).toMatchObject({
        indicator: 'liquidity',
        rule: null,
        evidence: [
          {
            purpose: 'supersession',
            page: 1,
            quote,
            start: 0,
            end: quote.length,
          },
        ],
      });
    },
  );

  it.each([false, true])(
    'keeps all valid provider citations and adds an inline amendment only when missing (%s)',
    async (cited) => {
      const { repo, session } = fixture();
      const amendment =
        'Mediante la Adenda 01 se modifica el numeral 5 del pliego';
      const threshold = 'Índice de liquidez mayor o igual a 1,00';
      const clauses = [
        'Personas jurídicas nacionales',
        'Último año fiscal del RUP',
        'Soporte financiero A',
        'Soporte financiero B',
        'Soporte financiero C',
        'Soporte financiero D',
        'Soporte financiero E',
      ];
      const content = [amendment, threshold, ...clauses].join('. ') + '.';
      session.loadDocuments.mockResolvedValue([
        { ...document, pages: [{ ...page, text: content }] },
      ]);
      const providerCitations = [
        ...clauses
          .slice(0, cited ? 6 : 7)
          .map((quote) => ({ page: 1, quote, purpose: 'period' as const })),
        ...(cited
          ? [{ page: 1, quote: amendment, purpose: 'supersession' as const }]
          : []),
        // Keep critical evidence last to catch silent citation truncation.
        { page: 1, quote: threshold, purpose: 'threshold' as const },
      ];
      const proposer: EligibilityCandidateProposer = {
        version: 'fixture',
        propose: async () =>
          ok([{ indicator: 'liquidity', citations: providerCitations }]),
      };
      await new ProposeEligibilityRequirements(repo, proposer).execute(
        scope,
        'file',
      );
      const { candidate } = session.addProposals.mock.calls[0][0][0];
      expect(
        eligibilityProposalCandidateSchema.safeParse({
          ...candidate,
          evidence: candidate.evidence.map((ref) => ({
            ...ref,
            fileId: 'bae5ec8e-380b-4fc2-a0a9-47e078c393f7',
          })),
        }).success,
      ).toBe(true);
      expect(candidate.rule?.threshold).toBe('1.00');
      expect(candidate.evidence).toHaveLength(cited ? 8 : 9);
      expect(candidate.evidence).toEqual(
        expect.arrayContaining(
          providerCitations.map((citation) =>
            expect.objectContaining(citation),
          ),
        ),
      );
      expect(
        candidate.evidence.filter(({ purpose }) => purpose === 'supersession'),
      ).toHaveLength(1);
      expect(
        candidate.evidence.every(
          ({ start, end, quote }) => content.slice(start, end) === quote,
        ),
      ).toBe(true);
    },
  );

  it('keeps amendment uncertainty when a provider fails on the selected page', async () => {
    const { repo, session } = fixture();
    session.loadDocuments.mockResolvedValue([
      { ...document, pages: [{ ...page, text: 'ADENDA 03\n' + text }] },
    ]);
    const proposer: EligibilityCandidateProposer = {
      version: 'fixture',
      propose: async () => ({ ok: false, error: 'provider_timeout' }),
    };
    expect(
      await new ProposeEligibilityRequirements(repo, proposer).execute(
        scope,
        'file',
      ),
    ).toMatchObject({ ok: true });
    expect(session.addProposals.mock.calls[0][0][0].candidate).toMatchObject({
      indicator: 'liquidity',
      rule: null,
      evidence: [{ purpose: 'supersession', quote: 'ADENDA 03' }],
    });
  });

  it.each([
    [
      'Si el pasivo corriente es cero, el proponente cumple.',
      'affirmative',
      'explicitly_complies',
      'meets_threshold',
    ],
    [
      'Cuando el pasivo corriente sea igual a cero (0), los proponentes cumplirán con el indicador.',
      'affirmative',
      'explicitly_complies',
      'meets_threshold',
    ],
    [
      'Si el pasivo corriente es cero, el proponente cumple; sin embargo, queda excluido.',
      'ambiguous',
      'unresolved',
      'undetermined',
    ],
    [
      'Si el pasivo corriente es cero, el proponente cumple. No obstante, queda excluido.',
      'ambiguous',
      'unresolved',
      'undetermined',
    ],
    [
      'Si el pasivo corriente es cero, se entenderá que cumple.',
      'affirmative',
      'explicitly_complies',
      'meets_threshold',
    ],
    [
      'Si el pasivo corriente es cero, el proponente cumple el requisito de liquidez.',
      'affirmative',
      'explicitly_complies',
      'meets_threshold',
    ],
    [
      'Si el pasivo corriente es cero, el proponente no cumple.',
      'negative',
      'none',
      'undetermined',
    ],
    [
      'Si los pasivos corrientes son 0, los oferentes no cumplirán con el requisito.',
      'negative',
      'none',
      'undetermined',
    ],
    [
      'Cuando el pasivo corriente sea cero, la empresa incumple el indicador.',
      'negative',
      'none',
      'undetermined',
    ],
    [
      'Queda prohibido considerar que si el pasivo corriente es cero, el proponente cumple.',
      'ambiguous',
      'unresolved',
      'undetermined',
    ],
    [
      'Es falso que si el pasivo corriente es cero, el proponente cumple.',
      'ambiguous',
      'unresolved',
      'undetermined',
    ],
    [
      'Se niega que si el pasivo corriente es cero, el proponente cumple.',
      'ambiguous',
      'unresolved',
      'undetermined',
    ],
    [
      'Solo si el pasivo corriente es cero, el proponente cumple.',
      'ambiguous',
      'unresolved',
      'undetermined',
    ],
    [
      'Cuando no exista pasivo corriente, el proponente no cumple.',
      'negative',
      'none',
      'undetermined',
    ],
    [
      'Si el pasivo corriente es cero, cumple. Cuando no exista pasivo corriente, el proponente no cumple.',
      'contradictory',
      'unresolved',
      'undetermined',
    ],
    [
      'Si el pasivo corriente es cero, el proponente podría cumplir.',
      'ambiguous',
      'unresolved',
      'undetermined',
    ],
    [
      'Si el pasivo corriente es cero, cumple si cuenta con aval.',
      'ambiguous',
      'unresolved',
      'undetermined',
    ],
    [
      'Si el pasivo corriente es cero, cumple. Si el pasivo corriente es cero, no cumple.',
      'contradictory',
      'unresolved',
      'undetermined',
    ],
  ])(
    'handles the polarity of zero liabilities: %s',
    async (clause, classification, normalized, comparison) => {
      const { repo, session } = fixture();
      const content = text.slice(0, text.indexOf('Si el pasivo')) + clause;
      session.loadDocuments.mockResolvedValue([
        { ...document, pages: [{ ...page, text: content }] },
      ]);
      expect(classifyZeroLiabilityClause([clause])).toBe(classification);
      await new ProposeEligibilityRequirements(
        repo,
        new LocalEligibilityCandidateProposer(),
      ).execute(scope, 'file');
      const { rule } = session.addProposals.mock.calls[0][0][0].candidate;
      expect(rule?.zeroCurrentLiabilities).toBe(normalized);
      if (!rule) throw new Error('The threshold fixture should normalize');
      expect(
        compareDeclaredLiquidity(rule, {
          periodEnd: '2025-12-31',
          reportedRatio: null,
          currentLiabilitiesCop: '0',
        }).comparison,
      ).toBe(comparison);
    },
  );

  it('keeps zero liabilities unresolved when another page contradicts the cited favorable clause', async () => {
    const { repo, session } = fixture();
    const contradiction =
      'Si el pasivo corriente es cero, el proponente no cumple.';
    session.loadDocuments.mockResolvedValue([
      {
        ...document,
        pageCount: 2,
        pages: [page, { ...page, pageNumber: 2, text: contradiction }],
      },
    ]);
    await new ProposeEligibilityRequirements(
      repo,
      new LocalEligibilityCandidateProposer(),
    ).execute(scope, 'file');
    expect(
      session.addProposals.mock.calls[0][0][0].candidate.rule
        ?.zeroCurrentLiabilities,
    ).toBe('unresolved');
  });

  it('does not infer a favorable zero-liability clause from a truncated provider excerpt', async () => {
    const { repo, session } = fixture();
    const clause =
      'Si el pasivo corriente es cero, cumple siempre que cuente con aval.';
    const threshold = 'Índice de liquidez mayor o igual a 1,00';
    session.loadDocuments.mockResolvedValue([
      {
        ...document,
        pages: [
          {
            ...page,
            text: text.slice(0, text.indexOf('Si el pasivo')) + clause,
          },
        ],
      },
    ]);
    const proposer: EligibilityCandidateProposer = {
      version: 'fixture',
      propose: async () =>
        ok([
          {
            indicator: 'liquidity',
            citations: [
              { page: 1, purpose: 'threshold', quote: threshold },
              {
                page: 1,
                purpose: 'period',
                quote: 'Último año fiscal del RUP',
              },
              {
                page: 1,
                purpose: 'exception',
                quote: 'Si el pasivo corriente es cero, cumple',
              },
            ],
          },
        ]),
    };
    await new ProposeEligibilityRequirements(repo, proposer).execute(
      scope,
      'file',
    );
    expect(
      session.addProposals.mock.calls[0][0][0].candidate.rule
        ?.zeroCurrentLiabilities,
    ).toBe('unresolved');
  });

  it('retains unsupported discovery results without a normalized rule', async () => {
    const { repo, session } = fixture();
    session.loadDocuments.mockResolvedValue([
      {
        ...document,
        pages: [{ ...page, text: 'Nivel de endeudamiento máximo del RUP.' }],
      },
    ]);
    await new ProposeEligibilityRequirements(
      repo,
      new LocalEligibilityCandidateProposer(),
    ).execute(scope, 'file');
    expect(session.addProposals.mock.calls[0][0][0].candidate).toMatchObject({
      indicator: 'indebtedness',
      rule: null,
    });
  });

  it.each([
    { page: 2, quote: text },
    { page: 1, quote: 'nonexistent' },
  ])('rejects unmatched citations %#', async (citation) => {
    const { repo, session } = fixture();
    const proposer: EligibilityCandidateProposer = {
      version: 'fixture',
      propose: async () =>
        ok([
          {
            indicator: 'liquidity',
            citations: [{ ...citation, purpose: 'threshold' }],
          },
        ]),
    };
    expect(
      await new ProposeEligibilityRequirements(repo, proposer).execute(
        scope,
        'file',
      ),
    ).toEqual({ ok: false, error: 'invalid_citation' });
    expect(session.addProposals).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...document, status: 'partially_extracted' }, 'document_incomplete'],
    [
      { ...document, pages: [{ ...page, extractionMethod: 'ocr' }] },
      'ambiguous_ocr',
    ],
  ] as const)(
    'rejects unsupported extraction %# before selecting pages',
    async (input, error) => {
      const { repo, session } = fixture();
      session.loadDocuments.mockResolvedValue([input]);
      const proposer = {
        version: 'fixture',
        propose: jest.fn<
          ReturnType<EligibilityCandidateProposer['propose']>,
          Parameters<EligibilityCandidateProposer['propose']>
        >(),
      };
      expect(
        await new ProposeEligibilityRequirements(repo, proposer).execute(
          scope,
          'file',
        ),
      ).toEqual({ ok: false, error });
      expect(proposer.propose).not.toHaveBeenCalled();
    },
  );

  it('checks document identity again after proposing and before storing', async () => {
    const { repo, session } = fixture();
    session.loadDocuments
      .mockResolvedValueOnce([document])
      .mockResolvedValueOnce([{ ...document, sha256: 'b'.repeat(64) }]);
    expect(
      await new ProposeEligibilityRequirements(
        repo,
        new LocalEligibilityCandidateProposer(),
      ).execute(scope, 'file'),
    ).toEqual({ ok: false, error: 'document_changed' });
    expect(session.addProposals).not.toHaveBeenCalled();
  });
});
