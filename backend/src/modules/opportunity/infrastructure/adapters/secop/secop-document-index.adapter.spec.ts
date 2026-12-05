import { SecopDocumentIndexAdapter } from './secop-document-index.adapter';

const portfolio = 'CO1.BDOS.10083362';
const externalId = 'CO1.REQ.10316694';
const row = { proceso: portfolio, id_documento: '763330275' };

describe('SecopDocumentIndexAdapter', () => {
  const fetch = jest.fn<
    ReturnType<typeof globalThis.fetch>,
    Parameters<typeof globalThis.fetch>
  >();
  const adapter = new SecopDocumentIndexAdapter('test-socrata-token', fetch);

  beforeEach(() => fetch.mockReset());

  it('requires a platform identifier before calling the exact official Procesos query', async () => {
    expect(await adapter.resolvePortfolio("CO1.REQ.1' OR true")).toEqual({
      ok: true,
      value: { status: 'unresolved', reason: 'not_found' },
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(
      Response.json([
        { id_del_proceso: externalId, id_del_portafolio: portfolio },
      ]),
    );
    expect(await adapter.resolvePortfolio(externalId)).toEqual({
      ok: true,
      value: { status: 'resolved', portfolioId: portfolio },
    });
    const [target, options] = fetch.mock.calls[0];
    const url = new URL(String(target));
    expect(url.origin + url.pathname).toBe(
      'https://www.datos.gov.co/resource/p6dx-8zbt.json',
    );
    expect(url.searchParams.get('$where')).toBe(
      `id_del_proceso = '${externalId}' AND id_del_portafolio LIKE 'CO1.BDOS.%'`,
    );
    expect(options).toMatchObject({
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'X-App-Token': 'test-socrata-token',
      },
    });
  });

  it('filters placeholders before the source limit and rejects noncanonical groups', async () => {
    fetch.mockImplementationOnce(async (target) => {
      const url = new URL(String(target));
      const stored = ['No definido', portfolio];
      const matches = url.searchParams
        .get('$where')
        ?.includes("LIKE 'CO1.BDOS.%'")
        ? stored.filter((candidate) => candidate.startsWith('CO1.BDOS.'))
        : stored;
      return Response.json(
        matches
          .slice(0, Number(url.searchParams.get('$limit')))
          .map((candidate) => ({
            id_del_proceso: externalId,
            id_del_portafolio: candidate,
          })),
      );
    });
    expect(await adapter.resolvePortfolio(externalId)).toEqual({
      ok: true,
      value: { status: 'resolved', portfolioId: portfolio },
    });
    fetch.mockResolvedValueOnce(
      Response.json([
        { id_del_proceso: externalId, id_del_portafolio: portfolio },
        { id_del_proceso: externalId, id_del_portafolio: `${portfolio} ` },
      ]),
    );
    expect(await adapter.resolvePortfolio(externalId)).toEqual({
      ok: false,
      error: 'invalid_response',
    });
  });

  it('handles absent or ambiguous portafolios and rejects a mismatched process', async () => {
    fetch
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(
        Response.json([
          { id_del_proceso: externalId, id_del_portafolio: portfolio },
          { id_del_proceso: externalId, id_del_portafolio: 'CO1.BDOS.2' },
        ]),
      )
      .mockResolvedValueOnce(
        Response.json([
          { id_del_proceso: 'CO1.REQ.99', id_del_portafolio: portfolio },
        ]),
      );
    expect(await adapter.resolvePortfolio(externalId)).toMatchObject({
      value: { status: 'unresolved', reason: 'not_found' },
    });
    expect(await adapter.resolvePortfolio(externalId)).toMatchObject({
      value: { status: 'unresolved', reason: 'ambiguous' },
    });
    expect(await adapter.resolvePortfolio(externalId)).toEqual({
      ok: false,
      error: 'invalid_response',
    });
  });

  it('preserves an exact string ID and floating date, and normalizes missing metadata and untrusted links', async () => {
    fetch.mockResolvedValueOnce(
      Response.json([
        {
          ...row,
          id_documento: '9007199254740993123',
          nombre_archivo: ' Adenda.pdf ',
          extensi_n: '.PDF',
          fecha_carga: '2026-03-10T19:00:00.000',
          tamanno_archivo: '253',
          url_descarga_documento: {
            url: 'https://community.secop.gov.co/Public/Archive/RetrieveFile/Index?DocumentId=9007199254740993123',
          },
        },
        {
          ...row,
          id_documento: 2,
          n_mero_de_contrato: 'No definido',
          url_descarga_documento: {
            url: 'https://community.secop.gov.co.example.com/file',
          },
        },
      ]),
    );
    expect(await adapter.listPartition(portfolio, 'dmgg-8hin')).toEqual({
      status: 'complete',
      records: [
        {
          officialDocumentId: '9007199254740993123',
          name: 'Adenda.pdf',
          extension: 'pdf',
          uploadedAt: '2026-03-10T19:00:00.000',
          declaredSizeBytes: 253,
          officialUrl:
            'https://community.secop.gov.co/Public/Archive/RetrieveFile/Index?DocumentId=9007199254740993123',
          contractId: null,
        },
        {
          officialDocumentId: '2',
          name: null,
          extension: null,
          uploadedAt: null,
          declaredSizeBytes: null,
          officialUrl: null,
          contractId: null,
        },
      ],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['DocumentId=1', 'DocumentId=763330275&documentid=1'])(
    'keeps the document and its association but rejects contradictory link %s',
    async (query) => {
      fetch.mockResolvedValueOnce(
        Response.json([
          {
            ...row,
            n_mero_de_contrato: 'CO1.PCCNTR.99',
            url_descarga_documento: {
              url: `https://community.secop.gov.co/Public/Archive/RetrieveFile/Index?${query}`,
            },
          },
        ]),
      );
      expect(await adapter.listPartition(portfolio, 'dmgg-8hin')).toMatchObject(
        {
          status: 'complete',
          records: [
            {
              officialDocumentId: row.id_documento,
              contractId: 'CO1.PCCNTR.99',
              officialUrl: null,
            },
          ],
        },
      );
    },
  );

  it('paginates in stable row order and preserves the rows of a partition when a later page fails', async () => {
    fetch
      .mockResolvedValueOnce(
        Response.json(Array.from({ length: 250 }, () => row)),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const result = await adapter.listPartition(portfolio, 'dmgg-8hin');
    expect(result).toMatchObject({ status: 'partial', reason: 'unavailable' });
    expect(result.status === 'partial' && result.records.length).toBe(250);
    const urls = fetch.mock.calls.map(([target]) => new URL(String(target)));
    expect(urls.map((url) => url.searchParams.get('$offset'))).toEqual([
      '0',
      '250',
    ]);
    expect(urls[0].searchParams.get('$order')).toBe('id_documento ASC,:id ASC');
    expect(urls[0].searchParams.get('$where')).toBe(`proceso = '${portfolio}'`);
  });

  it.each([false, true])(
    'reports row-limit coverage only if an additional record exists (%s)',
    async (hasMore) => {
      for (let i = 0; i < 8; i++) {
        fetch.mockResolvedValueOnce(
          Response.json(Array.from({ length: 250 }, () => row)),
        );
      }
      fetch.mockResolvedValueOnce(Response.json(hasMore ? [row] : []));
      const result = await adapter.listPartition(portfolio, 'dmgg-8hin');
      expect(result).toMatchObject(
        hasMore
          ? { status: 'partial', reason: 'row_limit' }
          : { status: 'complete' },
      );
      expect(result.status !== 'failed' && result.records.length).toBe(2000);
      expect(
        new URL(String(fetch.mock.calls[8][0])).searchParams.get('$limit'),
      ).toBe('1');
    },
  );

  it('rejects invalid payloads, unsafe numeric IDs and rows outside the requested portfolio', async () => {
    for (const body of [
      { message: 'error' },
      [{ ...row, id_documento: 1e20 }],
      [{ ...row, proceso: 'CO1.BDOS.99' }],
    ]) {
      fetch.mockResolvedValueOnce(Response.json(body));
      expect(await adapter.listPartition(portfolio, 'dmgg-8hin')).toEqual({
        status: 'failed',
        reason: 'invalid_response',
      });
    }
  });

  it('distinguishes an expired deadline from a transport failure', async () => {
    fetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await adapter.listPartition(portfolio, 'dmgg-8hin')).toEqual({
      status: 'failed',
      reason: 'unavailable',
    });
    const deadline = new AbortController();
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(deadline.signal);
    try {
      fetch.mockImplementationOnce(async (_url, options) => {
        deadline.abort();
        options?.signal?.throwIfAborted();
        return Response.json([row]);
      });
      expect(await adapter.listPartition(portfolio, 'dmgg-8hin')).toEqual({
        status: 'failed',
        reason: 'timeout',
      });
      expect(fetch.mock.lastCall?.[1]?.signal).toBe(deadline.signal);
    } finally {
      timeout.mockRestore();
    }
  });
});
