// Run against the image built by backend/Dockerfile. All services are disposable.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.argv[2] || 'pliegos:be07-ocr-e2e';
const namespace = 'pliegos-ocr-e2e-' + randomBytes(5).toString('hex');
const database = namespace + '-pg';
const redis = namespace + '-redis';
const api = namespace + '-api';
const worker = namespace + '-worker';
const containers = [];
const password = randomBytes(16).toString('hex');
const jwtSecret = randomBytes(24).toString('hex');
const db = 'pliegos_document_ocr_e2e';
const client = readFileSync(
  new URL('./document-ocr-e2e.client.mjs', import.meta.url),
);

function docker(args, input) {
  try {
    return execFileSync('docker', args, {
      input,
      timeout: 100000,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new Error(
      error.stderr?.trim() ||
        'Docker ' + args[0] + ' failed (' + (error.code || error.status) + ')',
    );
  }
}

function run(name, args) {
  docker(['run', '-d', '--network', namespace, '--name', name, ...args]);
  containers.push(name);
}

async function waitFor(description, args, isReady = () => true) {
  const deadline = performance.now() + 20000;
  while (performance.now() < deadline) {
    try {
      if (isReady(docker(args))) return;
    } catch {
      // The process or its health check can still be starting.
    }
    await delay(250);
  }
  throw new Error(description + ' did not become ready in 20 seconds');
}

async function waitForWorker(name) {
  const startedAt = docker(['inspect', '-f', '{{.State.StartedAt}}', name]);
  await waitFor('Worker', ['logs', '--since', startedAt, name], (logs) =>
    logs.includes('Pliegos Worker running in application context'),
  );
}

async function main() {
  docker(['image', 'inspect', image]);
  docker(['network', 'create', '--internal', namespace]);
  try {
    assert.equal(
      docker(['network', 'inspect', '-f', '{{.Internal}}', namespace]),
      'true',
    );
    run(database, [
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-e',
      'POSTGRES_DB=' + db,
      '-e',
      'POSTGRES_PASSWORD=' + password,
      'pgvector/pgvector:pg16',
    ]);
    run(redis, ['redis:7-alpine']);
    await waitFor('PostgreSQL', [
      'exec',
      database,
      'pg_isready',
      '-h',
      '127.0.0.1',
      '-U',
      'postgres',
      '-d',
      db,
    ]);
    await waitFor('Redis', ['exec', redis, 'redis-cli', 'ping']);
    const databaseEnv = [
      '-e',
      'DATABASE_URL=postgresql://postgres:' +
        password +
        '@' +
        database +
        ':5432/' +
        db,
    ];
    const appEnv = [
      ...databaseEnv,
      '-e',
      'NODE_ENV=test',
      '-e',
      'JWT_SECRET=' + jwtSecret,
      '-e',
      'REDIS_HOST=' + redis,
      '-e',
      'REDIS_PORT=6379',
      '-e',
      'OLLAMA_BASE_URL=http://127.0.0.1:1',
      '-e',
      'OLLAMA_EMBED_MODEL=e2e-fixture',
      '-e',
      'OLLAMA_CHAT_MODEL=e2e-fixture',
      '-e',
      'SMTP_HOST=127.0.0.1',
      '-e',
      'SMTP_PORT=1',
      '-e',
      'SYNC_OPPORTUNITIES_CRON=0 0 0 29 2 *',
      '-e',
      'REVIEW_FOLLOW_UP_CRON=0 0 0 29 2 *',
      '-e',
      'SCAN_DEADLINES_CRON=0 0 0 29 2 *',
    ];
    const applied = docker([
      'run',
      '--rm',
      '--network',
      namespace,
      ...databaseEnv,
      image,
      'node',
      'dist/scripts/migrate.js',
    ]);
    assert.match(applied, /applied:\s*018_/);
    assert.match(applied, /applied:\s*019_/);
    console.log('Migrations 018 and 019 applied to disposable PostgreSQL.');
    const resources = ['--cpus', '1', '--memory', '512m'];
    run(api, [...resources, ...appEnv, '-e', 'ROLE=api', image]);
    run(worker, [
      ...resources,
      ...appEnv,
      '-e',
      'ROLE=worker',
      image,
      'node',
      'dist/src/worker.js',
    ]);
    await waitFor('API', [
      'exec',
      api,
      'curl',
      '--silent',
      '--fail',
      'http://127.0.0.1:3000/health/live',
    ]);
    await waitForWorker(worker);
    console.log(
      docker([
        'exec',
        worker,
        '/usr/local/bin/pliegos-pdf-sandbox',
        'check',
        '256',
        '5000',
      ]),
    );
    const phase = (step) => {
      const result = docker(
        [
          'exec',
          '-i',
          '-e',
          'E2E_PHASE=' + step,
          api,
          'node',
          '--input-type=module',
          '-',
        ],
        client,
      );
      console.log(result);
    };
    phase('matrix');
    docker(['stop', '-t', '15', worker]);
    phase('enqueueWhileStopped');
    docker(['start', worker]);
    await waitForWorker(worker);
    phase('verifyRestarted');
    phase('waitForClaim');
    docker(['kill', '--signal', 'KILL', worker]);
    const recoveryStart = performance.now();
    docker(['start', worker]);
    await waitForWorker(worker);
    phase('verifyAbandonedLease');
    console.log(
      'Time after restarting worker with an abandoned claim: ' +
        Math.round(performance.now() - recoveryStart) +
        ' ms.',
    );
    console.log(
      'Worker memory.peak (bytes): ' +
        docker(['exec', worker, 'cat', '/sys/fs/cgroup/memory.peak']),
    );
    docker(['stop', '-t', '15', worker]);
    const slowWorker = namespace + '-worker-timeout';
    run(slowWorker, [
      ...resources,
      ...appEnv,
      '-e',
      'ROLE=worker',
      '-e',
      'DOCUMENT_PDF_OCR_PAGE_TIMEOUT_MS=30',
      image,
      'node',
      'dist/src/worker.js',
    ]);
    await waitForWorker(slowWorker);
    phase('verifyPartialTimeout');
  } catch (error) {
    for (const name of containers.filter(
      (container) => container === api || container.startsWith(worker),
    )) {
      const result = spawnSync('docker', ['logs', '--tail', '40', name], {
        encoding: 'utf8',
        timeout: 3000,
      });
      const logs = ((result.stdout ?? '') + (result.stderr ?? ''))
        .replaceAll(password, '[REDACTED]')
        .replaceAll(jwtSecret, '[REDACTED]');
      console.error(name + ' recent logs\n' + logs);
    }
    throw error;
  } finally {
    for (const name of containers.reverse()) {
      docker(['rm', '-f', '-v', name]);
    }
    docker(['network', 'rm', namespace]);
    console.log('Disposable containers and network removed.');
  }
}

main().catch((error) => {
  // Print child assertions without echoing command arguments or environment values.
  console.error(error.message);
  process.exitCode = 1;
});
