import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ProcessOpportunityDocument } from '../../application/use-cases/document-upload.use-cases';

@Injectable()
export class ProcessOpportunityDocumentJob
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ProcessOpportunityDocumentJob.name);
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private readonly cancellation = new AbortController();
  private stopping = false;

  constructor(private readonly processUpload: ProcessOpportunityDocument) {}

  onApplicationBootstrap(): void {
    this.timer = setTimeout(() => this.run(), 1000);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    this.cancellation.abort();
    clearTimeout(this.timer);
    await this.active;
  }

  private run(): void {
    this.active = this.tick();
  }

  private async tick(): Promise<void> {
    let processed = false;
    try {
      processed = await this.processUpload.execute(this.cancellation.signal);
    } catch {
      this.logger.warn(
        'Document processing storage is temporarily unavailable.',
      );
    } finally {
      if (!this.stopping) {
        this.timer = setTimeout(() => this.run(), processed ? 0 : 1000);
      }
    }
  }
}
