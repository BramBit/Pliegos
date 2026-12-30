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
const combined = namespace + '-all';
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

async function waitFor(description, args, isReady = () => true, seconds = 20) {
  const deadline = performance.now() + seconds * 1000;
  while (performance.now() < deadline) {
    try {
      if (isReady(docker(args))) return;
    } catch {
      // The process or its health check can still be starting.
    }
    await delay(250);
  }
  throw new Error(
    description + ' did not become ready in ' + seconds + ' seconds',
  );
}

async function waitForApi(name) {
  await waitFor(
    name + ' Docker liveness',
    ['inspect', '-f', '{{.State.Health.Status}}', name],
    (status) => status === 'healthy',
    45,
  );
  await waitFor(
    name + ' PostgreSQL and Redis readiness',
    [
      'exec',
      name,
      'curl',
      '--silent',
      '--fail',
      'http://127.0.0.1:3000/health/ready',
    ],
    (body) => {
      const result = JSON.parse(body);
      return (
        result.status === 'ok' &&
        result.checks.postgres === 'up' &&
        result.checks.redis === 'up'
      );
    },
  );
  console.log(
    name + ': Docker liveness and PostgreSQL/Redis readiness confirmed.',
  );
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
      'pgvector/pgvector:pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f',
    ]);
    run(redis, [
      'redis:7@sha256:6b645a37f49b0546582468706b32e71a8b7fbb5ba4583d0f9e27a8004716b738',
    ]);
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
      'JWT_SECRET=' + jwtSecret,
      '-e',
      'REDIS_HOST=' + redis,
      '-e',
      'REDIS_PORT=6379',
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
    assert.deepEqual(
      [...applied.matchAll(/applied:\s*(0(?:18|19|20|21|22))_/gu)].map(
        (entry) => entry[1],
      ),
      ['018', '019', '020', '021', '022'],
    );
    console.log(
      'Migrations 018–022 applied in sequence to disposable PostgreSQL.',
    );
    const resources = ['--cpus', '1', '--memory', '512m'];
    const testEnv = [
      ...appEnv,
      '-e',
      'NODE_ENV=test',
      '-e',
      'AI_PROVIDER=disabled',
    ];
    run(api, [...resources, ...testEnv, '-e', 'ROLE=api', image]);
    run(worker, [
      ...resources,
      '--no-healthcheck',
      ...testEnv,
      '-e',
      'ROLE=worker',
      image,
      'node',
      'dist/src/worker.js',
    ]);
    await waitForApi(api);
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
    const phase = (step, container = api) => {
      const result = docker(
        [
          'exec',
          '-i',
          '-e',
          'E2E_PHASE=' + step,
          container,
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
      '--no-healthcheck',
      ...testEnv,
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
    docker(['stop', '-t', '15', slowWorker]);
    run(combined, [
      ...resources,
      ...appEnv,
      '-e',
      'ROLE=all',
      '-e',
      'NODE_ENV=production',
      '-e',
      'AI_PROVIDER=gemini',
      '-e',
      'GEMINI_API_KEY=isolated-fixture',
      '-e',
      'GEMINI_EMBED_MODEL=fixture-embedding',
      '-e',
      'GEMINI_EMBEDDING_REVISION=ci',
      '-e',
      'GEMINI_CHAT_MODEL=fixture-chat',
      image,
    ]);
    await waitForApi(combined);
    phase('verifyCombinedRole', combined);
  } catch (error) {
    for (const name of containers.filter(
      (container) =>
        container === api ||
        container === combined ||
        container.startsWith(worker),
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
