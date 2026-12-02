export interface RecommendationInvalidationNotifier {
  enqueueDrain(): Promise<void>;
}

export const RECOMMENDATION_INVALIDATION_NOTIFIER = Symbol(
  'RECOMMENDATION_INVALIDATION_NOTIFIER',
);
