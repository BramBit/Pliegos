import { Module, forwardRef } from '@nestjs/common';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { MulterModule } from '@nestjs/platform-express';
import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { DATABASE_POOL } from '../shared/infrastructure/persistence/database.module';
import { AiModule } from '../shared/infrastructure/ai/ai.module';
import {
  EMBEDDER_PORT,
  EmbedderPort,
} from '../recommendation/domain/ports/ai-provider.port';
import {
  OPPORTUNITY_REPOSITORY_PORT,
  OpportunityRepositoryPort,
} from './domain/ports/opportunity.repository.port';
import {
  OPPORTUNITY_SOURCE_PORT,
  OpportunitySourcePort,
} from './domain/ports/opportunity-source.port';
import { SEARCH_INDEX_PORT } from './domain/ports/search-index.port';
import { ANALYSIS_QUEUE_PORT } from './domain/ports/analysis-queue.port';
import {
  WATCH_REPOSITORY_PORT,
  WatchRepositoryPort,
} from '../recommendation/domain/ports/watch.repository.port';
import {
  ALERT_REPOSITORY_PORT,
  AlertRepositoryPort,
} from '../alert/domain/ports/alert.repository.port';
import { RecommendationModule } from '../recommendation/recommendation.module';
import { AlertModule } from '../alert/alert.module';
import { PostgresOpportunityRepository } from './infrastructure/adapters/persistence/postgres-opportunity.repository';
import { SecopAdapter } from './infrastructure/adapters/secop/secop.adapter';
import { PgVectorAdapter } from './infrastructure/adapters/search/pgvector.adapter';
import {
  BullMQAnalysisQueueAdapter,
  ANALYSIS_QUEUE_NAME,
} from './infrastructure/adapters/queue/bullmq-analysis-queue.adapter';
import {
  RECOMMENDATION_INVALIDATION_NOTIFIER,
  RecommendationInvalidationNotifier,
} from '../recommendation/domain/ports/recommendation-invalidation.port';
import { SyncOpportunitiesUseCase } from './application/use-cases/sync-opportunities.use-case';
import { SearchOpportunitiesUseCase } from './application/use-cases/search-opportunities.use-case';
import { GetOpportunityByIdUseCase } from './application/use-cases/get-opportunity-by-id.use-case';
import { AnalyzeOpportunityJob } from './infrastructure/jobs/analyze-opportunity.job';
import { OpportunityController } from './infrastructure/controllers/opportunity.controller';
import { ListOpportunityDocumentsUseCase } from './application/use-cases/list-opportunity-documents.use-case';
import {
  OPPORTUNITY_DOCUMENT_SOURCE_PORT,
  OpportunityDocumentSourcePort,
} from './domain/ports/opportunity-document-source.port';
import { SecopDocumentIndexAdapter } from './infrastructure/adapters/secop/secop-document-index.adapter';
import { OpportunityDocumentsController } from './infrastructure/controllers/opportunity-documents.controller';
import {
  DocumentUploadAdmission,
  OpportunityDocumentUploadsController,
  PdfMultipartInterceptor,
} from './infrastructure/controllers/opportunity-document-uploads.controller';
import {
  GetOpportunityDocumentUpload,
  ProcessOpportunityDocument,
  UploadOpportunityDocument,
} from './application/use-cases/document-upload.use-cases';
import {
  DOCUMENT_UPLOAD_REPOSITORY,
  DocumentUploadRepository,
  PDF_EXTRACTOR,
  PdfExtractor,
} from './domain/ports/document-upload.port';
import { PostgresDocumentUploadRepository } from './infrastructure/adapters/document/postgres-document-upload.repository';
import { SandboxedPdfExtractor } from './infrastructure/adapters/document/sandboxed-pdf-extractor';
import { ProcessOpportunityDocumentJob } from './infrastructure/jobs/process-opportunity-document.job';
import { EvaluateParticipationRequirement } from './application/use-cases/evaluate-participation-requirement.use-case';
import { EligibilityEvaluationsController } from './infrastructure/controllers/eligibility-evaluations.controller';
import { PostgresEligibilityRepository } from './infrastructure/adapters/persistence/postgres-eligibility.repository';
import { ProposeEligibilityRequirements } from './application/use-cases/propose-eligibility-requirements.use-case';
import { EligibilityProposalsController } from './infrastructure/controllers/eligibility-proposals.controller';
import { LocalEligibilityCandidateProposer } from './infrastructure/adapters/identification/local-eligibility-candidate-proposer';
import { OllamaEligibilityCandidateProposer } from './infrastructure/adapters/identification/ollama-eligibility-candidate-proposer';
import { ReviewEligibilityEvidence } from './application/use-cases/review-eligibility-evidence.use-case';
import { EligibilityReviewController } from './infrastructure/controllers/eligibility-review.controller';
import { PostgresEligibilityReviewRepository } from './infrastructure/adapters/persistence/postgres-eligibility-review.repository';
import { ENV, Env, isWorkerRole } from '../../config/env';

@Module({
  imports: [
    AiModule,
    AlertModule,
    forwardRef(() => RecommendationModule),
    BullModule.registerQueue({ name: ANALYSIS_QUEUE_NAME }),
    MulterModule.registerAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        limits: {
          fileSize: env.DOCUMENT_PDF_MAX_BYTES,
          files: 1,
          fields: 1,
          fieldSize: 1024,
          fieldNameSize: 32,
          parts: 3,
        },
      }),
    }),
  ],
  controllers: [
    OpportunityController,
    OpportunityDocumentsController,
    OpportunityDocumentUploadsController,
    EligibilityEvaluationsController,
    EligibilityProposalsController,
    EligibilityReviewController,
  ],
  providers: [
    {
      provide: ProposeEligibilityRequirements,
      inject: [DATABASE_POOL, ENV],
      useFactory: (pool: Pool, env: Env) => {
        const repository = new PostgresEligibilityRepository(pool);
        if (env.NODE_ENV !== 'development' || !env.ELIGIBILITY_LOCAL_OLLAMA) {
          return new ProposeEligibilityRequirements(
            repository,
            new LocalEligibilityCandidateProposer(),
          );
        }
        if (!env.ELIGIBILITY_OLLAMA_CHAT_MODEL) {
          throw new Error(
            'ELIGIBILITY_OLLAMA_CHAT_MODEL is required for local assisted identification',
          );
        }
        return new ProposeEligibilityRequirements(
          repository,
          new OllamaEligibilityCandidateProposer(
            env.ELIGIBILITY_OLLAMA_BASE_URL,
            env.ELIGIBILITY_OLLAMA_CHAT_MODEL,
            env.ELIGIBILITY_OLLAMA_TIMEOUT_MS,
          ),
        );
      },
    },
    {
      provide: ReviewEligibilityEvidence,
      inject: [DATABASE_POOL],
      useFactory: (pool: Pool) =>
        new ReviewEligibilityEvidence(
          new PostgresEligibilityReviewRepository(pool),
        ),
    },
    DocumentUploadAdmission,
    {
      provide: EvaluateParticipationRequirement,
      inject: [DATABASE_POOL],
      useFactory: (pool: Pool) =>
        new EvaluateParticipationRequirement(
          new PostgresEligibilityRepository(pool),
        ),
    },
    PdfMultipartInterceptor,
    {
      provide: DOCUMENT_UPLOAD_REPOSITORY,
      inject: [DATABASE_POOL],
      useFactory: (pool: Pool) => new PostgresDocumentUploadRepository(pool),
    },
    {
      provide: PDF_EXTRACTOR,
      inject: [ENV],
      useFactory: (env: Env) =>
        new SandboxedPdfExtractor({
          maxBytes: env.DOCUMENT_PDF_MAX_BYTES,
          maxPages: env.DOCUMENT_PDF_MAX_PAGES,
          timeoutMs: env.DOCUMENT_PDF_TIMEOUT_MS,
          processTimeoutMs: env.DOCUMENT_PDF_PROCESS_TIMEOUT_MS,
          ocrPageTimeoutMs: env.DOCUMENT_PDF_OCR_PAGE_TIMEOUT_MS,
          ocrMaxPages: env.DOCUMENT_PDF_OCR_MAX_PAGES,
          memoryMb: env.DOCUMENT_PDF_MEMORY_MB,
          maxTextBytes: env.DOCUMENT_PDF_MAX_TEXT_BYTES,
        }),
    },
    {
      provide: UploadOpportunityDocument,
      inject: [
        OPPORTUNITY_DOCUMENT_SOURCE_PORT,
        DOCUMENT_UPLOAD_REPOSITORY,
        PDF_EXTRACTOR,
        ENV,
      ],
      useFactory: (
        index: OpportunityDocumentSourcePort,
        repository: DocumentUploadRepository,
        extractor: PdfExtractor,
        env: Env,
      ) =>
        new UploadOpportunityDocument(
          index,
          repository,
          extractor,
          env.DOCUMENT_PDF_MAX_BYTES,
        ),
    },
    {
      provide: GetOpportunityDocumentUpload,
      inject: [DOCUMENT_UPLOAD_REPOSITORY],
      useFactory: (repository: DocumentUploadRepository) =>
        new GetOpportunityDocumentUpload(repository),
    },
    {
      provide: ProcessOpportunityDocument,
      inject: [DOCUMENT_UPLOAD_REPOSITORY, PDF_EXTRACTOR, ENV],
      useFactory: (
        repository: DocumentUploadRepository,
        extractor: PdfExtractor,
        env: Env,
      ) =>
        new ProcessOpportunityDocument(
          repository,
          extractor,
          env.DOCUMENT_PDF_PROCESS_TIMEOUT_MS + 15000,
        ),
    },
    ...(isWorkerRole() ? [ProcessOpportunityDocumentJob] : []),
    {
      provide: OPPORTUNITY_DOCUMENT_SOURCE_PORT,
      inject: [ENV],
      useFactory: (env: Env) =>
        new SecopDocumentIndexAdapter(env.SECOP_APP_TOKEN),
    },
    {
      provide: ListOpportunityDocumentsUseCase,
      inject: [OPPORTUNITY_REPOSITORY_PORT, OPPORTUNITY_DOCUMENT_SOURCE_PORT],
      useFactory: (
        repo: OpportunityRepositoryPort,
        source: OpportunityDocumentSourcePort,
      ) => new ListOpportunityDocumentsUseCase(repo, source),
    },
    {
      provide: OPPORTUNITY_REPOSITORY_PORT,
      useFactory: (pool: Pool) => new PostgresOpportunityRepository(pool),
      inject: [DATABASE_POOL],
    },
    {
      provide: OPPORTUNITY_SOURCE_PORT,
      inject: [ENV],
      useFactory: (env: Env) =>
        new SecopAdapter({
          pageSize: env.SECOP_PAGE_SIZE,
          appToken: env.SECOP_APP_TOKEN,
        }),
    },
    {
      provide: SEARCH_INDEX_PORT,
      useFactory: (pool: Pool, embedder: EmbedderPort) => {
        return new PgVectorAdapter({ pool, embedder });
      },
      inject: [DATABASE_POOL, EMBEDDER_PORT],
    },
    {
      provide: ANALYSIS_QUEUE_PORT,
      useFactory: (queue: Queue) => new BullMQAnalysisQueueAdapter(queue),
      inject: [getQueueToken(ANALYSIS_QUEUE_NAME)],
    },
    ...(isWorkerRole() ? [AnalyzeOpportunityJob] : []),
    {
      provide: SyncOpportunitiesUseCase,
      useFactory: (
        source: OpportunitySourcePort,
        repo: OpportunityRepositoryPort,
        notifier: RecommendationInvalidationNotifier,
        watchRepo: WatchRepositoryPort,
        alertRepo: AlertRepositoryPort,
        env: Env,
      ) =>
        new SyncOpportunitiesUseCase(
          source,
          repo,
          notifier,
          undefined,
          watchRepo,
          alertRepo,
          env.SECOP_SYNC_WINDOW_DAYS,
        ),
      inject: [
        OPPORTUNITY_SOURCE_PORT,
        OPPORTUNITY_REPOSITORY_PORT,
        RECOMMENDATION_INVALIDATION_NOTIFIER,
        WATCH_REPOSITORY_PORT,
        ALERT_REPOSITORY_PORT,
        ENV,
      ],
    },
    {
      provide: SearchOpportunitiesUseCase,
      useFactory: (repo, searchIndex, embedder: EmbedderPort) =>
        new SearchOpportunitiesUseCase(repo, searchIndex, embedder),
      inject: [OPPORTUNITY_REPOSITORY_PORT, SEARCH_INDEX_PORT, EMBEDDER_PORT],
    },
    {
      provide: GetOpportunityByIdUseCase,
      useFactory: (repo, queue) => new GetOpportunityByIdUseCase(repo, queue),
      inject: [OPPORTUNITY_REPOSITORY_PORT, ANALYSIS_QUEUE_PORT],
    },
  ],
  exports: [
    OPPORTUNITY_REPOSITORY_PORT,
    SEARCH_INDEX_PORT,
    ANALYSIS_QUEUE_PORT,
    ...(isWorkerRole() ? [AnalyzeOpportunityJob] : []),
    SyncOpportunitiesUseCase,
    SearchOpportunitiesUseCase,
    GetOpportunityByIdUseCase,
  ],
})
export class OpportunityModule {}
