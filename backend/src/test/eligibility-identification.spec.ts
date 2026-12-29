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
