import { DelayedError } from 'bullmq';
import { asOpportunityId, asProfileId } from '../../../shared/domain/typed-id';
import { err } from '../../../shared/domain/result';
import { createProfileNotFoundError } from '../../../shared/domain/errors';
import { RefreshRecommendationsJob } from './refresh-recommendations.job';
import { RecommendationRefreshSupersededError } from '../../application/use-cases/refresh-recommendations.use-case';
import { RecommendationFanout } from '../adapters/persistence/postgres-recommendation-invalidation';

const invalidationJob = {
  data: { kind: 'invalidation' },
  moveToDelayed: jest.fn().mockResolvedValue(undefined),
} as const;
const opportunityId = asOpportunityId('opportunity-1');
const firstIndex = { opportunityId, generation: '1' };
const firstProfile = asProfileId('profile-1');
const secondProfile = asProfileId('profile-2');

function setup() {
  const invalidation = {
    hasPending: jest.fn().mockResolvedValue(false),
    getPendingGeneration: jest.fn().mockResolvedValue(undefined),
    getPendingIndexes: jest.fn().mockResolvedValue([firstIndex]),
    completeIndex: jest.fn().mockResolvedValue(undefined),
    getReadySnapshot: jest.fn().mockResolvedValue('3'),
    getFanout: jest.fn().mockResolvedValue({
      generation: '1',
      snapshotGeneration: '3',
      cursor: null,
    }),
    getProfileBatch: jest.fn().mockResolvedValue([firstProfile, secondProfile]),
    saveFanoutCursor: jest.fn().mockResolvedValue(undefined),
    completeFanout: jest.fn().mockResolvedValue(undefined),
    withProfileLock: async <T>(_id: string, work: () => Promise<T>) => work(),
  };
  const index = jest.fn().mockResolvedValue(undefined);
  const refresh = jest.fn(async ({ profileId }) =>
    err(createProfileNotFoundError(profileId)),
  );
  const enqueueDrain = jest.fn().mockResolvedValue(undefined);
  let locked = false;
  const processor = new RefreshRecommendationsJob(
    { execute: refresh },
    invalidation,
    {
      async withLock<T>(_name: string, work: () => Promise<T>) {
        if (locked) return { executed: false, reason: 'busy' };
        locked = true;
        try {
          return { executed: true, result: await work() };
        } finally {
          locked = false;
        }
      },
    },
    { process: index },
    { enqueueDrain },
    { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
  );
  return { processor, invalidation, index, refresh, enqueueDrain };
}

describe('RefreshRecommendationsJob invalidation drain', () => {
  it('indexes without summarizing before refreshing a bounded batch for all profiles', async () => {
    const { processor, invalidation, index, refresh } = setup();

    await processor.process(invalidationJob);

    expect(invalidation.getPendingIndexes).toHaveBeenCalledWith(50);
    expect(invalidation.getProfileBatch).toHaveBeenCalledWith(null, 20);
    expect(index).toHaveBeenCalledWith({
      data: { opportunityId, summarize: false },
    });
    expect(invalidation.completeIndex).toHaveBeenCalledWith(firstIndex);
    expect(index.mock.invocationCallOrder[0]).toBeLessThan(
      refresh.mock.invocationCallOrder[0],
    );
    expect(refresh.mock.calls).toEqual([
      [{ profileId: firstProfile, expectedGeneration: '3' }],
      [{ profileId: secondProfile, expectedGeneration: '3' }],
    ]);
    expect(invalidation.completeFanout).toHaveBeenCalledWith('1');
  });

  it('keeps the index and blocks fan-out when indexing fails, then resumes on retry', async () => {
    const { processor, invalidation, index, refresh } = setup();
    index.mockRejectedValueOnce(new Error('Index unavailable'));

    await expect(processor.process(invalidationJob)).rejects.toThrow(
      'Index unavailable',
    );
    expect(invalidation.completeIndex).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();

    await processor.process(invalidationJob);
    expect(invalidation.completeIndex).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('acknowledges an invalidation with no profiles without recording a refresh', async () => {
    const { processor, invalidation, index, refresh, enqueueDrain } = setup();
    invalidation.getProfileBatch.mockResolvedValueOnce([]);

    await processor.process(invalidationJob);

    expect(index).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(invalidation.completeFanout).toHaveBeenCalledWith('1');
    expect(enqueueDrain).not.toHaveBeenCalled();
  });

  it('leaves newer index work pending and skips a second drain while the first owns the lock', async () => {
    const { processor, invalidation, index, refresh, enqueueDrain } = setup();
    const newerIndex = { ...firstIndex, generation: '2' };
    invalidation.getPendingIndexes
      .mockResolvedValueOnce([firstIndex])
      .mockResolvedValueOnce([newerIndex]);
    invalidation.getFanout.mockResolvedValueOnce(undefined).mockResolvedValue({
      generation: '2',
      snapshotGeneration: '2',
      cursor: null,
    });
    invalidation.hasPending.mockResolvedValueOnce(true);

    let resume = () => {};
    index.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resume = resolve;
        }),
    );
    const firstDrain = processor.process(invalidationJob);
    await Promise.resolve();
    expect(index).toHaveBeenCalledTimes(1);

    await processor.process(invalidationJob);
    expect(index).toHaveBeenCalledTimes(1);
    resume();
    await firstDrain;
    expect(invalidation.completeIndex.mock.calls).toEqual([[firstIndex]]);
    expect(refresh).not.toHaveBeenCalled();
    expect(enqueueDrain).toHaveBeenCalledTimes(1);

    await processor.process(invalidationJob);
    expect(invalidation.completeIndex.mock.calls).toEqual([
      [firstIndex],
      [newerIndex],
    ]);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(invalidation.completeFanout).toHaveBeenCalledWith('2');
  });

  it('checkpoints a successful profile when the next one fails and resumes from its cursor', async () => {
    const { processor, invalidation, refresh } = setup();
    let fanout: RecommendationFanout = {
      generation: '1',
      snapshotGeneration: '1',
      cursor: null,
    };
    invalidation.getFanout.mockImplementation(async () => fanout);
    invalidation.getProfileBatch.mockImplementation(
      async (cursor: string | null) =>
        cursor === null ? [firstProfile, secondProfile] : [secondProfile],
    );
    invalidation.saveFanoutCursor.mockImplementation(
      async (generation: string, cursor: string) => {
        fanout = { ...fanout, generation, cursor };
      },
    );
    refresh
      .mockResolvedValueOnce(err(createProfileNotFoundError(firstProfile)))
      .mockRejectedValueOnce(new Error('Refresh unavailable'));

    await expect(processor.process(invalidationJob)).rejects.toThrow(
      'Refresh unavailable',
    );
    expect(invalidation.completeFanout).not.toHaveBeenCalled();
    await processor.process(invalidationJob);

    expect(invalidation.getProfileBatch.mock.calls).toEqual([
      [null, 20],
      [firstProfile, 20],
    ]);
    expect(invalidation.completeFanout).toHaveBeenCalledWith('1');
  });

  it('rechecks the index barrier when the profile lock becomes available', async () => {
    const { processor, invalidation, refresh, enqueueDrain } = setup();
    invalidation.getFanout
      .mockResolvedValueOnce({
        generation: '1',
        snapshotGeneration: '1',
        cursor: null,
      })
      .mockResolvedValueOnce(undefined);

    await processor.process(invalidationJob);

    expect(refresh).not.toHaveBeenCalled();
    expect(invalidation.saveFanoutCursor).not.toHaveBeenCalled();
    expect(invalidation.completeFanout).not.toHaveBeenCalled();
    expect(enqueueDrain).toHaveBeenCalledTimes(1);
  });

  it('leaves the profile cursor pending when a newer generation supersedes publication', async () => {
    const { processor, invalidation, refresh, enqueueDrain } = setup();
    refresh.mockRejectedValueOnce(new RecommendationRefreshSupersededError());

    await processor.process(invalidationJob);

    expect(refresh).toHaveBeenCalledWith({
      profileId: firstProfile,
      expectedGeneration: '3',
    });
    expect(invalidation.saveFanoutCursor).not.toHaveBeenCalled();
    expect(invalidation.completeFanout).not.toHaveBeenCalled();
    expect(enqueueDrain).toHaveBeenCalledTimes(1);

    invalidation.getFanout.mockResolvedValue({
      generation: '4',
      snapshotGeneration: '4',
      cursor: null,
    });
    await processor.process(invalidationJob);
    expect(refresh).toHaveBeenCalledWith({
      profileId: firstProfile,
      expectedGeneration: '4',
    });
    expect(invalidation.saveFanoutCursor).toHaveBeenCalledWith(
      '4',
      firstProfile,
    );
  });

  it('re-enqueues a drain from worker recovery when durable work is still pending', async () => {
    const { processor, invalidation, enqueueDrain } = setup();

    await processor.recoverPendingInvalidation();
    expect(enqueueDrain).not.toHaveBeenCalled();

    invalidation.getPendingGeneration.mockResolvedValueOnce('3');
    await processor.recoverPendingInvalidation();
    expect(enqueueDrain).toHaveBeenCalledWith(
      expect.stringMatching(/^recover-recommendation-invalidation-\d+-3$/),
    );
    invalidation.getPendingGeneration.mockResolvedValueOnce('4');
    await processor.recoverPendingInvalidation();
    expect(enqueueDrain).toHaveBeenCalledWith(
      expect.stringMatching(/^recover-recommendation-invalidation-\d+-4$/),
    );
  });
});

describe('RefreshRecommendationsJob targeted refresh', () => {
  const token = 'worker-lock-token';

  function profileJob() {
    return {
      id: 'refresh-profile-1',
      data: { profileId: firstProfile },
      moveToDelayed: jest.fn().mockResolvedValue(undefined),
    };
  }

  it('defers the same job across repeated checks while indexing is pending and refreshes when ready', async () => {
    const { processor, invalidation, refresh, enqueueDrain } = setup();
    const job = profileJob();
    invalidation.getReadySnapshot.mockResolvedValue(undefined);
    const earliestDelay = Date.now() + 1000;

    for (let check = 0; check < 4; check++) {
      await expect(processor.process(job, token)).rejects.toBeInstanceOf(
        DelayedError,
      );
    }

    expect(job.moveToDelayed).toHaveBeenCalledTimes(4);
    for (const [timestamp, lockToken] of job.moveToDelayed.mock.calls) {
      expect(timestamp).toBeGreaterThanOrEqual(earliestDelay);
      expect(lockToken).toBe(token);
    }
    expect(refresh).not.toHaveBeenCalled();
    expect(enqueueDrain).not.toHaveBeenCalled();

    invalidation.getReadySnapshot.mockResolvedValue('4');
    await expect(processor.process(job, token)).resolves.toBeUndefined();
    expect(refresh).toHaveBeenCalledWith({
      profileId: firstProfile,
      expectedGeneration: '4',
    });
    expect(job.moveToDelayed).toHaveBeenCalledTimes(4);
  });

  it('defers publication superseded by a newer generation and retries with a fresh snapshot', async () => {
    const { processor, invalidation, refresh } = setup();
    const job = profileJob();
    refresh.mockRejectedValueOnce(new RecommendationRefreshSupersededError());

    await expect(processor.process(job, token)).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(job.moveToDelayed).toHaveBeenCalledWith(expect.any(Number), token);

    invalidation.getReadySnapshot.mockResolvedValue('4');
    await expect(processor.process(job, token)).resolves.toBeUndefined();
    expect(refresh.mock.calls).toEqual([
      [{ profileId: firstProfile, expectedGeneration: '3' }],
      [{ profileId: firstProfile, expectedGeneration: '4' }],
    ]);
  });

  it('propagates genuine refresh errors for normal BullMQ retries', async () => {
    const { processor, refresh } = setup();
    const job = profileJob();
    const error = new Error('Recommendation persistence unavailable');
    refresh.mockRejectedValueOnce(error);

    await expect(processor.process(job, token)).rejects.toBe(error);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });
});
