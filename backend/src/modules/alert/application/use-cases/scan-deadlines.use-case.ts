import { randomUUID } from 'node:crypto';
import { Logger, LoggerService } from '@nestjs/common';
import type {
  DeadlineCandidate,
  DeadlineCandidates,
} from '../ports/deadline-candidates.port';
import { AlertRepositoryPort } from '../../domain/ports/alert.repository.port';
import { Alert, createAlert } from '../../domain/entities/alert.entity';
import { asAlertId } from '../../../shared/domain/typed-id';
import { Clock, SystemClock } from '../../../shared/domain/clock';
import { Result, ok, err } from '../../../shared/domain/result';

export interface ScanDeadlinesResult {
  alertsCreated: number;
  skipped?: boolean;
  reason?: string;
}

export function formatClosingDateKey(date: Date): string {
  const iso = date.toISOString();
  return `deadline:${iso.slice(0, 10)}`;
}

export class ScanDeadlinesUseCase {
  private readonly logger: LoggerService;

  constructor(
    private readonly candidates: DeadlineCandidates,
    private readonly alertRepo: AlertRepositoryPort,
    private readonly clock: Clock = new SystemClock(),
    logger?: LoggerService,
    private readonly recommendDeadlineAlerts: boolean = false,
  ) {
    this.logger = logger ?? new Logger(ScanDeadlinesUseCase.name);
  }

  async execute(): Promise<Result<ScanDeadlinesResult, Error>> {
    try {
      const scan = await this.candidates.withCandidates(
        this.clock.now(),
        this.recommendDeadlineAlerts,
        (rows) => this.createAlerts(rows),
      );
      if (!scan.executed) {
        this.logger.warn('ScanDeadlines: advisory lock is busy, skipping run');
        return ok({ alertsCreated: 0, skipped: true, reason: 'lock_busy' });
      }
      return ok(scan.result);
    } catch (error) {
      const errObj = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        `ScanDeadlines failed: ${errObj.message}`,
        errObj.stack,
      );
      return err(errObj);
    }
  }

  private async createAlerts(
    candidateRows: readonly DeadlineCandidate[],
  ): Promise<ScanDeadlinesResult> {
    const seenKeys = new Set<string>();
    const alertsToCreate: Alert[] = [];

    for (const { profileId, opportunityId, closingDate } of candidateRows) {
      const changeKey = formatClosingDateKey(closingDate);
      const dedupKey = `${profileId}:${opportunityId}:${changeKey}`;

      if (seenKeys.has(dedupKey)) {
        continue;
      }
      seenKeys.add(dedupKey);

      const alertRes = createAlert({
        id: asAlertId(randomUUID()),
        profileId,
        opportunityId,
        trigger: 'DeadlineApproaching',
        changeKey,
      });

      if (alertRes.ok) {
        alertsToCreate.push(alertRes.value);
      }
    }

    if (alertsToCreate.length > 0) {
      await this.alertRepo.createMany(alertsToCreate);
    }

    this.logger.log(
      `ScanDeadlines: finished scanning, created ${alertsToCreate.length} DeadlineApproaching alerts`,
    );

    return { alertsCreated: alertsToCreate.length };
  }
}
