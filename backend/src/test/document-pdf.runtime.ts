import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { test } from 'node:test';
import { SandboxedPdfExtractor } from '../modules/opportunity/infrastructure/adapters/document/sandboxed-pdf-extractor';
import { documentUploadEncryptedPdf } from './fixtures/document-upload-encrypted';
import {
  documentScanBitmap,
  documentUploadPdf,
} from './fixtures/document-upload-pdf';

const limits = {
  maxBytes: 5 * 1024 * 1024,
  maxPages: 10,
  timeoutMs: 5000,
  processTimeoutMs: 30000,
  ocrPageTimeoutMs: 5000,
  ocrMaxPages: 10,
  memoryMb: 128,
  maxTextBytes: 128 * 1024,
};
const extractor = new SandboxedPdfExtractor(limits);

test('extracts digital pages around an image without recognizable text', async () => {
  const result = await extractor.extract(
    documentUploadPdf(['First text', null, 'Third text']),
  );
  if (!result.ok) throw Error(result.error);
  match(result.version, /^poppler\//);
  deepStrictEqual(
    result.pages.map(({ pageNumber, text, status }) => [
      pageNumber,
      text,
      status,
    ]),
    [
      [1, 'First text', 'extracted'],
      [2, '', 'no_text'],
      [3, 'Third text', 'extracted'],
    ],
  );
});

test('distinguishes an image-only PDF without recognizable text', async () => {
  const result = await extractor.extract(documentUploadPdf([null]));
  if (!result.ok) throw Error(result.error);
  equal(result.pages[0].status, 'no_text');
  equal(result.pages[0].extractionMethod, 'ocr');
  deepStrictEqual(result.limitations, ['no_text_layer']);
});

test('enforces a page limit and rejects a structurally corrupt PDF', async () => {
  const pdf = documentUploadPdf(['First', 'Second']);
  const limited = await new SandboxedPdfExtractor({
    ...limits,
    maxPages: 1,
  }).inspect(pdf);
  if (limited.ok) throw Error('Expected page limit');
  equal(limited.error, 'page_limit');
  const malformed = Buffer.from(
    pdf.toString('latin1').replace(') Tj ET', ') XX ET'),
    'latin1',
  );
  const rejected = await extractor.inspect(malformed);
  if (rejected.ok) throw Error('Expected malformed PDF');
  equal(rejected.error, 'malformed_pdf');
});

test('recognizes two scanned pages in Spanish, with page-specific output', async () => {
  const bitmap = documentScanBitmap('Información pública');
  const second = documentScanBitmap('Contratación y diseño');
  const result = await extractor.extract(
    documentUploadPdf([{ bitmap }, { bitmap: second }]),
  );
  if (!result.ok) throw Error(result.error);
  deepStrictEqual(
    result.pages.map((page) => page.extractionMethod),
    ['ocr', 'ocr'],
  );
  match(result.pages[0].text, /información\s+pública/i);
  match(result.pages[1].text, /contratación\s+y\s+diseño/i);
});

test('preserves digital text and adds OCR once on the same page', async () => {
  const result = await extractor.extract(
    documentUploadPdf([
      'Primera página',
      {
        bitmap: documentScanBitmap('Información pública'),
        digital: 'Encabezado digital',
      },
      { bitmap: documentScanBitmap('Contratación y diseño') },
    ]),
  );
  if (!result.ok) throw Error(result.error);
  deepStrictEqual(
    result.pages.map((page) => page.extractionMethod),
    ['digital', 'mixed', 'ocr'],
  );
  match(result.pages[1].text, /información\s+pública/i);
  equal(result.pages[1].text.match(/encabezado\s+digital/gi)?.length, 1);
  match(result.pages[2].text, /contratación\s+y\s+diseño/i);
});

test('rejects a password-protected PDF as encrypted', async () => {
  const inspected = await extractor.inspect(documentUploadEncryptedPdf());
  if (inspected.ok) throw Error('Expected encrypted PDF');
  equal(inspected.error, 'encrypted_pdf');
});

test('processes a PDF near the byte limit and enforces the byte and processing limits', async () => {
  const nearLimit = documentUploadPdf(
    ['Límite documental'],
    limits.maxBytes - 2048,
  );
  const extracted = await extractor.extract(nearLimit);
  if (!extracted.ok) throw Error(extracted.error);
  equal(extracted.pages[0].text, 'Límite documental');
  const oversized = await extractor.inspect(Buffer.alloc(limits.maxBytes + 1));
  if (oversized.ok) throw Error('Expected file size limit');
  equal(oversized.error, 'size_limit');
  const timedOut = await new SandboxedPdfExtractor({
    ...limits,
    processTimeoutMs: 2,
  }).extract(nearLimit);
  if (timedOut.ok) throw Error('Expected processing deadline');
  equal(timedOut.error, 'extractor_timeout');
});
