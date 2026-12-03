import { Pool } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { requireTestDatabaseUrl } from '../../../../shared/testing/test-database-url';
import { migrateTestDatabase } from '../../../../shared/testing/migrate-test-database';
import { PostgresUserRepository } from './postgres-user.repository';
import { hashToken } from '../../security/token-hasher';

const TEST_DATABASE_URL = requireTestDatabaseUrl();

describe('PostgresUserRepository (Real Test Database)', () => {
  let pool: Pool;
  let repo: PostgresUserRepository;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await migrateTestDatabase(pool);
    repo = new PostgresUserRepository(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM refresh_tokens;');
    await pool.query('DELETE FROM users;');
  });

  it('creates and finds users by email (case-insensitive) and by id', async () => {
    const user = await repo.create({
      email: 'Contractor@Empresa.COM',
      passwordHash: 'dummy-hash:123',
      role: 'user',
    });

    expect(user.id).toBeDefined();
    expect(user.email).toBe('contractor@empresa.com');
    expect(user.role).toBe('user');

    const byEmail = await repo.findByEmail('CONTRACTOR@empresa.com');
    expect(byEmail).not.toBeNull();
    expect(byEmail?.id).toBe(user.id);

    const byId = await repo.findById(user.id);
    expect(byId).not.toBeNull();
    expect(byId?.email).toBe('contractor@empresa.com');
  });

  it('enforces unique email regardless of case', async () => {
    await repo.create({
      email: 'unique@example.com',
      passwordHash: 'hash-1',
    });

    await expect(
      repo.create({
        email: 'UNIQUE@example.com',
        passwordHash: 'hash-2',
      }),
    ).rejects.toThrow();
  });

  it('manages refresh token lifecycle (create, find, revoke, cascade)', async () => {
    const user = await repo.create({
      email: 'user-token@example.com',
      passwordHash: 'hash',
    });

    const rawToken = 'sample-refresh-token-xyz';
    const tokenHash = hashToken(rawToken);
    const in7Days = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const createdToken = await repo.createRefreshToken({
      userId: user.id,
      tokenHash,
      expiresAt: in7Days,
    });

    expect(createdToken.id).toBeDefined();
    expect(createdToken.userId).toBe(user.id);
    expect(createdToken.revokedAt).toBeNull();

    const found = await repo.findRefreshToken(tokenHash);
    expect(found).not.toBeNull();
    expect(found?.tokenHash).toBe(tokenHash);
    expect(found?.revokedAt).toBeNull();

    // Revoke token
    const revoked = await repo.revokeRefreshToken(tokenHash);
    expect(revoked).toBe(true);

    const foundAfter = await repo.findRefreshToken(tokenHash);
    expect(foundAfter?.revokedAt).not.toBeNull();

    // Re-revoking returns false
    const reRevoked = await repo.revokeRefreshToken(tokenHash);
    expect(reRevoked).toBe(false);

    // Cascade delete on user
    await pool.query('DELETE FROM users WHERE id = $1;', [user.id]);
    const afterUserDelete = await repo.findRefreshToken(tokenHash);
    expect(afterUserDelete).toBeNull();
  });

  async function rotationFixture(expiresAt = new Date(Date.now() + 60_000)) {
    const user = await repo.create({
      email: 'rotation@example.test',
      passwordHash: 'unused',
    });
    const currentToken = await repo.createRefreshToken({
      userId: user.id,
      tokenHash: hashToken('rotation-test-original'),
      expiresAt,
    });
    return {
      currentTokenId: currentToken.id,
      currentTokenHash: currentToken.tokenHash,
      userId: user.id,
      nextTokenHash: hashToken('rotation-test-successor'),
      nextExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    };
  }

  it('commits only one successor for concurrent rotations of the same token', async () => {
    const props = await rotationFixture();
    const candidates = [
      props,
      { ...props, nextTokenHash: hashToken('rotation-test-other-successor') },
    ];
    const blocker = await pool.connect();
    let pending: Promise<PromiseSettledResult<boolean>[]>;
    let blocked = 0;
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        'SELECT id FROM refresh_tokens WHERE id = $1 FOR UPDATE',
        [props.currentTokenId],
      );
      pending = Promise.allSettled(
        candidates.map((candidate) => repo.rotateRefreshToken(candidate)),
      );
      const startedAt = Date.now();
      do {
        const { rows } = await pool.query<{ blocked: number }>(
          `SELECT count(*)::int AS blocked FROM pg_stat_activity
           WHERE datname = current_database() AND query LIKE $1
             AND wait_event_type = 'Lock'
             AND cardinality(pg_blocking_pids(pid)) > 0`,
          ['%WITH candidate AS MATERIALIZED%'],
        );
        blocked = rows[0].blocked;
        if (blocked < candidates.length) await delay(10);
      } while (blocked < candidates.length && Date.now() - startedAt < 2000);
    } finally {
      await blocker.query('ROLLBACK').finally(() => blocker.release());
    }

    const outcomes = await pending;
    expect(blocked).toBe(candidates.length);
    const results = outcomes.map((outcome) => {
      if (outcome.status === 'rejected') throw outcome.reason;
      return outcome.value;
    });
    expect(results.filter(Boolean)).toHaveLength(1);
    const original = await repo.findRefreshToken(props.currentTokenHash);
    expect(original?.revokedAt).toBeInstanceOf(Date);
    for (const [index, candidate] of candidates.entries()) {
      const successor = await repo.findRefreshToken(candidate.nextTokenHash);
      if (results[index]) {
        expect(successor).toMatchObject({
          userId: props.userId,
          revokedAt: null,
          expiresAt: props.nextExpiresAt,
        });
      } else {
        expect(successor).toBeNull();
      }
    }
    await expect(repo.rotateRefreshToken(props)).resolves.toBe(false);
  });

  it('does not rotate an expired token', async () => {
    const props = await rotationFixture(new Date(0));
    await expect(repo.rotateRefreshToken(props)).resolves.toBe(false);
    await expect(
      repo.findRefreshToken(props.nextTokenHash),
    ).resolves.toBeNull();
    await expect(
      repo.findRefreshToken(props.currentTokenHash),
    ).resolves.toMatchObject({
      revokedAt: null,
    });
  });

  it('does not rotate a token revoked by logout', async () => {
    const props = await rotationFixture();
    await expect(repo.revokeRefreshToken(props.currentTokenHash)).resolves.toBe(
      true,
    );
    await expect(repo.rotateRefreshToken(props)).resolves.toBe(false);
    await expect(
      repo.findRefreshToken(props.nextTokenHash),
    ).resolves.toBeNull();
  });

  it('rolls back consumption when the successor insert fails', async () => {
    const props = await rotationFixture();
    const blockedHash = 'invalid-hash';
    await pool.query(
      `ALTER TABLE refresh_tokens ADD CONSTRAINT test_reject_successor
       CHECK (length(token_hash) = 64)`,
    );
    try {
      await expect(
        repo.rotateRefreshToken({ ...props, nextTokenHash: blockedHash }),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        repo.findRefreshToken(props.currentTokenHash),
      ).resolves.toMatchObject({ revokedAt: null });
      await expect(repo.findRefreshToken(blockedHash)).resolves.toBeNull();
      await expect(repo.rotateRefreshToken(props)).resolves.toBe(true);
    } finally {
      await pool.query(
        'ALTER TABLE refresh_tokens DROP CONSTRAINT test_reject_successor',
      );
    }
  });
});
