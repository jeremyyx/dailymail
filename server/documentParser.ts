import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

// =========================================================================
// Pure-Node ZIP Entry Reader (Zero external deps — works on macOS & ARM64 Docker)
// =========================================================================
function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return entries;

  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;

  for (let i = 0; i < cdCount && pos + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = Math.min(buf.length, dataStart + compSize);
    if (dataStart >= dataEnd) continue;

    const rawSlice = buf.subarray(dataStart, dataEnd);
    try {
      if (method === 0) {
        entries.set(name, Buffer.from(rawSlice));
      } else if (method === 8) {
        entries.set(name, zlib.inflateRawSync(rawSlice));
      }
    } catch {
      // skip corrupt zip entry
    }
  }
  return entries;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

// =========================================================================
// Native .docx Parser (paragraphs + tables + headers)
// =========================================================================
export function parseDocxBuffer(buf: Buffer): string {
  const entries = readZipEntries(buf);
  const xmlFiles = [
    ...Array.from(entries.keys()).filter((k) => /^word\/header\d+\.xml$/i.test(k)).sort(),
    'word/document.xml',
    ...Array.from(entries.keys()).filter((k) => /^word\/footer\d+\.xml$/i.test(k)).sort(),
  ];

  const blocks: string[] = [];

  for (const file of xmlFiles) {
    const raw = entries.get(file);
    if (!raw) continue;
    const xml = raw.toString('utf8');

    // Convert tables into clean pipe-separated rows, paragraphs into lines
    const withTables = xml.replace(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g, (_, rowXml: string) => {
      const cells: string[] = [];
      const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(rowXml)) !== null) {
        const text = decodeXmlEntities(
          cm[1]
            .replace(/<w:tab\/>/g, ' ')
            .replace(/<w:br[^>]*\/>/g, ' ')
            .replace(/<[^>]+>/g, '')
        )
          .replace(/\s+/g, ' ')
          .trim();
        cells.push(text);
      }
      return cells.length > 0 ? `\n| ${cells.join(' | ')} |\n` : '';
    });

    const paragraphs = withTables
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '');

    const cleaned = decodeXmlEntities(paragraphs)
      .split('\n')
      .map((l) => l.replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');

    if (cleaned) blocks.push(cleaned);
  }

  return blocks.join('\n\n').slice(0, 24000);
}

// =========================================================================
// Native .xlsx Parser (multi-sheet Markdown table output)
// =========================================================================
function colLettersToIndex(col: string): number {
  let idx = 0;
  for (let i = 0; i < col.length; i++) {
    idx = idx * 26 + (col.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

export function parseXlsxBuffer(buf: Buffer): string {
  const entries = readZipEntries(buf);

  // 1. Parse shared strings table
  const sharedStrings: string[] = [];
  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m: RegExpExecArray | null;
    while ((m = siRe.exec(ssXml)) !== null) {
      const tMatches = Array.from(m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g));
      const text = decodeXmlEntities(tMatches.map((x) => x[1]).join(''));
      sharedStrings.push(text);
    }
  }

  // 2. Discover sheet names from xl/workbook.xml
  const sheetNames: string[] = [];
  const wbBuf = entries.get('xl/workbook.xml');
  if (wbBuf) {
    const wbXml = wbBuf.toString('utf8');
    for (const m of wbXml.matchAll(/<sheet\b[^>]*name="([^"]+)"/g)) {
      sheetNames.push(decodeXmlEntities(m[1]));
    }
  }

  // 3. Parse worksheets in order
  const sheetKeys = Array.from(entries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)/i)?.[1] || 0);
      const nb = Number(b.match(/sheet(\d+)/i)?.[1] || 0);
      return na - nb;
    });

  const sections: string[] = [];

  sheetKeys.slice(0, 6).forEach((key, sheetIdx) => {
    const raw = entries.get(key);
    if (!raw) return;
    const xml = raw.toString('utf8');
    const title = sheetNames[sheetIdx] || `Sheet ${sheetIdx + 1}`;
    const rows: string[][] = [];

    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(xml)) !== null && rows.length < 120) {
      const rowCells: string[] = [];
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(rm[1])) !== null) {
        const attrs = cm[1];
        const inner = cm[2];
        const refMatch = attrs.match(/\br="([A-Z]+)\d+"/i);
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const colIdx = refMatch ? colLettersToIndex(refMatch[1].toUpperCase()) : rowCells.length;
        const cType = typeMatch ? typeMatch[1] : '';

        let val = '';
        if (cType === 'inlineStr') {
          const tParts = Array.from(inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g));
          val = decodeXmlEntities(tParts.map((x) => x[1]).join(''));
        } else {
          const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
          if (vMatch) {
            const rawV = decodeXmlEntities(vMatch[1]);
            if (cType === 's') {
              val = sharedStrings[Number(rawV)] ?? rawV;
            } else if (cType === 'b') {
              val = rawV === '1' ? 'TRUE' : 'FALSE';
            } else {
              val = rawV;
            }
          }
        }
        val = val.replace(/\s+/g, ' ').trim();
        if (colIdx < 24) {
          while (rowCells.length < colIdx) rowCells.push('');
          rowCells[colIdx] = val;
        }
      }

      if (rowCells.some((c) => c.length > 0)) {
        rows.push(rowCells);
      }
    }

    if (rows.length > 0) {
      const maxCols = Math.min(16, Math.max(...rows.map((r) => r.length)));
      const normalized = rows.map((r) => {
        const padded = r.slice(0, maxCols);
        while (padded.length < maxCols) padded.push('');
        return `| ${padded.map((c) => c.replace(/\|/g, '/')).join(' | ')} |`;
      });
      const headerSep = `| ${Array(maxCols).fill('---').join(' | ')} |`;
      const mdTable =
        normalized.length >= 2
          ? [normalized[0], headerSep, ...normalized.slice(1)].join('\n')
          : normalized.join('\n');
      sections.push(`### ${title}\n${mdTable}`);
    }
  });

  return sections.join('\n\n').slice(0, 24000);
}

// =========================================================================
// Deep PDF Text + Scanned Page Image Extractor
// =========================================================================
export function extractPdfEmbeddedText(buf: Buffer): string {
  const chunks: string[] = [];

  const extractFromTextStream = (s: string) => {
    const cleanParens = (raw: string) =>
      raw
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '')
        .replace(/\\t/g, ' ')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\')
        .trim();

    for (const m of s.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
      const cleaned = cleanParens(m[1]);
      if (cleaned.length > 0) chunks.push(cleaned);
    }
    for (const m of s.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      const parts = Array.from(m[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)).map((p) => cleanParens(p[1]));
      const joined = parts.join('').trim();
      if (joined.length > 0) chunks.push(joined);
    }
    // Decode UTF-16BE hex strings <FEFF...> commonly used in CJK / Word-exported PDFs
    for (const m of s.matchAll(/<FEFF([0-9A-Fa-f]{4,})>/g)) {
      try {
        const hex = m[1];
        const b = Buffer.from(hex, 'hex');
        // Swap bytes for Node utf16le
        for (let i = 0; i + 1 < b.length; i += 2) {
          const tmp = b[i];
          b[i] = b[i + 1];
          b[i + 1] = tmp;
        }
        const decoded = b.toString('utf16le').trim();
        if (decoded.length > 0) chunks.push(decoded);
      } catch {
        // ignore
      }
    }
  };

  const rawLatin = buf.toString('latin1');
  extractFromTextStream(rawLatin);

  // Decompress FlateDecode PDF streams
  let idx = 0;
  let inflatedStreams = 0;
  while (idx < buf.length && inflatedStreams < 80) {
    const start = buf.indexOf('stream', idx, 'latin1');
    if (start === -1) break;
    let dataStart = start + 6;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a) dataStart += 1;
    const end = buf.indexOf('endstream', dataStart, 'latin1');
    if (end === -1) break;
    const slice = buf.subarray(dataStart, end);
    idx = end + 9;
    if (slice.length > 8 && slice.length < 2_500_000) {
      try {
        const inflated = zlib.inflateSync(slice).toString('latin1');
        extractFromTextStream(inflated);
        inflatedStreams++;
      } catch {
        // non-deflate stream (e.g. JPEG image)
      }
    }
  }

  return chunks.join(' ').replace(/\s+/g, ' ').trim().slice(0, 18000);
}

/**
 * Extract page images from a scanned PDF so Tiiny OCR / Vision can read image-only PDFs!
 * Strategy 1: If `pdftoppm` is installed, render up to 3 pages at 150 DPI PNG.
 * Strategy 2 (pure Node, works inside minimal Docker images): Carve embedded JPEG streams (FF D8 ... FF D9) directly from the PDF!
 */
export function extractScannedPdfImages(buf: Buffer, maxPages = 3): Array<{ mime: string; data: Buffer }> {
  // Strategy 1: pdftoppm (poppler-utils) if available
  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dailymail-pdf-'));
    const pdfPath = path.join(tmpDir, 'input.pdf');
    const outPrefix = path.join(tmpDir, 'page');
    fs.writeFileSync(pdfPath, buf);
    try {
      execFileSync('pdftoppm', ['-png', '-r', '150', '-f', '1', '-l', String(maxPages), pdfPath, outPrefix], {
        timeout: 12_000,
        stdio: 'ignore',
      });
      const files = fs
        .readdirSync(tmpDir)
        .filter((f) => f.endsWith('.png'))
        .sort()
        .slice(0, maxPages);
      const rendered = files.map((f) => ({ mime: 'image/png', data: fs.readFileSync(path.join(tmpDir, f)) }));
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (rendered.length > 0) return rendered;
    } catch {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }

  // Strategy 2: Pure-Node JPEG carving for scanned PDFs (/DCTDecode streams)
  const images: Array<{ mime: string; data: Buffer }> = [];
  let cursor = 0;
  while (cursor < buf.length && images.length < maxPages) {
    const soi = buf.indexOf(Buffer.from([0xff, 0xd8, 0xff]), cursor);
    if (soi === -1) break;
    const eoi = buf.indexOf(Buffer.from([0xff, 0xd9]), soi + 3);
    if (eoi === -1) break;
    const imgBuf = buf.subarray(soi, eoi + 2);
    cursor = eoi + 2;
    // Ignore tiny icons/thumbnails (< 8 KB) and huge blobs (> 8 MB)
    if (imgBuf.length >= 8 * 1024 && imgBuf.length <= 8 * 1024 * 1024) {
      images.push({ mime: 'image/jpeg', data: Buffer.from(imgBuf) });
    }
  }
  return images;
}

// =========================================================================
// Tiiny Native OCR Client (/v1/ocr + vault-ocr 127.0.0.1:5006 fallback)
// =========================================================================
export interface OcrResult {
  text: string;
  engine: string;
  lineCount: number;
}

function parseOcrPayload(data: unknown): { text: string; lineCount: number } {
  if (!data || typeof data !== 'object') return { text: '', lineCount: 0 };
  const obj = data as {
    text?: string;
    data?: Array<{
      text?: string;
      lines?: Array<{ text?: string; score?: number }>;
    }>;
  };
  if (Array.isArray(obj.data) && obj.data.length > 0) {
    const first = obj.data[0];
    if (typeof first.text === 'string' && first.text.trim()) {
      return { text: first.text.trim(), lineCount: first.lines?.length || first.text.split('\n').length };
    }
    if (Array.isArray(first.lines) && first.lines.length > 0) {
      const lines = first.lines
        .map((l) => String(l.text || '').trim())
        .filter(Boolean);
      return { text: lines.join('\n'), lineCount: lines.length };
    }
  }
  if (typeof obj.text === 'string') {
    return { text: obj.text.trim(), lineCount: obj.text.split('\n').length };
  }
  return { text: '', lineCount: 0 };
}

/**
 * Call Tiiny's native OCR engines in order:
 * 1. Explicit OCR_BASE_URL (or box-native vault-ocr at 127.0.0.1:5006 / host.docker.internal:5006)
 * 2. Tiiny Gateway `/v1/ocr` (PaddlePaddle/PP-OCRv6-Small or discovered OCR model)
 * Returns null cleanly if no dedicated OCR engine is reachable, so caller falls back to Local Vision LLM.
 */
export async function runTiinyOcr(
  imageBuf: Buffer,
  mimeType: string,
  gateway: { baseUrl: string; apiKey: string; ocrModel?: string }
): Promise<OcrResult | null> {
  const safeMime = mimeType.startsWith('image/') ? mimeType : 'image/png';
  const dataUri = `data:${safeMime};base64,${imageBuf.toString('base64')}`;

  // 1. Try Tiiny Gateway /v1/ocr (with discovered/configured OCR model)
  const ocrModel = gateway.ocrModel || process.env.TIINY_OCR_MODEL || 'PaddlePaddle/PP-OCRv6-Small';
  try {
    const res = await fetch(`${gateway.baseUrl.replace(/\/+$/, '')}/ocr?model=${encodeURIComponent(ocrModel)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(gateway.apiKey ? { Authorization: `Bearer ${gateway.apiKey}` } : {}),
      },
      body: JSON.stringify({
        input: dataUri,
        image: dataUri,
        response_format: 'json',
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (res.ok) {
      const payload = await res.json();
      const parsed = parseOcrPayload(payload);
      if (parsed.text) {
        return { text: parsed.text, engine: `tiiny-gateway:${ocrModel}`, lineCount: parsed.lineCount };
      }
    }
  } catch {
    // fall through to vault-ocr sidecar
  }

  // 2. Try box-native vault-ocr (PP-OCRv6-small ONNX CPU sidecar on port 5006)
  const sidecarCandidates = [
    process.env.OCR_BASE_URL,
    process.env.OCR_LOCAL_BASE_URL,
    'http://127.0.0.1:5006',
    'http://host.docker.internal:5006',
  ].filter((u): u is string => Boolean(u && u.trim()));

  for (const base of sidecarCandidates) {
    const endpoint = base.replace(/\/+$/, '').endsWith('/v1/ocr')
      ? base.replace(/\/+$/, '')
      : `${base.replace(/\/+$/, '')}/v1/ocr`;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUri }),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        const payload = (await res.json()) as { engine?: string };
        const parsed = parseOcrPayload(payload);
        if (parsed.text) {
          return {
            text: parsed.text,
            engine: payload.engine || 'vault-ocr:pp-ocrv6-small',
            lineCount: parsed.lineCount,
          };
        }
      }
    } catch {
      // try next candidate
    }
  }

  return null;
}

/**
 * Unified local attachment text extractor for PDF (text + scanned OCR), DOCX, XLSX, CSV/TXT, and Images (OCR).
 */
export async function extractAttachmentDocumentText(params: {
  storagePath: string;
  filename: string;
  contentType: string;
  gateway: { baseUrl: string; apiKey: string; ocrModel?: string };
}): Promise<{
  text: string;
  method: 'docx' | 'xlsx' | 'pdf-text' | 'pdf-ocr' | 'image-ocr' | 'plain-text' | 'vision-needed' | 'binary';
  ocrEngine?: string;
  scannedPages?: Array<{ mime: string; data: Buffer }>;
}> {
  const buf = fs.readFileSync(params.storagePath);
  const mime = (params.contentType || '').toLowerCase();
  const lower = params.filename.toLowerCase();

  // 1. Word (.docx)
  if (lower.endsWith('.docx') || mime.includes('wordprocessingml')) {
    const text = parseDocxBuffer(buf);
    return { text, method: text.length > 0 ? 'docx' : 'binary' };
  }

  // 2. Excel (.xlsx)
  if (lower.endsWith('.xlsx') || mime.includes('spreadsheetml')) {
    const text = parseXlsxBuffer(buf);
    return { text, method: text.length > 0 ? 'xlsx' : 'binary' };
  }

  // 3. Images -> Tiiny OCR first, fallback to Vision LLM
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(lower)) {
    const ocr = await runTiinyOcr(buf, mime, params.gateway);
    if (ocr && ocr.text.length >= 12) {
      return { text: ocr.text, method: 'image-ocr', ocrEngine: ocr.engine };
    }
    return { text: '', method: 'vision-needed' };
  }

  // 4. PDF -> Embedded text first; if scanned (< 60 chars), carve/render page images & run Tiiny OCR!
  if (mime.includes('pdf') || lower.endsWith('.pdf')) {
    const embedded = extractPdfEmbeddedText(buf);
    if (embedded.length >= 60) {
      return { text: embedded, method: 'pdf-text' };
    }
    const pageImages = extractScannedPdfImages(buf, 3);
    if (pageImages.length > 0) {
      const ocrPages: string[] = [];
      let engine = '';
      for (let i = 0; i < pageImages.length; i++) {
        const ocr = await runTiinyOcr(pageImages[i].data, pageImages[i].mime, params.gateway);
        if (ocr && ocr.text) {
          engine = ocr.engine;
          ocrPages.push(`--- Page ${i + 1} ---\n${ocr.text}`);
        }
      }
      if (ocrPages.length > 0) {
        return { text: ocrPages.join('\n\n'), method: 'pdf-ocr', ocrEngine: engine };
      }
      // No dedicated OCR engine reachable -> pass carved images to local Vision LLM!
      return { text: embedded, method: 'vision-needed', scannedPages: pageImages };
    }
    return { text: embedded, method: embedded.length > 0 ? 'pdf-text' : 'binary' };
  }

  // 5. Plain text / CSV / Markdown / JSON / ICS
  if (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('csv') ||
    /\.(txt|md|csv|json|ics|log|html?)$/i.test(lower)
  ) {
    return { text: buf.toString('utf8').slice(0, 20000), method: 'plain-text' };
  }

  return { text: '', method: 'binary' };
}
