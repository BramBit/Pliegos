import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Result, ok, err } from '../../../shared/domain/result';
import {
  ProfileNotFoundError,
  createProfileNotFoundError,
} from '../../../shared/domain/errors';
import { OpportunityId, ProfileId } from '../../../shared/domain/typed-id';
import { ProfileRepositoryPort } from '../../../profile/domain/ports/profile.repository.port';
import { OpportunityRepositoryPort } from '../../../opportunity/domain/ports/opportunity.repository.port';
import { SearchIndexPort } from '../../../opportunity/domain/ports/search-index.port';
import { AnalysisQueuePort } from '../../../opportunity/domain/ports/analysis-queue.port';
import {
  Opportunity,
  hasGeneratedSummary,
} from '../../../opportunity/domain/entities/opportunity.entity';
import {
  RecommendationRepositoryPort,
  RecommendationRun,
} from '../../domain/ports/recommendation.repository.port';
import { EmbedderPort } from '../../domain/ports/ai-provider.port';
import { Recommendation } from '../../domain/entities/recommendation.entity';
import {
  evaluateCriteria,
  Criteria,
} from '../../../opportunity/domain/services/criteria-evaluator';
import {
  MatchingService,
  buildProfileQuery,
  getMinRecommendationScore,
} from '../../domain/services/matching.service';

export const REFRESH_CANDIDATE_POOL_SIZE = 200;
export const TOP_RECOMMENDATIONS_KEPT = 50;
export const TIER_1_CAP = 50;
export const TIER_2_CAP = 50;
export const TIER_3_CAP = 20;

export function computeProfileQueryHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface RefreshRecommendationsOutput {
  readonly recommendations: Recommendation[];
  readonly run: RecommendationRun;
}

export class RecommendationRefreshSupersededError extends Error {
  constructor() {
    super('Recommendation generation changed during refresh');
    this.name = RecommendationRefreshSupersededError.name;
  }
}

export class RefreshRecommendationsUseCase {
  private readonly logger = new Logger(RefreshRecommendationsUseCase.name);

  constructor(
    private readonly profileRepository: ProfileRepositoryPort,
    private readonly opportunityRepository: OpportunityRepositoryPort,
    private readonly recommendationRepository: RecommendationRepositoryPort,
    private readonly matchingService: MatchingService,
    private readonly embedder: EmbedderPort,
    private readonly searchIndex: SearchIndexPort,
    private readonly minRecommendationScore?: number,
    private readonly analysisQueue?: AnalysisQueuePort,
  ) {}

  async execute(input: {
    profileId: ProfileId;
    expectedGeneration?: string;
  }): Promise<Result<RefreshRecommendationsOutput, ProfileNotFoundError>> {
    const startedAt = new Date();
    const profile = await this.profileRepository.findById(input.profileId);
    if (!profile) {
      return err(createProfileNotFoundError(input.profileId));
    }

    const profileText = buildProfileQuery(profile);
    const textHash = computeProfileQueryHash(profileText);

    let profileVector: number[] = [];
    const cachedEmbedding =
      await this.recommendationRepository.getProfileEmbedding?.(profile.id);

    if (
      cachedEmbedding &&
      cachedEmbedding.textHash === textHash &&
      cachedEmbedding.embeddingModel === this.embedder.model &&
      cachedEmbedding.embedding.length === this.embedder.dimensions
    ) {
      profileVector = cachedEmbedding.embedding;
    } else {
      try {
        const [embedded] = await this.embedder.embed([profileText]);
        profileVector = embedded;
      } catch {
        this.logger.warn(
          'Profile embedding unavailable; using full-text retrieval',
        );
      }
      if (
        profileVector.length &&
        this.recommendationRepository.saveProfileEmbedding
      ) {
        await this.recommendationRepository.saveProfileEmbedding({
          profileId: profile.id,
          textHash,
          embeddingModel: this.embedder.model,
          embedding: profileVector,
        });
      }
    }

    const retrieval = await this.searchIndex.retrieveCandidates(
      {
        text: profileText,
        vector: profileVector,
        mode: 'profile',
      },
      {
        onlyCompetitive: true,
        actionable: true,
      },
      REFRESH_CANDIDATE_POOL_SIZE,
    );

    const existing = await this.recommendationRepository.findByProfile(
      profile.id,
    );
    const existingByOpportunity = new Map(
      existing.map((r) => [r.opportunityId, r]),
    );
    const minScore = this.minRecommendationScore ?? getMinRecommendationScore();

    const criteria: Criteria = {
      amountMin: profile.preferences.amountRange?.min,
      amountMax: profile.preferences.amountRange?.max,
      departments: profile.preferences.departments?.length
        ? profile.preferences.departments
        : undefined,
      categoryPrefixes: profile.preferences.categoryCodes?.length
        ? profile.preferences.categoryCodes
        : undefined,
    };

    const qualifying: Recommendation[] = [];
    const loadedOpportunities = new Map<OpportunityId, Opportunity>();
    for (const item of retrieval.items) {
      const opportunity = await this.opportunityRepository.findById(item.id);
      if (!opportunity) continue;
      loadedOpportunities.set(opportunity.id, opportunity);

      const previous = existingByOpportunity.get(opportunity.id);
      const semanticSimilarity =
        item.cosine !== null
          ? MatchingService.normalizeCosine(item.cosine)
          : null;
      const scored = await this.matchingService.score(
        opportunity,
        profile,
        semanticSimilarity,
        previous?.id,
      );

      if (scored.score < minScore) {
        continue;
      }

      const evaluation = evaluateCriteria(opportunity, criteria);
      const rec: Recommendation = {
        ...(previous ? { ...scored, feedback: previous.feedback } : scored),
        matchTier: evaluation.tier,
        missingCriteria: evaluation.missing,
      };
      qualifying.push(rec);
    }

    const tier1 = qualifying
      .filter((r) => (r.matchTier ?? 1) === 1)
      .sort((a, b) => b.score - a.score)
      .slice(0, TIER_1_CAP);
    const tier2 = qualifying
      .filter((r) => r.matchTier === 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, TIER_2_CAP);
    const tier3 = qualifying
      .filter((r) => r.matchTier === 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, TIER_3_CAP);

    const kept = [...tier1, ...tier2, ...tier3];

    const run: RecommendationRun = {
      id: randomUUID(),
      profileId: profile.id,
      startedAt,
      finishedAt: new Date(),
      candidates: retrieval.items.length,
      kept: kept.length,
      level: retrieval.level,
      degraded: retrieval.degraded,
    };

    const published = await this.publish(run, kept, input.expectedGeneration);

    if (this.analysisQueue) {
      for (const rec of published.recommendations) {
        const opp = loadedOpportunities.get(rec.opportunityId);
        if (opp && !hasGeneratedSummary(opp.analysis)) {
          try {
            await this.analysisQueue.enqueueAnalysis(opp.id, {
              summarize: true,
            });
          } catch (error) {
            this.logger.warn(
              `Could not enqueue summary for opportunity ${opp.id}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    }

    return ok(published);
  }

  private async publish(
    run: RecommendationRun,
    kept: Recommendation[],
    expectedGeneration: string | undefined,
  ): Promise<RefreshRecommendationsOutput> {
    const repository = this.recommendationRepository;
    if (repository.publishRefresh) {
      const persisted = await repository.publishRefresh(
        run,
        kept,
        expectedGeneration,
      );
      if (persisted === null) throw new RecommendationRefreshSupersededError();
      return { recommendations: persisted, run };
    }
    if (expectedGeneration !== undefined) {
      throw new Error(
        'The recommendation repository does not support generation fencing',
      );
    }

    let persisted = kept;
    if (repository.upsertMany) {
      persisted = await repository.upsertMany(run.profileId, kept);
    } else {
      for (const rec of kept) await repository.save(rec);
    }
    const publishedRun = { ...run, kept: persisted.length };
    await repository.recordRun?.(publishedRun);
    return { recommendations: persisted, run: publishedRun };
  }
}
