import { requireTestDatabaseUrl } from '../../../../shared/testing/test-database-url';
import { Pool } from 'pg';
import { PostgresOpportunityRepository } from './postgres-opportunity.repository';
import { migrateTestDatabase } from '../../../../shared/testing/migrate-test-database';
import { Opportunity } from '../../../domain/entities/opportunity.entity';
import { asOpportunityId } from '../../../../shared/domain/typed-id';

const TEST_DATABASE_URL = requireTestDatabaseUrl();

describe('PostgresOpportunityRepository (Real Test Database)', () => {
  let pool: Pool;
  let repo: PostgresOpportunityRepository;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await migrateTestDatabase(pool);
    repo = new PostgresOpportunityRepository(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM opportunities;');
    await pool.query('DELETE FROM sync_state;');
  });

  const createSampleOpportunity = (
    overrides?: Partial<Opportunity>,
  ): Opportunity => ({
    id: asOpportunityId('opp-test-1'),
    title: 'Suministro de equipos de computo',
    description: 'Adquisicion de portatiles corporativos de alto desempeno',
    contractingEntity: {
      name: 'Alcaldia de Medellin',
      taxId: '890905211',
    },
    location: {
      city: 'Medellin',
      department: 'Antioquia',
      departmentRaw: 'Antioquia',
    },
    amount: {
      amount: 150_000_000,
      currency: 'COP',
    },
    amountKnown: true,
    contractType: 'Suministro',
    procurementModality: 'Seleccion abreviada',
    isCompetitive: true,
    categoryCode: '43211500',
    publishedAt: new Date('2026-03-01T10:00:00.000Z'),
    lastPublishedAt: new Date('2026-03-02T10:00:00.000Z'),
    closingDate: new Date('2026-03-20T17:00:00.000Z'),
    isOpenForSubmission: true,
    status: 'Published',
    source: {
      sourceName: 'SECOP',
      externalId: 'CO1.REQ.5555',
      humanReference: 'MED-SUM-2026',
      originalUrl: 'https://community.secop.gov.co/5555',
    },
    analysis: {
      summary: 'Compra de 100 computadores portatiles para colegios',
      requirements: [{ text: 'Garantia 3 anos', type: 'technical' }],
      embeddingGeneratedAt: null,
    },
    changeHistory: [],
    ...overrides,
  });

  it('saves and retrieves an opportunity by ID from real database', async () => {
    const opp = createSampleOpportunity();
    await repo.save(opp);

    const found = await repo.findById(opp.id);
    expect(found).not.toBeNull();
    expect(found?.id).toBe(opp.id);
    expect(found?.title).toBe(opp.title);
    expect(found?.description).toBe(opp.description);
    expect(found?.contractingEntity).toEqual(opp.contractingEntity);
    expect(found?.location).toEqual(opp.location);
    expect(found?.amount).toEqual(opp.amount);
    expect(found?.amountKnown).toBe(true);
    expect(found?.isCompetitive).toBe(true);
    expect(found?.categoryCode).toBe('43211500');
    expect(found?.lastPublishedAt).toEqual(opp.lastPublishedAt);
    expect(found?.closingDate).toEqual(opp.closingDate);
    expect(found?.analysis?.summary).toBe(
      'Compra de 100 computadores portatiles para colegios',
    );
  });

  it.each([{ summary: null }, {}, { summary: '' }])(
    'reads a persisted analysis without text (%p) as a null summary and preserves metadata',
    async (legacySummary) => {
      const opportunity = createSampleOpportunity();
      const storedAnalysis = {
        ...legacySummary,
        summaryStatus: 'unavailable',
        requirements: [{ text: 'Garantia 3 anos', type: 'technical' }],
        embeddingGeneratedAt: '2026-03-02T10:00:00.000Z',
        contentHash: 'stored-analysis-hash',
      };

      await repo.save(opportunity);
      await pool.query('UPDATE opportunities SET analysis = $2 WHERE id = $1', [
        opportunity.id,
        JSON.stringify(storedAnalysis),
      ]);

      expect((await repo.findById(opportunity.id))?.analysis).toEqual({
        ...storedAnalysis,
        summary: null,
        embeddingGeneratedAt: new Date(storedAnalysis.embeddingGeneratedAt),
      });
    },
  );

  it('persists null categoryCode, isCompetitive=false and amountKnown=false', async () => {
    const opp = createSampleOpportunity({
      id: asOpportunityId('opp-nullable'),
      source: {
        sourceName: 'SECOP',
        externalId: 'CO1.REQ.NULLABLE',
        humanReference: 'REF-NULL',
        originalUrl: 'https://secop.gov.co/null',
      },
      categoryCode: null,
      isCompetitive: false,
      amountKnown: false,
      amount: { amount: 0, currency: 'COP' },
    });

    await repo.save(opp);

    const found = await repo.findById(opp.id);
    expect(found?.categoryCode).toBeNull();
    expect(found?.isCompetitive).toBe(false);
    expect(found?.amountKnown).toBe(false);
  });

  it('updates an existing opportunity on conflict (upsert)', async () => {
    const opp = createSampleOpportunity();
    await repo.save(opp);

    const updatedOpp: Opportunity = {
      ...opp,
      title: 'Suministro de equipos de computo - Adenda 1',
      status: 'Amended',
      changeHistory: [
        {
          field: 'closingDate',
          previousValue: opp.closingDate!.toISOString(),
          newValue: '2026-03-25T17:00:00.000Z',
          detectedAt: new Date('2026-03-10T12:00:00.000Z'),
          material: true,
        },
      ],
    };

    await repo.save(updatedOpp);

    const found = await repo.findById(opp.id);
    expect(found?.title).toBe('Suministro de equipos de computo - Adenda 1');
    expect(found?.status).toBe('Amended');
    expect(found?.changeHistory).toHaveLength(1);
    expect(found?.changeHistory[0].field).toBe('closingDate');
    expect(found?.changeHistory[0].material).toBe(true);
  });

  it('saves multiple opportunities in a single transaction with saveMany and retrieves with findByExternalIds', async () => {
    const opp1 = createSampleOpportunity({
      id: asOpportunityId('opp-batch-1'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-BATCH-1',
        humanReference: 'REF-B1',
        originalUrl: 'https://secop.gov.co/b1',
      },
    });
    const opp2 = createSampleOpportunity({
      id: asOpportunityId('opp-batch-2'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-BATCH-2',
        humanReference: 'REF-B2',
        originalUrl: 'https://secop.gov.co/b2',
      },
    });

    await repo.saveMany([opp1, opp2]);

    const found = await repo.findByExternalIds([
      'EXT-BATCH-1',
      'EXT-BATCH-2',
      'EXT-MISSING',
    ]);
    expect(found).toHaveLength(2);
    expect(found.map((o) => o.source.externalId).sort()).toEqual([
      'EXT-BATCH-1',
      'EXT-BATCH-2',
    ]);
  });

  it('stores and advances sync_state watermark monotonically', async () => {
    expect(await repo.getSyncState('SECOP')).toBeNull();

    const w1 = new Date('2026-10-10T00:00:00.000Z');
    const t1 = new Date('2026-10-15T10:00:00.000Z');
    await repo.saveSyncState('SECOP', { lastSuccessAt: t1, watermark: w1 });

    const state1 = await repo.getSyncState('SECOP');
    expect(state1?.lastSuccessAt).toEqual(t1);
    expect(state1?.watermark).toEqual(w1);

    // Older watermark does not move watermark backwards
    const wOlder = new Date('2026-10-05T00:00:00.000Z');
    const t2 = new Date('2026-10-15T14:00:00.000Z');
    await repo.saveSyncState('SECOP', { lastSuccessAt: t2, watermark: wOlder });

    const state2 = await repo.getSyncState('SECOP');
    expect(state2?.lastSuccessAt).toEqual(t2);
    expect(state2?.watermark).toEqual(w1);
  });

  it('finds opportunity by external source ID (SECOP ID)', async () => {
    const opp = createSampleOpportunity();
    await repo.save(opp);

    const found = await repo.findByExternalId('CO1.REQ.5555');
    expect(found).not.toBeNull();
    expect(found?.id).toBe(opp.id);
    expect(found?.source.externalId).toBe('CO1.REQ.5555');
  });

  it('returns null when searching for non-existent ID or external ID', async () => {
    expect(await repo.findById(asOpportunityId('non-existent'))).toBeNull();
    expect(await repo.findByExternalId('non-existent-ext')).toBeNull();
  });

  it('filters opportunities by category prefix, department, and amount range', async () => {
    const opp1 = createSampleOpportunity({
      id: asOpportunityId('opp-1'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-1',
        humanReference: 'REF-1',
        originalUrl: 'https://secop.gov.co/1',
      },
      categoryCode: '43211500',
      location: { city: 'Medellin', department: 'Antioquia' },
      amount: { amount: 100_000_000, currency: 'COP' },
    });

    const opp2 = createSampleOpportunity({
      id: asOpportunityId('opp-2'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-2',
        humanReference: 'REF-2',
        originalUrl: 'https://secop.gov.co/2',
      },
      categoryCode: '72121400',
      location: { city: 'Bogota', department: 'Cundinamarca' },
      amount: { amount: 500_000_000, currency: 'COP' },
    });

    const opp3 = createSampleOpportunity({
      id: asOpportunityId('opp-3'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-3',
        humanReference: 'REF-3',
        originalUrl: 'https://secop.gov.co/3',
      },
      categoryCode: '80111600',
      location: {
        city: 'Bogota',
        department: 'Bogotá D.C.',
        departmentRaw: 'Bogotá D.C.',
      },
      amount: { amount: 700_000_000, currency: 'COP' },
    });

    await repo.save(opp1);
    await repo.save(opp2);
    await repo.save(opp3);

    const filteredByCategory = await repo.findByFilters({
      categoryCode: 'V1.43',
    });
    expect(filteredByCategory).toHaveLength(1);
    expect(filteredByCategory[0].id).toBe('opp-1');

    const filteredByDept = await repo.findByFilters({
      department: 'Antioquia',
    });
    expect(filteredByDept).toHaveLength(1);
    expect(filteredByDept[0].id).toBe('opp-1');

    const filteredByBogota = await repo.findByFilters({ department: 'bogota' });
    expect(filteredByBogota).toHaveLength(1);
    expect(filteredByBogota[0].id).toBe('opp-3');

    const filteredByAmount = await repo.findByFilters({
      amountMin: 200_000_000,
      amountMax: 600_000_000,
    });
    expect(filteredByAmount).toHaveLength(1);
    expect(filteredByAmount[0].id).toBe('opp-2');
  });

  it('supports findPaged with COUNT(*) OVER(), pagination and sorting', async () => {
    const oppA = createSampleOpportunity({
      id: asOpportunityId('opp-paged-1'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-P-1',
        humanReference: 'REF-P-1',
        originalUrl: 'https://secop.gov.co/p1',
      },
      publishedAt: new Date('2026-03-01T10:00:00.000Z'),
      closingDate: new Date('2028-04-01T17:00:00.000Z'),
      amount: { amount: 100_000_000, currency: 'COP' },
      isCompetitive: true,
      status: 'Published',
      procurementModality: 'Licitación pública',
    });

    const oppB = createSampleOpportunity({
      id: asOpportunityId('opp-paged-2'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-P-2',
        humanReference: 'REF-P-2',
        originalUrl: 'https://secop.gov.co/p2',
      },
      publishedAt: new Date('2026-03-05T10:00:00.000Z'),
      closingDate: new Date('2028-04-10T17:00:00.000Z'),
      amount: { amount: 300_000_000, currency: 'COP' },
      isCompetitive: true,
      status: 'Published',
      procurementModality: 'Selección abreviada',
    });

    const oppC = createSampleOpportunity({
      id: asOpportunityId('opp-paged-3'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-P-3',
        humanReference: 'REF-P-3',
        originalUrl: 'https://secop.gov.co/p3',
      },
      publishedAt: new Date('2026-03-10T10:00:00.000Z'),
      closingDate: new Date('2028-03-15T17:00:00.000Z'),
      amount: { amount: 50_000_000, currency: 'COP' },
      isCompetitive: true,
      status: 'Published',
      procurementModality: 'Contratación régimen especial (con ofertas)',
    });

    const oppNonCompetitive = createSampleOpportunity({
      id: asOpportunityId('opp-paged-4'),
      source: {
        sourceName: 'SECOP',
        externalId: 'EXT-P-4',
        humanReference: 'REF-P-4',
        originalUrl: 'https://secop.gov.co/p4',
      },
      publishedAt: new Date('2026-03-12T10:00:00.000Z'),
      closingDate: new Date('2028-03-20T17:00:00.000Z'),
      amount: { amount: 10_000_000, currency: 'COP' },
      isCompetitive: false,
      status: 'Published',
      procurementModality: 'Contratación directa',
    });

    await repo.save(oppA);
    await repo.save(oppB);
    await repo.save(oppC);
    await repo.save(oppNonCompetitive);

    // Test pagination
    const page1 = await repo.findPaged({
      page: 1,
      pageSize: 2,
      sort: 'publishedAt',
      order: 'asc',
    });
    expect(page1.total).toBe(3);
    expect(page1.page).toBe(1);
    expect(page1.pageSize).toBe(2);
    expect(page1.items).toHaveLength(2);
    expect(page1.items[0].id).toBe('opp-paged-1');
    expect(page1.items[1].id).toBe('opp-paged-2');

    const page2 = await repo.findPaged({
      page: 2,
      pageSize: 2,
      sort: 'publishedAt',
      order: 'asc',
    });
    expect(page2.total).toBe(3);
    expect(page2.page).toBe(2);
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0].id).toBe('opp-paged-3');

    // Test sort by amount desc
    const sortedAmount = await repo.findPaged({
      sort: 'amount',
      order: 'desc',
      pageSize: 10,
    });
    expect(sortedAmount.items[0].id).toBe('opp-paged-2');
    expect(sortedAmount.items[1].id).toBe('opp-paged-1');
    expect(sortedAmount.items[2].id).toBe('opp-paged-3');

    // Test filter onlyCompetitive
    const competitiveOnly = await repo.findPaged({ onlyCompetitive: true });
    expect(competitiveOnly.total).toBe(3);
    expect(competitiveOnly.items.every((it) => it.isCompetitive)).toBe(true);

    // Test filter modality
    const modalityFiltered = await repo.findPaged({
      modality: 'licitación pública',
    });
    expect(modalityFiltered.total).toBe(1);
    expect(modalityFiltered.items[0].id).toBe('opp-paged-1');
  });
});
