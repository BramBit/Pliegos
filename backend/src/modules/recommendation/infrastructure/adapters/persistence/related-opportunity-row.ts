import type { OpportunityRow } from '../../../../opportunity/infrastructure/adapters/persistence/postgres-opportunity.repository';
import { z } from 'zod';
import type {
  Analysis,
  Change,
} from '../../../../opportunity/domain/value-objects/opportunity.value-objects';

const storedRelatedAnalysis = z.object({
  summary: z.string().nullish(),
  summaryStatus: z
    .enum(['pending', 'ready', 'fallback', 'unavailable'])
    .nullish(),
  requirements: z.preprocess(
    (value) => (Array.isArray(value) ? value : []),
    z.array(
      z.looseObject({
        text: z.string(),
        type: z.enum(['technical', 'financial', 'legal']),
      }),
    ),
  ),
  embeddingGeneratedAt: z.union([z.date(), z.string()]).nullish(),
});

export function readRelatedOpportunityAnalysis(
  input: unknown,
): Analysis | null {
  const value: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  if (value == null) return null;
  const analysis = storedRelatedAnalysis.parse(value);
  return {
    summary: analysis.summary || null,
    summaryStatus:
      analysis.summaryStatus ?? (analysis.summary ? 'ready' : 'unavailable'),
    requirements: analysis.requirements,
    embeddingGeneratedAt: analysis.embeddingGeneratedAt
      ? new Date(analysis.embeddingGeneratedAt)
      : null,
  };
}

export type StoredOpportunityChange = Omit<Change, 'detectedAt'> & {
  detectedAt: Date | string;
};

// Nested row_to_json records carry date strings. JSONB may also be read in its
// serialized representation by the existing persistence adapters.
export type RelatedOpportunityRow = Omit<
  OpportunityRow,
  | 'published_at'
  | 'last_published_at'
  | 'closing_date'
  | 'analysis'
  | 'change_history'
> & {
  published_at: Date | string;
  last_published_at: Date | string | null;
  closing_date: Date | string | null;
  analysis: unknown;
  change_history: StoredOpportunityChange[] | string | null;
};
