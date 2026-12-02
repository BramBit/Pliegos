import {
  BullMQRecommendationRefreshQueueAdapter,
  DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME,
} from './bullmq-recommendation-refresh-queue.adapter';

describe('BullMQRecommendationRefreshQueueAdapter', () => {
  it('reports a missing pool for global fan-out and can still enqueue an invalidation drain', async () => {
    const add = jest.fn().mockResolvedValue({ id: 'drain-1' });
    const adapter = new BullMQRecommendationRefreshQueueAdapter({ add });

    await expect(adapter.enqueueRefreshForAllProfiles()).rejects.toThrow(
      'A PostgreSQL pool is required to refresh all profiles',
    );
    expect(add).not.toHaveBeenCalled();

    await adapter.enqueueDrain();
    expect(add).toHaveBeenCalledWith(
      DRAIN_RECOMMENDATION_INVALIDATION_JOB_NAME,
      { kind: 'invalidation' },
      expect.any(Object),
    );
  });
});
