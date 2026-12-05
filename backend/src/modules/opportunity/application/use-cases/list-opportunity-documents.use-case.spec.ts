import { asOpportunityId } from '../../../shared/domain/typed-id';
import { createOpportunity } from '../../domain/entities/opportunity.entity';
import {
  IndexedDocumentRecord,
  OpportunityDocumentSourcePort,
} from '../../domain/ports/opportunity-document-source.port';
import { ListOpportunityDocumentsUseCase } from './list-opportunity-documents.use-case';

const opportunityId = asOpportunityId('legacy-opportunity');
const portfolioId = 'CO1.BDOS.9';
const opportunity = createOpportunity({
  id: opportunityId,
  title: 'Test opportunity',
  contractingEntity: { name: 'Test', taxId: '1' },
  amount: { amount: 0, currency: 'COP' },
  location: { city: null, department: null },
  categoryCode: null,
  isOpenForSubmission: true,
  contractType: 'Test',
  procurementModality: 'Test',
  publishedAt: new Date('2026-04-01'),
  status: 'Published',
  source: {
    sourceName: 'SECOP',
    externalId: 'CO1.REQ.9',
    humanReference: 'Test',
    originalUrl: 'https://community.secop.gov.co/',
  },
});
if (!opportunity.ok) throw new Error('Invalid opportunity fixture');

const row = (
  officialDocumentId: string,
  name: string,
  contractId: string | null = null,
): IndexedDocumentRecord => ({
  officialDocumentId,
  name,
  contractId,
  extension: 'pdf',
  uploadedAt: null,
  declaredSizeBytes: null,
  officialUrl: null,
});

describe('ListOpportunityDocumentsUseCase', () => {
  const resolvePortfolio = jest.fn<
    ReturnType<OpportunityDocumentSourcePort['resolvePortfolio']>,
    [string]
  >();
  const listPartition = jest.fn<
    ReturnType<OpportunityDocumentSourcePort['listPartition']>,
    Parameters<OpportunityDocumentSourcePort['listPartition']>
  >();
  const input = { opportunityId, page: 1, pageSize: 2 };
  const useCase = new ListOpportunityDocumentsUseCase(
    { findById: async () => opportunity.value },
    { resolvePortfolio, listPartition },
  );

  beforeEach(() => {
    resolvePortfolio.mockReset().mockResolvedValue({
      ok: true,
      value: { status: 'resolved', portfolioId },
    });
    listPartition
      .mockReset()
      .mockResolvedValue({ status: 'complete', records: [] });
  });

  it('sorts and paginates distinct documents after grouping all associations', async () => {
    listPartition.mockImplementation(async (_portfolio, dataset) => ({
      status: 'complete',
      records:
        dataset === 'h4m3-b4e2'
          ? [
              row('2', 'Proyecto de pliego definitivo.pdf'),
              row('1', 'Pliego de condiciones definitivo.pdf', 'C1'),
            ]
          : dataset === 'dmgg-8hin'
            ? [
                row('1', 'Pliego de condiciones definitivo.pdf', 'C2'),
                row('1', 'Pliego de condiciones definitivo.pdf', 'C2'),
                row('3', 'Adenda.pdf'),
              ]
            : [],
    }));
    const first = await useCase.execute(input);
    expect(first).toMatchObject({
      ok: true,
      value: {
        total: 3,
        coverage: { status: 'complete' },
        items: [
          {
            officialDocumentId: '1',
            contractIds: ['C1', 'C2'],
            inferredType: 'final_specifications',
            availability: 'indexed_unverified',
            associations: [
              { sourceDataset: 'dmgg-8hin', contractId: 'C2' },
              { sourceDataset: 'h4m3-b4e2', contractId: 'C1' },
            ],
          },
          { officialDocumentId: '2', inferredType: 'draft_specifications' },
        ],
      },
    });
    expect(await useCase.execute(input)).toEqual(first);
    expect(await useCase.execute({ ...input, page: 2 })).toMatchObject({
      value: {
        items: [{ officialDocumentId: '3', inferredType: 'amendment' }],
      },
    });
    expect(resolvePortfolio).toHaveBeenCalledWith('CO1.REQ.9');
  });

  it('reports conflicting metadata without guessing a type or discarding the null association', async () => {
    listPartition.mockResolvedValueOnce({
      status: 'complete',
      records: [row('1', 'Adenda.pdf'), row('1', 'Contrato.pdf', 'C1')],
    });
    expect(await useCase.execute(input)).toMatchObject({
      value: {
        items: [
          {
            metadataConflict: true,
            inferredType: 'unknown',
            contractIds: ['C1'],
            associations: [
              { sourceDataset: 'f8va-cf4m', contractId: null },
              { sourceDataset: 'f8va-cf4m', contractId: 'C1' },
            ],
          },
        ],
      },
    });
  });

  it('preserves an available official link and its source when another partition has only metadata', async () => {
    const officialUrl =
      'https://community.secop.gov.co/Public/Archive/RetrieveFile/Index?DocumentId=1';
    listPartition.mockImplementation(async (_portfolio, dataset) => ({
      status: 'complete',
      records:
        dataset === 'h4m3-b4e2'
          ? [
              {
                ...row('1', 'Adenda.pdf', 'C1'),
                uploadedAt: '2025-06-01T00:00:00',
                declaredSizeBytes: 256,
              },
            ]
          : dataset === 'dmgg-8hin'
            ? [{ ...row('1', 'Adenda.pdf', 'C2'), officialUrl }]
            : [],
    }));
    expect(await useCase.execute(input)).toMatchObject({
      value: {
        items: [
          {
            officialDocumentId: '1',
            officialUrl,
            sourceDataset: 'dmgg-8hin',
            contractIds: ['C1', 'C2'],
          },
        ],
      },
    });
  });

  it('uses unknown for filenames that only reference an adenda or pliego', async () => {
    listPartition.mockResolvedValueOnce({
      status: 'complete',
      records: [
        row('881443901', 'ADENDA 1 2026 PN HOCEN SA 027 2026.pdf'),
        row(
          '881443902',
          'GS-2026-099827-DISAN Respuesta observaciones pliego de condiciones SA 027.pdf',
        ),
        row(
          '881443903',
          'FORMULARIOS PARA PRESENTAR PROPUESTA SA 027 CON ADENDA.pdf',
        ),
      ],
    });
    expect(await useCase.execute({ ...input, pageSize: 3 })).toMatchObject({
      value: {
        items: [
          { officialDocumentId: '881443901', inferredType: 'amendment' },
          { officialDocumentId: '881443902', inferredType: 'unknown' },
          { officialDocumentId: '881443903', inferredType: 'unknown' },
        ],
      },
    });
  });

  it('distinguishes empty, partial, unresolved and total outage', async () => {
    expect(await useCase.execute(input)).toMatchObject({
      value: { items: [], coverage: { status: 'complete' } },
    });
    listPartition.mockResolvedValueOnce({
      status: 'failed',
      reason: 'timeout',
    });
    expect(await useCase.execute(input)).toMatchObject({
      value: { items: [], coverage: { status: 'partial' } },
    });
    listPartition.mockResolvedValue({
      status: 'failed',
      reason: 'unavailable',
    });
    expect(await useCase.execute(input)).toMatchObject({
      ok: false,
      error: { reason: 'unavailable' },
    });
    resolvePortfolio.mockResolvedValueOnce({
      ok: true,
      value: { status: 'unresolved', reason: 'ambiguous' },
    });
    expect(await useCase.execute(input)).toMatchObject({
      value: {
        portfolioId: null,
        coverage: {
          status: 'portfolio_unresolved',
          portfolioReason: 'ambiguous',
        },
      },
    });
  });
});
