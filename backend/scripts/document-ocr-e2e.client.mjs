// Executed inside the provisioned API container with node -.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import {
  seedOpportunity,
  seedProfile,
} from './dist/src/modules/shared/testing/seed.js';
import {
  documentUploadPdf,
  documentScanBitmap,
} from './dist/src/test/fixtures/document-upload-pdf.js';

const opportunityId = 'BE07-OCR-E2E';
const route = '/opportunities/' + opportunityId + '/document-uploads';
const owner = 'pdf-owner@example.test';
const outsider = 'pdf-outsider@example.test';
const password = 'Synthetic-OCR-fixture-2026';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function http(path, status, options) {
  const response = await fetch('http://127.0.0.1:3000' + path, {
    ...options,
    signal: AbortSignal.timeout(12000),
  });
  const body = await response.json();
  assert.equal(response.status, status, path + ' returned ' + body.error);
  return body;
}

function credentials(email) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  };
}

async function token(email) {
  const result = await http('/auth/login', 200, credentials(email));
  assert.equal(typeof result.accessToken, 'string');
  return result.accessToken;
}

function auth(jwt) {
  return { Authorization: 'Bearer ' + jwt };
}

async function upload(name, bytes, jwt, status = 202) {
  const form = new FormData();
  form.append(
    'file',
    new Blob([bytes], { type: 'application/pdf' }),
    name + '.pdf',
  );
  const result = await http(route, status, {
    method: 'POST',
    headers: auth(jwt),
    body: form,
  });
  if (status === 202) {
    assert.equal(result.opportunityId, opportunityId);
    assert.equal(result.source, 'manual_upload');
    assert.equal(
      result.sha256,
      createHash('sha256').update(bytes).digest('hex'),
    );
    assert.equal(result.sizeBytes, bytes.length);
    const persisted = await stored(name);
    assert.equal(persisted.file_id, result.fileId);
    assert.equal(persisted.sha256, result.sha256);
    assert.deepEqual(persisted.file_content, bytes);
  }
  return result;
}

async function stored(name) {
  const { rows } = await pool.query(
    'SELECT file_id, sha256, file_content, status, attempts FROM opportunity_document_uploads WHERE opportunity_id = $1 AND file_name = $2',
    [opportunityId, name + '.pdf'],
  );
  assert.equal(rows.length, 1, name + ' was stored once');
  return rows[0];
}

async function terminal(name, jwt, status = 'extracted', error = null) {
  const start = performance.now();
  const record = await stored(name);
  while (performance.now() - start < 70000) {
    const result = await http(route + '/' + record.file_id, 200, {
      headers: auth(jwt),
    });
    if (['pending', 'processing'].includes(result.status)) {
      await delay(750);
      continue;
    }
    assert.equal(
      result.status,
      status,
      name + ' had terminal error ' + result.error,
    );
    assert.equal(result.fileId, record.file_id);
    assert.equal(result.sha256, record.sha256);
    assert.equal(result.error, error);
    assert.equal(typeof result.processedAt, 'string');
    assert.match(result.extractorVersion, /^poppler\//);
    assert.equal(result.pages.length, result.pageCount);
    for (const page of result.pages) {
      assert.equal(page.fileId, result.fileId);
    }
    console.log(
      name +
        ': ' +
        result.pageCount +
        ' pages, ' +
        record.file_content.length +
        ' bytes, ' +
        Math.round(performance.now() - start) +
        ' ms polling to ' +
        status +
        '.',
    );
    return result;
  }
  assert.fail(name + ' did not complete within 70 seconds');
}

function verifyPages(result, methods, texts) {
  assert.deepEqual(
    result.pages.map((page) => page.pageNumber),
    methods.map((_, i) => i + 1),
  );
  assert.deepEqual(
    result.pages.map((page) => page.extractionMethod),
    methods,
  );
  for (const [index, pattern] of texts.entries()) {
    assert.match(result.pages[index].text.normalize('NFC'), pattern);
    assert.equal(result.pages[index].status, 'extracted');
    assert.equal(result.pages[index].error, null);
  }
  assert.equal(result.limitations.length, 0);
}

function scannedPages() {
  return ['Información pública', 'Contratación y diseño'].map((text) => ({
    bitmap: documentScanBitmap(text),
  }));
}

const spanishText = [/información\s+pública/iu, /contratación\s+y\s+diseño/iu];

async function matrix() {
  await seedOpportunity(pool, opportunityId);
  await http('/auth/register', 201, credentials(owner));
  await http('/auth/register', 201, credentials(outsider));
  const jwt = await token(owner);
  const digital = documentUploadPdf(['Evidencia digital', 'Número de página']);
  const uploaded = await upload('digital', digital, jwt);
  verifyPages(
    await terminal('digital', jwt),
    ['digital', 'digital'],
    [/evidencia digital/iu, /número de página/iu],
  );
  const duplicate = await upload('digital', digital, jwt);
  assert.equal(duplicate.fileId, uploaded.fileId);
  assert.equal(duplicate.status, 'extracted');
  await http(route + '/' + uploaded.fileId, 401);
  await http(route + '/' + uploaded.fileId, 404, {
    headers: auth(await token(outsider)),
  });
  console.log(
    'JWT required; other owner receives 404; duplicate resolves to the same fileId.',
  );

  const scans = scannedPages();
  await upload('scanned', documentUploadPdf(scans), jwt);
  const recognized = await terminal('scanned', jwt);
  verifyPages(recognized, ['ocr', 'ocr'], spanishText);
  assert.match(recognized.extractorVersion, /tesseract\/.+:spa/);

  const mixedBytes = documentUploadPdf([
    'Evidencia digital',
    scans[0],
    { ...scans[1], digital: 'Encabezado digital' },
  ]);
  await upload('mixed', mixedBytes, jwt);
  const mixed = await terminal('mixed', jwt);
  verifyPages(
    mixed,
    ['digital', 'ocr', 'mixed'],
    [/evidencia digital/iu, spanishText[0], spanishText[1]],
  );
  assert.equal(mixed.pages[2].text.match(/encabezado\s+digital/giu)?.length, 1);

  await upload('unreadable', documentUploadPdf([null]), jwt);
  const blank = await terminal('unreadable', jwt, 'no_extractable_text');
  assert.equal(blank.pages[0].text, '');
  assert.equal(blank.pages[0].status, 'no_text');

  const malformed = Buffer.from(
    digital.toString('latin1').replace(') Tj ET', ') XX ET'),
    'latin1',
  );
  assert.equal(
    (await upload('malformed', malformed, jwt, 422)).error,
    'malformed_pdf',
  );

  const nearLimit = documentUploadPdf(['Evidencia cercana al límite']);
  const trailer = nearLimit.lastIndexOf(Buffer.from('startxref\n'));
  assert(trailer > 0);
  const maxBytes = 5 * 1024 * 1024;
  const padded = Buffer.concat([
    nearLimit.subarray(0, trailer),
    Buffer.alloc(maxBytes - nearLimit.length, 32),
    nearLimit.subarray(trailer),
  ]);
  await upload('maximum-size', padded, jwt);
  verifyPages(
    await terminal('maximum-size', jwt),
    ['digital'],
    [/evidencia cercana al límite/iu],
  );
  await upload('oversize', Buffer.alloc(maxBytes + 1), jwt, 413);
  console.log('Valid PDF at 5 MiB accepted; 5 MiB + 1 B rejected.');
}

async function enqueueWhileStopped() {
  const jwt = await token(owner);
  const result = await upload(
    'worker-stopped',
    documentUploadPdf(['Trabajo pendiente']),
    jwt,
  );
  assert.equal(result.status, 'pending');
  assert.equal((await stored('worker-stopped')).attempts, 0);
  console.log('Pending and attempts=0 confirmed with worker stopped.');
}

async function verifyRestarted() {
  const result = await terminal('worker-stopped', await token(owner));
  verifyPages(result, ['digital'], [/trabajo pendiente/iu]);
  assert.equal((await stored('worker-stopped')).attempts, 1);
}

async function waitForClaim() {
  const jwt = await token(owner);
  const bitmap = documentScanBitmap('Información pública');
  await upload(
    'abandoned',
    documentUploadPdf(Array.from({ length: 10 }, () => ({ bitmap }))),
    jwt,
  );
  const start = performance.now();
  while (performance.now() - start < 10000) {
    const row = await stored('abandoned');
    if (row.status === 'processing') {
      assert.equal(row.attempts, 1);
      console.log('Processing and attempts=1 confirmed before SIGKILL.');
      return;
    }
    await delay(50);
  }
  assert.fail('Did not observe an active lease on the worker');
}

async function verifyAbandonedLease() {
  assert.equal((await stored('abandoned')).status, 'processing');
  const result = await terminal('abandoned', await token(owner));
  verifyPages(
    result,
    Array.from({ length: 10 }, () => 'ocr'),
    Array.from({ length: 10 }, () => spanishText[0]),
  );
  assert.equal((await stored('abandoned')).attempts, 2);
  console.log('Expired lease was reclaimed and attempts=2 confirmed.');
}

async function verifyPartialTimeout() {
  const jwt = await token(owner);
  await upload(
    'ocr-timeout',
    documentUploadPdf([
      'Primera página',
      { bitmap: documentScanBitmap('Información pública') },
      'Tercera página',
    ]),
    jwt,
  );
  const partial = await terminal(
    'ocr-timeout',
    jwt,
    'partially_extracted',
    'extractor_timeout',
  );
  assert.deepEqual(
    partial.pages.map(({ pageNumber, status, error }) => [
      pageNumber,
      status,
      error,
    ]),
    [
      [1, 'extracted', null],
      [2, 'failed', 'extractor_timeout'],
      [3, 'extracted', null],
    ],
  );
  assert.match(partial.pages[0].text, /primera página/iu);
  assert.match(partial.pages[2].text, /tercera página/iu);
  assert.deepEqual(partial.limitations, ['incomplete_page_coverage']);
  assert.equal((await stored('ocr-timeout')).attempts, 1);
}

async function verifyCombinedRole() {
  const profile = '7f6aacf6-75a8-41b7-9886-1815327c13b1';
  const jwt = await token(owner);
  const { id } = await http('/auth/me', 200, { headers: auth(jwt) });
  await seedProfile(pool, profile, id);
  const eligibility =
    '/profiles/' +
    profile +
    '/opportunities/' +
    opportunityId +
    '/eligibility-requirements';
  assert.deepEqual(await http(eligibility, 200, { headers: auth(jwt) }), []);
  await http(eligibility, 404, { headers: auth(await token(outsider)) });
  await upload(
    'combined-role',
    documentUploadPdf(['Documento del rol combinado']),
    jwt,
  );
  verifyPages(
    await terminal('combined-role', jwt),
    ['digital'],
    [/documento del rol combinado/iu],
  );
  assert.equal((await stored('combined-role')).attempts, 1);
  console.log(
    'ROLE=all with isolated Gemini configuration processed a queued PDF and enforced eligibility ownership.',
  );
}

const phases = {
  matrix,
  enqueueWhileStopped,
  verifyRestarted,
  waitForClaim,
  verifyAbandonedLease,
  verifyPartialTimeout,
  verifyCombinedRole,
};

Promise.resolve()
  .then(() => phases[process.env.E2E_PHASE]())
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
