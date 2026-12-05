import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';

interface PdfImagePage {
  readonly bitmap: Buffer;
  readonly digital?: string;
}

function digitalText(text: string, y: number): string {
  const encoded = Buffer.from(text, 'latin1')
    .toString('latin1')
    .replace(
      /[^a-zA-Z0-9 ]/g,
      (character) =>
        '\\' + character.charCodeAt(0).toString(8).padStart(3, '0'),
    );
  return `BT /F1 12 Tf 20 ${y} Td (${encoded}) Tj ET`;
}

function bitmapImage(bitmap: Buffer): string {
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\n/.exec(
    bitmap.subarray(0, 100).toString('ascii'),
  );
  if (!header) throw Error('Expected raster fixture in PGM format');
  const pixels = bitmap.subarray(header[0].length);
  if (pixels.length !== Number(header[1]) * Number(header[2]))
    throw Error('Invalid raster fixture dimensions');
  const ascii = deflateSync(pixels).toString('hex');
  return `q 171 0 0 171 14 4 cm BI /W ${header[1]} /H ${header[2]} /CS /G /BPC 8 /F [/AHx /Fl] ID ${ascii}> EI Q`;
}

/** Deterministic PDF with digital pages, synthetic scans and an optional digital header over a scan. */
export function documentUploadPdf(
  pages: readonly (string | null | PdfImagePage)[],
  paddingBytes = 0,
): Buffer {
  const pageObjects = pages.map((text, index) => {
    const contents =
      text === null
        ? 'q 25 0 0 25 10 10 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID FF0000> EI Q'
        : typeof text === 'string'
          ? digitalText(text, 100)
          : bitmapImage(text.bitmap) +
            (text.digital ? '\n' + digitalText(text.digital, 180) : '');
    return [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(contents)} >>\nstream\n${contents}\nendstream`,
    ];
  });
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...pageObjects.flat(),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f \n'];
  for (const [index, object] of objects.entries()) {
    offsets.push(
      `${String(Buffer.byteLength(pdf)).padStart(10, '0')} 00000 n \n`,
    );
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const comment = '%' + ' '.repeat(78) + '\n';
  pdf += comment.repeat(Math.floor(paddingBytes / comment.length));
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n${offsets.join('')}`;
  pdf += `trailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}

/** Rasterize a synthetic digital page, then embed its pixels without any text objects. */
export function documentScanBitmap(text: string): Buffer {
  return execFileSync(
    '/usr/local/bin/pliegos-pdf-sandbox',
    ['raster', '256', '5000', '1'],
    {
      input: documentUploadPdf([text]),
      maxBuffer: 5 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
}
