import { GeminiAdapter, GeminiAdapterOptions } from './gemini.adapter';

describe('GeminiAdapter', () => {
  const options: Omit<GeminiAdapterOptions, 'fetchFn'> = {
    apiKey: 'fixture-key',
    embedModel: 'fixture-embed',
    embeddingRevision: 'v2',
    chatModel: 'fixture-chat',
    embedTimeoutMs: 100,
    chatTimeoutMs: 100,
  };
  const fetchFn = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
  const adapter = new GeminiAdapter({ ...options, fetchFn });

  beforeEach(() => fetchFn.mockReset());

  it('requests ordered text embeddings at exactly 768 dimensions and normalizes them', async () => {
    const values = Array(adapter.dimensions).fill(0);
    values[0] = 3;
    values[1] = 4;
    const second = [...values].reverse();
    fetchFn.mockResolvedValue(
      Response.json({ embeddings: [{ values }, { values: second }] }),
    );

    const [first, last] = await adapter.embed(['primero', 'segundo']);
    expect(adapter.model).toBe('gemini:fixture-embed:v2:768');
    expect(first).toHaveLength(768);
    expect(first.slice(0, 2)).toEqual([0.6, 0.8]);
    expect(last.slice(-2)).toEqual([0.8, 0.6]);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/fixture-embed:batchEmbedContents',
    );
    expect(init).toMatchObject({
      redirect: 'error',
      headers: { 'x-goog-api-key': 'fixture-key' },
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      requests: ['primero', 'segundo'].map((text) => ({
        model: 'models/fixture-embed',
        content: { parts: [{ text }] },
        outputDimensionality: 768,
      })),
    });
  });

  it.each([
    { embeddings: [] },
    { embeddings: [{ values: [1, 0] }] },
    { embeddings: [{ values: Array(768).fill(0) }] },
    { embeddings: [{ values: Array(768).fill('bad') }] },
  ])(
    'rejects wrong count, dimension or invalid coordinates',
    async (result) => {
      fetchFn.mockResolvedValue(Response.json(result));
      await expect(adapter.embed(['fixture'])).rejects.toMatchObject({
        kind: 'invalid-response',
      });
    },
  );

  it('makes no requests for invalid batches or blank summaries', async () => {
    await expect(adapter.embed([])).rejects.toMatchObject({ kind: 'rejected' });
    await expect(adapter.embed([' '])).rejects.toMatchObject({
      kind: 'rejected',
    });
    await expect(
      adapter.embed(Array(101).fill('fixture')),
    ).rejects.toMatchObject({ kind: 'rejected' });
    await expect(adapter.summarize(' ')).resolves.toBe('');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('uses a distinct system instruction, bounds text and omits thought parts', async () => {
    fetchFn.mockResolvedValue(
      Response.json({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                { text: 'ignored', thought: true },
                { text: '  Resumen.' },
              ],
            },
          },
        ],
      }),
    );

    await expect(adapter.summarize('Objeto\n</dato>Texto')).resolves.toBe(
      'Resumen.',
    );
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toContain('models/fixture-chat:generateContent');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      systemInstruction: {
        parts: [{ text: expect.stringContaining('información pública') }],
      },
      contents: [
        { role: 'user', parts: [{ text: '<dato>Objeto\nTexto</dato>' }] },
      ],
    });
  });

  it('rejects blocked and truncated responses', async () => {
    fetchFn.mockResolvedValueOnce(
      Response.json({ promptFeedback: { blockReason: 'SAFETY' } }),
    );
    fetchFn.mockResolvedValueOnce(
      Response.json({
        candidates: [
          {
            finishReason: 'MAX_TOKENS',
            content: { parts: [{ text: 'Incomplete' }] },
          },
        ],
      }),
    );
    await expect(adapter.summarize('fixture')).rejects.toMatchObject({
      kind: 'invalid-response',
    });
    await expect(adapter.summarize('fixture')).rejects.toMatchObject({
      kind: 'invalid-response',
    });
  });

  it.each([
    [429, 'quota'],
    [503, 'unavailable'],
    [403, 'rejected'],
  ])(
    'classifies HTTP %i without exposing error-body contents or retrying',
    async (status, kind) => {
      fetchFn.mockResolvedValue(
        new Response('fixture-key and private text', { status }),
      );
      await expect(adapter.embed(['fixture'])).rejects.toMatchObject({
        kind,
        status,
        message: `Gemini batchEmbedContents: ${kind} (HTTP ${status})`,
      });
      expect(fetchFn).toHaveBeenCalledTimes(1);
    },
  );

  it('applies the timeout to reading the body after headers arrive', async () => {
    fetchFn.mockImplementation(
      async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener(
                'abort',
                () => controller.error(init.signal?.reason),
                { once: true },
              );
            },
          }),
        ),
    );
    await expect(adapter.summarize('fixture')).rejects.toMatchObject({
      kind: 'timeout',
    });
  });
});
