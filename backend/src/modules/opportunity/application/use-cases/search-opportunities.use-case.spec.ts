import { SearchOpportunitiesUseCase } from './search-opportunities.use-case';
import { OpportunityRepositoryPort } from '../../domain/ports/opportunity.repository.port';
import {
  SearchIndexPort,
  CandidateRetrievalQuery,
  CandidateRetrievalFilters,
  CandidateRetrievalResult,
} from '../../domain/ports/search-index.port';
import { Opportunity } from '../../domain/entities/opportunity.entity';
import { OpportunityFilters } from '../../domain/value-objects/opportunity-filters';
import {
  OpportunityId,
  asOpportunityId,
} from '../../../shared/domain/typed-id';
import { createMoney } from '../../domain/value-objects/money.vo';
import { HashEmbedder } from '../../../shared/testing/hash-embedder';

class FakeRepo implements OpportunityRepositoryPort {
  public data: Map<string, Opportunity> = new Map();

  async save(opportunity: Opportunity): Promise<void> {
    this.data.set(opportunity.id, opportunity);
  }

  async saveMany(opportunities: Opportunity[]): Promise<void> {
    for (const opp of opportunities) {
      this.data.set(opp.id, opp);
    }
  }

  async saveAnalysis(
    id: OpportunityId,
    analysis: Opportunity['analysis'],
  ): Promise<void> {
    const existing = this.data.get(id);
    if (existing) {
      this.data.set(id, { ...existing, analysis });
    }
  }

  async findById(id: OpportunityId): Promise<Opportunity | null> {
    return this.data.get(id) ?? null;
  }

  async findByExternalId(_externalId: string): Promise<Opportunity | null> {
    return null;
  }

  async findByExternalIds(_externalIds: string[]): Promise<Opportunity[]> {
    return [];
  }

  async findByFilters(filters: OpportunityFilters): Promise<Opportunity[]> {
    let result = Array.from(this.data.values());
    if (filters.categoryCode) {
      result = result.filter((o) => o.categoryCode === filters.categoryCode);
    }
    if (filters.department) {
      result = result.filter(
        (o) => o.location.department === filters.department,
      );
    }
    return result;
  }

  async findPaged(filters: OpportunityFilters) {
    let result = Array.from(this.data.values());
    if (filters.categoryCode) {
      result = result.filter((o) => o.categoryCode === filters.categoryCode);
    }
    if (filters.department) {
      result = result.filter(
        (o) => o.location.department === filters.department,
      );
    }
    const page = filters.page ?? 1;
    const pageSize = filters.pageSize ?? 20;
    const offset = (page - 1) * pageSize;
    return {
      items: result.slice(offset, offset + pageSize),
      total: result.length,
      page,
      pageSize,
    };
  }
}

class FakeSearchIndex implements SearchIndexPort {
  public indexed: Opportunity[] = [];
  public returnIds: OpportunityId[] = [];
  public lastQuery?: CandidateRetrievalQuery;
  public lastFilters: CandidateRetrievalFilters = {};
  public lastLimit = 0;

  async indexOpportunity(opportunity: Opportunity): Promise<void> {
    this.indexed.push(opportunity);
  }

  async semanticSearch(
    _queryVector: number[],
    _filters: OpportunityFilters,
  ): Promise<OpportunityId[]> {
    return this.returnIds;
  }

  async similarities(
    _profileVector: number[],
    _opportunityIds: OpportunityId[],
  ): Promise<Map<OpportunityId, number>> {
    return new Map();
  }

  async retrieveCandidates(
    query: CandidateRetrievalQuery,
    filters: CandidateRetrievalFilters,
    limit: number,
  ): Promise<CandidateRetrievalResult> {
    this.lastQuery = query;
    this.lastFilters = filters;
    this.lastLimit = limit;

    return {
      items: this.returnIds.map((id, i) => ({
        id,
        cosine: 0.7,
        textRank: 0.5,
        fusedScore: 1 / (60 + i + 1),
      })),
      level: 'hybrid',
      degraded: false,
    };
  }
}

const mustCreateMoney = (amount: number) => {
  const result = createMoney(amount);
  if (!result.ok) throw new Error(`Money failed for ${amount}`);
  return result.value;
};

describe('SearchOpportunitiesUseCase', () => {
  let repo: FakeRepo;
  let searchIndex: FakeSearchIndex;
  let embedder: HashEmbedder;
  let useCase: SearchOpportunitiesUseCase;

  const opp1: Opportunity = {
    id: asOpportunityId('opp-1'),
    title: 'Servicios de desarrollo de software',
    description: 'Desarrollo de aplicaciones web',
    contractingEntity: { name: 'DNP', taxId: '800111222' },
    location: { city: 'Bogotá', department: 'Bogotá D.C.' },
    amount: mustCreateMoney(80_000_000),
    amountKnown: true,
    contractType: 'Servicios',
    procurementModality: 'Concurso de méritos',
    isCompetitive: true,
    categoryCode: 'V1.43230000',
    publishedAt: new Date('2026-10-01'),
    lastPublishedAt: new Date('2026-10-01'),
    closingDate: new Date(Date.now() + 30 * 86_400_000),
    isOpenForSubmission: true,
    status: 'Published',
    source: {
      sourceName: 'SECOP',
      externalId: '101',
      humanReference: 'DNP-01',
      originalUrl: 'https://secop.gov.co/101',
    },
    analysis: null,
    changeHistory: [],
  };

  const opp2: Opportunity = {
    ...opp1,
    id: asOpportunityId('opp-2'),
    title: 'Adquisición de computadores portátiles',
    categoryCode: 'V1.43211500',
    location: { city: 'Medellín', department: 'Antioquia' },
  };

  beforeEach(() => {
    repo = new FakeRepo();
    repo.save(opp1);
    repo.save(opp2);
    searchIndex = new FakeSearchIndex();
    embedder = new HashEmbedder();
    useCase = new SearchOpportunitiesUseCase(repo, searchIndex, embedder);
  });

  it('performs structured filter search when no semantic query is provided', async () => {
    const result = await useCase.execute({
      filters: { department: 'Bogotá D.C.' },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(1);
      expect(result.value[0].id).toBe('opp-1');
    }
    expect(searchIndex.lastQuery).toBeUndefined();
    expect(embedder.calls).toBe(0);
  });

  it('performs hybrid candidate retrieval when query is provided, returning ranked opportunities', async () => {
    searchIndex.returnIds = [
      asOpportunityId('opp-2'),
      asOpportunityId('opp-1'),
    ];

    const result = await useCase.execute({
      query: 'laptops y hardware para oficina',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(2);
      expect(result.value[0].id).toBe('opp-2');
      expect(result.value[1].id).toBe('opp-1');
    }

    expect(searchIndex.lastQuery?.text).toBe('laptops y hardware para oficina');
    expect(searchIndex.lastQuery?.mode).toBe('user');
    expect(searchIndex.lastQuery?.vector).toHaveLength(768);
  });

  it('passes hard exclusions, strict filters and tier criteria to the retriever', async () => {
    searchIndex.returnIds = [asOpportunityId('opp-1')];

    const filters: OpportunityFilters = {
      categoryCode: 'V1.43230000',
      contractType: 'Servicios',
      modality: ' CONCURSO DE MÉRITOS ',
      status: 'Published',
    };
    const result = await useCase.execute({
      query: 'software',
      filters,
    });

    expect(result.ok).toBe(true);
    expect(searchIndex.lastFilters).toEqual(
      expect.objectContaining({
        hardExclusionsOnly: true,
        contractType: 'Servicios',
        modality: ' CONCURSO DE MÉRITOS ',
        status: 'Published',
        excludeCriteriaMismatches: expect.objectContaining({
          categoryPrefixes: ['V1.43230000'],
        }),
      }),
    );
    if (result.ok) {
      expect(result.value[0].matchTier).toBe(1);
    }

    await useCase.execute({
      query: 'software',
      filters: { ...filters, includeMismatches: true },
    });
    expect(searchIndex.lastFilters).toMatchObject({
      hardExclusionsOnly: true,
      status: 'Published',
      excludeCriteriaMismatches: undefined,
    });
  });

  it.each<{ label: string; changed: Partial<Opportunity> }>([
    { label: 'status', changed: { status: 'Closed' } },
    {
      label: 'modality',
      changed: { procurementModality: 'Licitación pública' },
    },
    { label: 'contract type', changed: { contractType: 'Obras' } },
    { label: 'competitiveness', changed: { isCompetitive: false } },
    { label: 'closing date', changed: { closingDate: new Date('2000-01-01') } },
  ])(
    'revalidates $label after retrieving candidate IDs',
    async ({ changed }) => {
      searchIndex.returnIds = [opp1.id, opp2.id];
      const retrieve = searchIndex.retrieveCandidates.bind(searchIndex);
      jest
        .spyOn(searchIndex, 'retrieveCandidates')
        .mockImplementationOnce(async (...args) => {
          const candidates = await retrieve(...args);
          await repo.save({ ...opp1, ...changed });
          return candidates;
        });

      const result = await useCase.executePaged({
        q: 'software',
        filters: {
          status: 'Published',
          modality: ' CONCURSO DE MÉRITOS ',
          contractType: 'Servicios',
          includeMismatches: true,
        },
      });

      expect(result).toMatchObject({
        ok: true,
        value: {
          items: [{ id: opp2.id }],
          total: 1,
          tierCounts: { 1: 1, 2: 0, 3: 0 },
        },
      });
    },
  );

  it('executes paginated search without query using repository findPaged', async () => {
    const result = await useCase.executePaged({
      filters: { page: 1, pageSize: 1, department: 'Bogotá D.C.' },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.total).toBe(1);
      expect(result.value.page).toBe(1);
      expect(result.value.pageSize).toBe(1);
      expect(result.value.items).toHaveLength(1);
      expect(result.value.items[0].id).toBe('opp-1');
    }
  });

  it('executes paginated search with query, honors sort by amount and pagination', async () => {
    searchIndex.returnIds = [
      asOpportunityId('opp-1'),
      asOpportunityId('opp-2'),
    ];

    const result = await useCase.executePaged({
      q: 'computadores y software',
      filters: { sort: 'amount', order: 'desc', page: 1, pageSize: 10 },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.total).toBe(2);
      expect(result.value.page).toBe(1);
      expect(result.value.items).toHaveLength(2);
    }
  });
});
