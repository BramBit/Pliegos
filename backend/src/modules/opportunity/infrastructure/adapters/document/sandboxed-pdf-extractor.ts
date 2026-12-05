import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import {
  PdfExtraction,
  PdfFailure,
  PdfInspection,
  PdfLimitation,
  PdfPage,
  PdfExtractor,
} from '../../../domain/ports/document-upload.port';

interface PdfLimits {
  readonly maxBytes: number;
  readonly maxPages: number;
  readonly timeoutMs: number;
  readonly processTimeoutMs: number;
  readonly ocrPageTimeoutMs: number;
  readonly ocrMaxPages: number;
  readonly memoryMb: number;
  readonly maxTextBytes: number;
}

type PdfCommand =
  | 'version'
  | 'inspect'
  | 'extract'
  | 'images'
  | 'raster'
  | 'ocr'
  | 'ocr-version';
type CommandResult =
  | {
      ok: true;
      stdout: Buffer;
      stderr: string;
      truncated: boolean;
      pageBreaks: number;
    }
  | { ok: false; error: PdfFailure };

const MAX_STREAM_BYTES = 8 * 1024 * 1024;
const MAX_STDERR_BYTES = 8192;
const FORM_FEED = 12;
const MAX_RASTER_BYTES = 2200 * 2200 + 1024;
const MAX_OCR_BYTES = 128 * 1024;

function cleanText(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
      char === '\n' || char === '\t' ? char : '',
    )
    .trim();
}

function normalizedWords(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function newOcrText(digital: string, recognized: string): string {
  if (!digital) return recognized;
  const wholeDigital = ' ' + normalizedWords(digital) + ' ';
  const wholeRecognized = normalizedWords(recognized);
  if (!wholeRecognized || wholeDigital.includes(' ' + wholeRecognized + ' '))
    return '';
  const digitalLines = digital
    .split('\n')
    .map(normalizedWords)
    .filter((line) => line.length >= 3)
    .slice(0, 64);
  return recognized
    .split('\n')
    .flatMap((line) => {
      const normalized = normalizedWords(line);
      if (!normalized || wholeDigital.includes(' ' + normalized + ' '))
        return [];
      // Compare whole words, then cut the matched span from the original OCR text.
      const searchable = ' ' + normalized + ' ';
      const match = digitalLines.find((candidate) =>
        searchable.includes(' ' + candidate + ' '),
      );
      if (!match) return [line];
      const words = [...line.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)];
      if (words.length !== normalized.split(' ').length) return [line];
      const offset = searchable.indexOf(' ' + match + ' ');
      const start = (searchable.slice(0, offset).match(/ /g) ?? []).length;
      const count = match.split(' ').length;
      const before = line.slice(0, words[start]?.index ?? 0).trimEnd();
      const after = line.slice(words[start + count]?.index ?? line.length);
      return [[before, after].filter(Boolean).join(' ')];
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

export class SandboxedPdfExtractor implements PdfExtractor {
  private version?: string;
  private ocrVersion?: string;

  constructor(
    private readonly limits: PdfLimits,
    private readonly launcher = '/usr/local/bin/pliegos-pdf-sandbox',
  ) {}

  async inspect(content: Uint8Array): Promise<PdfInspection> {
    const deadline = performance.now() + this.limits.timeoutMs;
    const inspection = await this.inspectBefore(content, deadline);
    if (!inspection.ok) return inspection;
    const validation = await this.readPages(
      content,
      deadline,
      inspection.pageCount,
      0,
    );
    return validation.ok
      ? inspection
      : { ...validation, version: inspection.version };
  }

  private async inspectBefore(
    content: Uint8Array,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<PdfInspection> {
    if (content.byteLength > this.limits.maxBytes) {
      return { ok: false, version: this.version ?? null, error: 'size_limit' };
    }
    const bytes = Buffer.from(
      content.buffer,
      content.byteOffset,
      content.byteLength,
    );
    const header = bytes.subarray(0, 12).toString('latin1');
    const trailer = bytes.subarray(-1024).toString('latin1');
    const xref = /startxref[ \t\r\n]+(\d+)[ \t\r\n]+%%EOF[ \t\r\n]*$/.exec(
      trailer,
    );
    const offset = Number(xref?.[1]);
    if (
      !/^%PDF-[12]\.\d[\r\n]/.test(header) ||
      !Number.isSafeInteger(offset) ||
      offset < 9 ||
      offset >= bytes.length ||
      !/^(xref\b|\d+\s+\d+\s+obj\b)/.test(
        bytes.subarray(offset, offset + 64).toString('latin1'),
      )
    ) {
      return {
        ok: false,
        version: this.version ?? null,
        error: 'malformed_pdf',
      };
    }

    if (!this.version) {
      const result = await this.run(
        'version',
        new Uint8Array(),
        deadline,
        0,
        signal,
      );
      if (!result.ok) return { ...result, version: null };
      const version = /^pdfinfo version ([\d.]+)\s*$/m.exec(result.stderr)?.[1];
      if (!version)
        return {
          ok: false,
          version: null,
          error: 'infrastructure_unavailable',
        };
      this.version = `poppler/${version}`;
    }

    const inspected = await this.run(
      'inspect',
      content,
      deadline,
      8192,
      signal,
    );
    if (!inspected.ok) return { ...inspected, version: this.version };
    const metadata = inspected.stdout.toString('utf8');
    const pageLines = [...metadata.matchAll(/^Pages:[ \t]+(\d+)[ \t]*$/gm)];
    const pageCount = Number(pageLines[0]?.[1]);
    if (
      pageLines.length !== 1 ||
      !Number.isSafeInteger(pageCount) ||
      pageCount < 1 ||
      inspected.truncated
    ) {
      return { ok: false, version: this.version, error: 'malformed_pdf' };
    }
    if (/^Encrypted:[ \t]+yes\b/m.test(metadata)) {
      return { ok: false, version: this.version, error: 'encrypted_pdf' };
    }
    if (pageCount > this.limits.maxPages) {
      return { ok: false, version: this.version, error: 'page_limit' };
    }
    return { ok: true, version: this.version, pageCount };
  }

  async extract(
    content: Uint8Array,
    signal?: AbortSignal,
  ): Promise<PdfExtraction> {
    const deadline = performance.now() + this.limits.processTimeoutMs;
    const inspection = await this.inspectBefore(content, deadline, signal);
    if (!inspection.ok) return inspection;

    const result = await this.readPages(
      content,
      deadline,
      inspection.pageCount,
      MAX_STREAM_BYTES,
      signal,
    );
    if (!result.ok) return { ...result, version: inspection.version };
    const digitalPages = result.stdout.toString('utf8').split('\f');
    const imageList = await this.run(
      'images',
      content,
      deadline,
      256 * 1024,
      signal,
    );
    // Avoid OCR for small icon rasters on pages with usable digital text.
    const imagePages = new Set<number>();
    if (imageList.ok && !imageList.truncated) {
      for (const image of imageList.stdout
        .toString('utf8')
        .matchAll(/^\s*(\d+)\s+\d+\s+image\s+(\d+)\s+(\d+)\s/gm)) {
        if (Number(image[2]) >= 64 && Number(image[3]) >= 32)
          imagePages.add(Number(image[1]));
      }
    }
    const inventoryError = !imageList.ok
      ? imageList.error
      : imageList.truncated
        ? 'extractor_resource_limit'
        : null;
    const limitations = new Set<PdfLimitation>();
    const pages: PdfPage[] = [];
    let ocrAttempted = 0;
    let textBytes = this.limits.maxTextBytes;
    for (const [index, raw] of digitalPages
      .slice(0, inspection.pageCount)
      .entries()) {
      if (signal?.aborted)
        return {
          ok: false,
          version: inspection.version,
          error: 'infrastructure_unavailable',
        };
      const pageNumber = index + 1;
      const digital = cleanText(raw);
      const unreliable = /[\uFFFD\uE000-\uF8FF]{3}/u.test(digital);
      let text = digital;
      let extractionMethod: PdfPage['extractionMethod'] = digital
        ? 'digital'
        : 'ocr';
      let error: PdfFailure | null = inventoryError;
      if (
        !normalizedWords(digital) ||
        unreliable ||
        imagePages.has(pageNumber)
      ) {
        const pageDeadline = Math.min(
          deadline,
          performance.now() + this.limits.ocrPageTimeoutMs,
        );
        if (ocrAttempted >= this.limits.ocrMaxPages) {
          error = 'ocr_page_limit';
        } else {
          ocrAttempted++;
          const ocr = await this.recognizePage(
            content,
            pageNumber,
            pageDeadline,
            signal,
          );
          if (ocr.ok) {
            error = null;
            const extra = newOcrText(
              unreliable ? '' : digital,
              cleanText(ocr.stdout.toString('utf8')),
            );
            if (extra) {
              extractionMethod = digital && !unreliable ? 'mixed' : 'ocr';
              text =
                extractionMethod === 'mixed' ? digital + '\n' + extra : extra;
            } else if (unreliable) {
              error = 'ocr_failed';
            }
          } else {
            error = ocr.error;
          }
        }
      }

      let status: PdfPage['status'] = error
        ? text
          ? 'partial'
          : 'failed'
        : text
          ? 'extracted'
          : 'no_text';
      const encoded = Buffer.from(text);
      if (encoded.length > textBytes) {
        text = new TextDecoder()
          .decode(encoded.subarray(0, textBytes), { stream: true })
          .trimEnd();
        textBytes = 0;
        status = text ? 'partial' : 'failed';
        error ??= 'extractor_resource_limit';
        limitations.add('text_truncated');
      } else {
        textBytes -= encoded.length;
      }
      if (status === 'partial' || status === 'failed')
        limitations.add('incomplete_page_coverage');
      pages.push({ pageNumber, text, extractionMethod, status, error });
    }
    if (signal?.aborted)
      return {
        ok: false,
        version: inspection.version,
        error: 'infrastructure_unavailable',
      };
    if (pages.every((page) => page.status === 'no_text'))
      limitations.add('no_text_layer');
    return {
      ...inspection,
      pages,
      limitations: [...limitations],
      version:
        ocrAttempted > 0 && this.ocrVersion
          ? inspection.version + ' + tesseract/' + this.ocrVersion + ':spa'
          : inspection.version,
    };
  }

  private async recognizePage(
    content: Uint8Array,
    pageNumber: number,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<CommandResult> {
    if (!this.ocrVersion) {
      const version = await this.run(
        'ocr-version',
        new Uint8Array(),
        deadline,
        2048,
        signal,
      );
      if (!version.ok) return version;
      this.ocrVersion = /^tesseract v?([\d.]+)/m.exec(
        version.stdout.toString('utf8'),
      )?.[1];
      if (!this.ocrVersion)
        return { ok: false, error: 'infrastructure_unavailable' };
    }
    const raster = await this.run(
      'raster',
      content,
      deadline,
      MAX_RASTER_BYTES,
      signal,
      pageNumber,
    );
    if (!raster.ok) return raster;
    if (raster.truncated || raster.stdout.subarray(0, 2).toString() !== 'P5') {
      return { ok: false, error: 'ocr_failed' };
    }
    const result = await this.run(
      'ocr',
      raster.stdout,
      deadline,
      MAX_OCR_BYTES,
      signal,
    );
    return result.ok && result.truncated
      ? { ok: false, error: 'extractor_resource_limit' }
      : result;
  }

  private async readPages(
    content: Uint8Array,
    deadline: number,
    pageCount: number,
    captureBytes: number,
    signal?: AbortSignal,
  ): Promise<CommandResult> {
    const result = await this.run(
      'extract',
      content,
      deadline,
      captureBytes,
      signal,
    );
    return result.ok && result.pageBreaks !== pageCount
      ? { ok: false, error: 'malformed_pdf' }
      : result;
  }

  private async run(
    command: PdfCommand,
    content: Uint8Array,
    deadline: number,
    captureBytes: number,
    abort?: AbortSignal,
    pageNumber?: number,
  ): Promise<CommandResult> {
    if (abort?.aborted)
      return { ok: false, error: 'infrastructure_unavailable' };
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) return { ok: false, error: 'extractor_timeout' };

    return new Promise((resolve) => {
      const child = spawn(
        this.launcher,
        [
          command,
          String(this.limits.memoryMb),
          String(remaining),
          ...(pageNumber === undefined ? [] : [String(pageNumber)]),
        ],
        {
          env: { LANG: 'C', LC_ALL: 'C', HOME: '/nonexistent' },
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let pageBreaks = 0;
      let failure: PdfFailure | undefined;
      const stop = (reason: PdfFailure) => {
        failure ??= reason;
        child.kill('SIGKILL');
      };
      const timer = setTimeout(() => stop('extractor_timeout'), remaining);
      const cancel = () => stop('infrastructure_unavailable');
      abort?.addEventListener('abort', cancel, { once: true });

      child.stdout.on('data', (chunk: Buffer) => {
        if (failure) return;
        const left = Math.max(0, captureBytes - stdoutBytes);
        if (left) stdout.push(chunk.subarray(0, left));
        stdoutBytes += chunk.length;
        const maxOutput =
          command === 'raster' ? MAX_RASTER_BYTES : MAX_STREAM_BYTES;
        if (stdoutBytes > maxOutput) {
          stop('extractor_resource_limit');
          return;
        }
        if (command === 'extract') {
          for (
            let index = chunk.indexOf(FORM_FEED);
            index !== -1;
            index = chunk.indexOf(FORM_FEED, index + 1)
          )
            pageBreaks++;
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (failure) return;
        stderrBytes += chunk.length;
        if (stderrBytes > MAX_STDERR_BYTES) stop('extractor_resource_limit');
        else stderr.push(chunk);
      });

      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED')
          stop('infrastructure_unavailable');
      });
      child.on('error', () => {
        failure ??= 'infrastructure_unavailable';
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        abort?.removeEventListener('abort', cancel);
        const diagnostics = Buffer.concat(stderr).toString('utf8');
        if (!failure) {
          if (signal === 'SIGXCPU' || signal === 'SIGALRM')
            failure = 'extractor_timeout';
          else if (
            signal ||
            /bad_alloc|out of memory|cannot allocate memory/i.test(diagnostics)
          )
            failure = 'extractor_resource_limit';
          else if (
            code === 70 ||
            code === 64 ||
            ((command === 'version' || command === 'ocr-version') && code !== 0)
          )
            failure = 'infrastructure_unavailable';
          else if (/incorrect password|encrypted file/i.test(diagnostics))
            failure = 'encrypted_pdf';
          else if (
            command === 'ocr' &&
            /error opening data file|failed loading language|could not initialize tesseract/i.test(
              diagnostics,
            )
          )
            failure = 'infrastructure_unavailable';
          else if (code !== 0 || /Syntax (?:Error|Warning)/i.test(diagnostics))
            failure =
              command === 'ocr' || command === 'raster'
                ? 'ocr_failed'
                : 'malformed_pdf';
        }
        resolve(
          failure
            ? { ok: false, error: failure }
            : {
                ok: true,
                stdout: Buffer.concat(stdout),
                stderr: diagnostics,
                truncated: stdoutBytes > captureBytes,
                pageBreaks,
              },
        );
      });
      child.stdin.end(content);
    });
  }
}
