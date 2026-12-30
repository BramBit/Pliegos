import type { OpportunityRow } from '../../../../opportunity/infrastructure/adapters/persistence/postgres-opportunity.repository';
import type {
  Analysis,
  Change,
} from '../../../../opportunity/domain/value-objects/opportunity.value-objects';

export type StoredOpportunityAnalysis = Partial<
  Omit<Analysis, 'summary' | 'embeddingGeneratedAt'>
> & {
  summary?: string | null;
  embeddingGeneratedAt?: Date | string | null;
};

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
  analysis: StoredOpportunityAnalysis | string | null;
  change_history: StoredOpportunityChange[] | string | null;
};
