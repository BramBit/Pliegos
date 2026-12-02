import { Recommendation, Feedback } from '../entities/recommendation.entity';
import { Opportunity } from '../../../opportunity/domain/entities/opportunity.entity';
import {
  ProfileId,
  RecommendationId,
  UserId,
} from '../../../shared/domain/typed-id';
import { RetrievalLevel } from '../../../opportunity/domain/ports/search-index.port';

export interface ProfileEmbeddingRecord {
  readonly profileId: ProfileId;
  readonly textHash: string;
  readonly embeddingModel: string;
  readonly embedding: number[];
}

export interface RecommendationRun {
  readonly id: string;
  readonly profileId: ProfileId;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly candidates: number;
  readonly kept: number;
  readonly level: RetrievalLevel;
  readonly degraded: boolean;
}

export interface RecommendationPageOptions {
  readonly page?: number;
  readonly pageSize?: number;
  readonly minScore?: number;
}

export interface PagedRecommendations {
  readonly items: Recommendation[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type RecommendationFeedState = 'new' | 'participate' | 'discard' | 'all';

export interface RecommendationFeedOptions {
  readonly state?: RecommendationFeedState;
  readonly minScore?: number;
  readonly page?: number;
  readonly pageSize?: number;
  readonly includeMismatches?: boolean;
}

export interface RecommendationFeedItem {
  readonly id: RecommendationId;
  readonly profileId: ProfileId;
  readonly opportunityId: import('../../../shared/domain/typed-id').OpportunityId;
  readonly score: number;
  readonly explanation: import('../entities/recommendation.entity').Explanation;
  readonly feedback: Feedback | null;
  readonly opportunity: Opportunity;
  readonly lastRefreshedAt: Date | null;
  readonly degraded: boolean;
  readonly matchTier: 1 | 2 | 3;
  readonly missingCriteria: Array<
    'amount' | 'department' | 'category' | 'closing'
  >;
}

export interface PagedRecommendationFeed {
  readonly items: RecommendationFeedItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly lastRefreshedAt: Date | null;
  readonly degraded: boolean;
  readonly profileExists?: boolean;
  readonly tierCounts?: {
    1: number;
    2: number;
    3: number;
  };
}

export interface RecommendationRepositoryPort {
  save(recommendation: Recommendation): Promise<void>;
  findByProfile(profileId: ProfileId): Promise<Recommendation[]>;
  findById(
    id: RecommendationId,
    userId?: UserId,
  ): Promise<Recommendation | null>;
  upsertMany?(
    profileId: ProfileId,
    recommendations: Recommendation[],
  ): Promise<Recommendation[]>;
  publishRefresh?(
    run: RecommendationRun,
    recommendations: Recommendation[],
    expectedGeneration?: string,
  ): Promise<Recommendation[] | null>;
  findByProfilePaged?(
    profileId: ProfileId,
    options?: RecommendationPageOptions,
  ): Promise<PagedRecommendations>;
  findFeed?(
    profileId: ProfileId,
    options?: RecommendationFeedOptions,
  ): Promise<PagedRecommendationFeed>;
  recordFeedbackWithWatch?(
    id: RecommendationId,
    decision: 'Participate' | 'Discard',
    userId?: UserId,
  ): Promise<Recommendation | null>;
  clearFeedbackWithWatch?(
    id: RecommendationId,
    userId?: UserId,
  ): Promise<Recommendation | null>;
  getProfileEmbedding?(
    profileId: ProfileId,
  ): Promise<ProfileEmbeddingRecord | null>;
  saveProfileEmbedding?(record: ProfileEmbeddingRecord): Promise<void>;
  recordRun?(run: RecommendationRun): Promise<void>;
  getLatestRun?(profileId: ProfileId): Promise<RecommendationRun | null>;
  findAllProfileIds?(): Promise<ProfileId[]>;
}

export const RECOMMENDATION_REPOSITORY_PORT = Symbol(
  'RECOMMENDATION_REPOSITORY_PORT',
);
