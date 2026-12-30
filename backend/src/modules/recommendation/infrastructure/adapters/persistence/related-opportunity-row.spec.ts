import { readRelatedOpportunityAnalysis } from './related-opportunity-row';

describe('readRelatedOpportunityAnalysis', () => {
  it('distinguishes a missing analysis from one with no summary text', () => {
    expect(readRelatedOpportunityAnalysis(null)).toBeNull();
    const analysis = {
      summary: null,
      summaryStatus: 'unavailable',
      requirements: [],
      embeddingGeneratedAt: null,
    };

    for (const raw of [
      {},
      { summary: null },
      { summary: '', requirements: null },
    ]) {
      expect(readRelatedOpportunityAnalysis(raw)).toEqual(analysis);
    }
  });

  it('preserves existing text and metadata from a serialized analysis', () => {
    const raw = JSON.stringify({
      summary: 'Resumen de la oportunidad.',
      summaryStatus: 'fallback',
      requirements: [{ text: 'Garantía', type: 'technical' }],
      embeddingGeneratedAt: '2026-12-01T15:00:00Z',
    });
    expect(readRelatedOpportunityAnalysis(raw)).toEqual({
      summary: 'Resumen de la oportunidad.',
      summaryStatus: 'fallback',
      requirements: [{ text: 'Garantía', type: 'technical' }],
      embeddingGeneratedAt: new Date('2026-12-01T15:00:00Z'),
    });
  });

  it('does not accept a malformed non-string summary as legitimate absence', () => {
    expect(() => readRelatedOpportunityAnalysis({ summary: 42 })).toThrow();
  });
});
