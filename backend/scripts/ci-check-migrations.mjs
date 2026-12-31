import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';
import { runMigrations } from '../dist/src/modules/shared/infrastructure/persistence/migrator.js';

const root = resolve(import.meta.dirname, '../..');
const migrations = join(root, 'backend/migrations');

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

function ciPool(variable, database) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Requires GitHub Actions');
  const url = new URL(process.env[variable]);
  assert.equal(url.protocol, 'postgres:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '5432');
  assert.equal(url.pathname, '/' + database);
  assert.equal(url.search, '');
  return new Pool({
    connectionString: url.toString(),
    connectionTimeoutMillis: 3000,
  });
}

async function requireEmptyDatabase(pool, database) {
  const result = await pool.query(
    "SELECT current_database() AS name, to_regclass('public.schema_migrations') AS history",
  );
  assert.deepEqual(result.rows, [{ name: database, history: null }]);
}

async function main() {
  const sha = process.env.MIGRATION_BASE_SHA;
  assert.match(sha ?? '', /^[0-9a-f]{40}$/u);
  const baseline = git(
    'ls-tree',
    '-z',
    '--name-only',
    sha + ':backend/migrations',
  )
    .split('\0')
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const head = readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  assert(
    baseline.length > 1,
    'Expected a deployed baseline with multiple migrations',
  );
  assert.deepEqual(
    head.slice(0, baseline.length),
    baseline,
    'Migrations must be appended',
  );
  const snapshot = new Map();
  for (const name of baseline) {
    const sql = git('show', sha + ':backend/migrations/' + name);
    assert(
      readFileSync(join(migrations, name), 'utf8') === sql,
      name + ' differs from the baseline',
    );
    snapshot.set(name, sql);
  }

  // Exercise the most recent upgrade even when the PR does not add a migration.
  const previous =
    baseline.length === head.length ? baseline.slice(0, -1) : baseline;
  const fresh = ciPool('TEST_DATABASE_URL', 'pliegos_test');
  const upgrade = ciPool('CI_UPGRADE_DATABASE_URL', 'pliegos_ci_upgrade');
  const baselineDirectory = mkdtempSync(
    join(tmpdir(), 'pliegos-ci-migrations-'),
  );
  try {
    await requireEmptyDatabase(fresh, 'pliegos_test');
    await requireEmptyDatabase(upgrade, 'pliegos_ci_upgrade');
    for (const name of previous) {
      writeFileSync(join(baselineDirectory, name), snapshot.get(name), 'utf8');
    }

    assert.deepEqual(await runMigrations(fresh, migrations), {
      applied: head,
      skipped: [],
    });
    assert.deepEqual(await runMigrations(upgrade, baselineDirectory), {
      applied: previous,
      skipped: [],
    });
    const pending = head.slice(previous.length);
    assert.deepEqual(await runMigrations(upgrade, migrations), {
      applied: pending,
      skipped: previous,
    });
    assert.deepEqual(await runMigrations(upgrade, migrations), {
      applied: [],
      skipped: head,
    });
    console.log(
      JSON.stringify(
        { baseline: sha, fresh: head, upgraded: pending, repeatApplied: 0 },
        null,
        2,
      ),
    );
  } finally {
    await Promise.all([fresh.end(), upgrade.end()]);
    rmSync(baselineDirectory, { force: true, recursive: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
