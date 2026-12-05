import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SandboxedPdfExtractor } from '../modules/opportunity/infrastructure/adapters/document/sandboxed-pdf-extractor';
import { documentUploadPdf } from './fixtures/document-upload-pdf';

const limits = {
  maxBytes: 20_000,
  maxPages: 5,
  timeoutMs: 1000,
  processTimeoutMs: 1500,
  ocrPageTimeoutMs: 500,
  ocrMaxPages: 5,
  memoryMb: 128,
  maxTextBytes: 8192,
};

describe('SandboxedPdfExtractor', () => {
  let temporary: string;

  beforeEach(async () => {
    temporary = await mkdtemp(join(tmpdir(), 'be07-pdf-test-'));
  });

  afterEach(async () => {
    await rm(temporary, { recursive: true, force: true });
  });

  async function testLauncher(script: string) {
    const path = join(temporary, 'launcher');
    await writeFile(path, '#!/bin/sh\n' + script, { mode: 0o700 });
    return path;
  }

  it('rejects signature-only, wrong xref and oversized inputs before invoking the launcher', async () => {
    const extractor = new SandboxedPdfExtractor(limits, '/nonexistent');
    await expect(
      extractor.inspect(Buffer.from('%PDF-1.4\n')),
    ).resolves.toMatchObject({ error: 'malformed_pdf' });
    const pdf = documentUploadPdf(['One']);
    const wrongOffset = Buffer.from(
      pdf.toString('latin1').replace(/startxref\n\d+/, 'startxref\n1'),
      'latin1',
    );
    await expect(extractor.inspect(wrongOffset)).resolves.toMatchObject({
      error: 'malformed_pdf',
    });
    await expect(
      extractor.inspect(Buffer.alloc(limits.maxBytes + 1)),
    ).resolves.toMatchObject({ error: 'size_limit' });
  });

  it('terminates an extractor at its deadline', async () => {
    const launcher = await testLauncher('while :; do :; done');
    const extractor = new SandboxedPdfExtractor(
      { ...limits, processTimeoutMs: 50 },
      launcher,
    );
    await expect(
      extractor.extract(documentUploadPdf(['One'])),
    ).resolves.toEqual({
      ok: false,
      error: 'extractor_timeout',
      version: null,
    });
  });

  it('returns a controlled recoverable error on missing launcher or failed isolation', async () => {
    const failedLauncher = await testLauncher(
      'printf "private paths must stay here" >&2; exit 70',
    );
    for (const launcher of [join(temporary, 'missing'), failedLauncher]) {
      await expect(
        new SandboxedPdfExtractor(limits, launcher).extract(
          documentUploadPdf(['One']),
        ),
      ).resolves.toEqual({
        ok: false,
        error: 'infrastructure_unavailable',
        version: null,
      });
    }
  });

  it('verifies page boundaries before returning clipped UTF-8 text', async () => {
    const launcher = await testLauncher(`
case "$1" in
  version) printf 'pdfinfo version 1.2.3\\n' >&2 ;;
  inspect) printf 'Pages: 3\\nEncrypted: no\\n' ;;
  extract) printf 'Alpha\\f\\fCaf\\303\\251 muy largo\\f' ;;
  ocr-version) printf 'tesseract 5.5.0\\n' ;;
  raster) printf 'P5\\n1 1 255\\n' ;;
esac`);
    const extractor = new SandboxedPdfExtractor(
      { ...limits, maxTextBytes: 13 },
      launcher,
    );
    await expect(
      extractor.extract(documentUploadPdf(['Alpha', null, 'Cafe'])),
    ).resolves.toEqual({
      ok: true,
      version: 'poppler/1.2.3 + tesseract/5.5.0:spa',
      pageCount: 3,
      pages: [
        {
          pageNumber: 1,
          text: 'Alpha',
          extractionMethod: 'digital',
          status: 'extracted',
          error: null,
        },
        {
          pageNumber: 2,
          text: '',
          extractionMethod: 'ocr',
          status: 'no_text',
          error: null,
        },
        {
          pageNumber: 3,
          text: 'Café mu',
          extractionMethod: 'digital',
          status: 'partial',
          error: 'extractor_resource_limit',
        },
      ],
      limitations: ['text_truncated', 'incomplete_page_coverage'],
    });
  });

  it('rejects an extraction with a delimiter count inconsistent with inspection', async () => {
    const launcher = await testLauncher(`
case "$1" in
  version) printf 'pdfinfo version 1.2.3\\n' >&2 ;;
  inspect) printf 'Pages: 1\\n' ;;
  extract) printf 'alpha\\finjected break\\f' ;;
esac`);
    const extractor = new SandboxedPdfExtractor(limits, launcher);
    await expect(
      extractor.extract(documentUploadPdf(['Alpha'])),
    ).resolves.toMatchObject({ error: 'malformed_pdf' });
  });

  it('combines new image text, preserves a later page after an OCR failure and reports the OCR page cap', async () => {
    const launcher = await testLauncher(`
case "$1" in
  version) printf 'pdfinfo version 1.2.3\\n' >&2 ;;
  inspect) printf 'Pages: 4\\n' ;;
  extract) printf 'Encabezado digital\\f\\fTexto posterior\\f\\f' ;;
  images) printf '1 0 image 700 300\\n' ;;
  ocr-version) printf 'tesseract 5.5.0\\n' ;;
  raster) [ "$4" = 1 ] && printf 'P5\\n1 1 255\\n' || exit 1 ;;
  ocr) printf 'Inicio Encabezado digital contenido de imagen\\n' ;;
esac`);
    const extractor = new SandboxedPdfExtractor(
      { ...limits, ocrMaxPages: 2 },
      launcher,
    );
    await expect(
      extractor.extract(documentUploadPdf(['One', null, 'Three', null])),
    ).resolves.toMatchObject({
      ok: true,
      pages: [
        {
          pageNumber: 1,
          extractionMethod: 'mixed',
          status: 'extracted',
          text: 'Encabezado digital\nInicio contenido de imagen',
        },
        {
          pageNumber: 2,
          extractionMethod: 'ocr',
          status: 'failed',
          error: 'ocr_failed',
        },
        {
          pageNumber: 3,
          extractionMethod: 'digital',
          status: 'extracted',
          text: 'Texto posterior',
        },
        {
          pageNumber: 4,
          extractionMethod: 'ocr',
          status: 'failed',
          error: 'ocr_page_limit',
        },
      ],
      limitations: ['incomplete_page_coverage'],
    });
  });

  it('cancels a running subprocess with a recoverable result', async () => {
    const launcher = await testLauncher('while :; do :; done');
    const cancellation = new AbortController();
    const process = new SandboxedPdfExtractor(limits, launcher).extract(
      documentUploadPdf(['One']),
      cancellation.signal,
    );
    setTimeout(() => cancellation.abort(), 20);
    await expect(process).resolves.toMatchObject({
      ok: false,
      error: 'infrastructure_unavailable',
    });
  });

  it('reports an unresolved damaged text layer when OCR returns no text', async () => {
    const launcher = await testLauncher(`
case "$1" in
  version) printf 'pdfinfo version 1.2.3\\n' >&2 ;;
  inspect) printf 'Pages: 1\\n' ;;
  extract) printf 'parte legible \\357\\277\\275\\357\\277\\275\\357\\277\\275\\f' ;;
  ocr-version) printf 'tesseract 5.5.0\\n' ;;
  raster) printf 'P5\\n1 1 255\\n' ;;
esac`);
    await expect(
      new SandboxedPdfExtractor(limits, launcher).extract(
        documentUploadPdf(['One']),
      ),
    ).resolves.toMatchObject({
      ok: true,
      pages: [
        {
          pageNumber: 1,
          text: 'parte legible ���',
          status: 'partial',
          error: 'ocr_failed',
        },
      ],
      limitations: ['incomplete_page_coverage'],
    });
  });
});
