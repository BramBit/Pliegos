import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { DATABASE_POOL } from './database.tokens';

export type LockResult<T> =
  | { readonly executed: true; readonly result: T }
  | { readonly executed: false; readonly reason: 'busy' };

@Injectable()
export class PgAdvisoryLock {
  private readonly logger = new Logger(PgAdvisoryLock.name);

  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool) {}

  /**
   * Executes fn if and only if the session-level advisory lock on lockKey can be acquired immediately.
   * If the lock is held by another worker/process, logs "skipped" and returns { executed: false, reason: 'busy' }.
   * Ensures the lock is always released and the pool client is returned.
   */
  async withLock<T = void>(
    name: string,
    fn: () => Promise<T>,
  ): Promise<LockResult<T>> {
    return PgAdvisoryLock.withLock(this.pool, name, fn, this.logger);
  }

  static async withLock<T = void>(
    pool: Pool,
    name: string,
    fn: (client: PoolClient) => Promise<T>,
    logger: Logger = new Logger(PgAdvisoryLock.name),
    logBusy = true,
  ): Promise<LockResult<T>> {
    const client = await pool.connect();
    let acquired = false;
    let discardClient = false;
    try {
      const lockRes = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS locked;',
        [name],
      );
      acquired = Boolean(lockRes.rows[0]?.locked);

      if (!acquired) {
        if (logBusy) logger.log(`Lock "${name}" is busy: skipped`);
        return { executed: false, reason: 'busy' };
      }

      const result = await fn(client);
      return { executed: true, result };
    } finally {
      if (acquired) {
        try {
          await client.query('SELECT pg_advisory_unlock(hashtext($1));', [
            name,
          ]);
        } catch (err) {
          discardClient = true;
          logger.error(
            `Error unlocking "${name}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      client.release(discardClient);
    }
  }
}
