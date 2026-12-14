import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, type PDFObject } from 'pdf-lib';
import { unzipSync } from 'fflate';
import { XMLValidator, XMLParser } from 'fast-xml-parser';
import { AccessError } from '../../shared/errors.js';

export class UnsupportedPdfContentError extends Error {
  constructor() {
    super('PDFs with active actions, embedded files or dynamic forms are not supported.');
  }
}

const blockedPdfKeys = new Set([
  'AA',
  'JavaScript',
  'JS',
  'EmbeddedFiles',
  'EF',
  'RF',
  'AF',
  'XFA',
  'RichMediaContent',
  'RichMediaSettings',
]);
const blockedPdfTypes = new Set([
  'JavaScript',
  'Launch',
  'GoToR',
  'GoToE',
  'GoToDp',
  'SubmitForm',
  'ImportData',
  'Rendition',
  'Movie',
  'Sound',
  'RichMediaExecute',
  'EmbeddedFile',
  'FileAttachment',
  'RichMedia',
  'Screen',
  '3D',
  'PS',
]);

function checkPdfContent(pdf: PDFDocument) {
  const openAction = pdf.catalog.lookup(PDFName.of('OpenAction'));
  // Ordinary page destinations can be opened without executing a PDF action.
  if (openAction !== undefined && !(openAction instanceof PDFArray))
    throw new UnsupportedPdfContentError();
  const pending: PDFObject[] = pdf.context.enumerateIndirectObjects().map(([, value]) => value);
  while (pending.length) {
    const value = pending.pop();
    const dict = value instanceof PDFStream ? value.dict : value;
    if (dict instanceof PDFDict) {
      for (const [key, child] of dict.entries()) {
        const name = key.decodeText();
        const isType = name === 'S' || name === 'Type' || name === 'Subtype';
        const resolved = isType ? pdf.context.lookup(child) : undefined;
        if (
          blockedPdfKeys.has(name) ||
          (value instanceof PDFStream && name === 'F') ||
          (resolved instanceof PDFName && blockedPdfTypes.has(resolved.decodeText()))
        )
          throw new UnsupportedPdfContentError();
        pending.push(child);
      }
    } else if (dict instanceof PDFArray) {
      for (let i = 0; i < dict.size(); i++) pending.push(dict.get(i));
    }
  }
}

// Parse untrusted documents off the request thread with a time and heap budget.
let activeDocumentChecks = 0;
export function validateCertificateDocument(data: Buffer, mimeType: string): Promise<void> {
  if (activeDocumentChecks >= 4)
    return Promise.reject(new AccessError(503, 'Document validation is busy. Try again shortly.'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { data, mimeType },
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    });
    activeDocumentChecks++;
    let settled = false;
    const timer = setTimeout(() => finish(new Error('Document validation timed out.')), 5000);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      if (error) reject(error);
      else resolve();
    };
    worker.once('message', result =>
      finish(
        result === true
          ? undefined
          : result === 'unsupported-pdf-content'
            ? new UnsupportedPdfContentError()
            : new Error('Invalid document.'),
      ),
    );
    worker.once('error', error =>
      finish(error instanceof Error ? error : new Error(String(error))),
    );
    worker.once('exit', () => {
      activeDocumentChecks--;
      finish(new Error('Document validation failed.'));
    });
  });
}
async function validate(data: Buffer, mimeType: string) {
  if (mimeType === 'application/pdf') {
    if (
      !/^%PDF-1\.[0-7]|^%PDF-2\.0/.test(data.toString('ascii', 0, 8)) ||
      !/startxref\s+\d+\s+%%EOF\s*$/.test(data.subarray(-2048).toString('ascii'))
    )
      throw Error();
    const pdf = await PDFDocument.load(data, { throwOnInvalidObject: true, updateMetadata: false });
    if (pdf.isEncrypted || pdf.getPageCount() < 1 || pdf.getPageCount() > 1000) throw Error();
    checkPdfContent(pdf);
    pdf.getPages().forEach(page => {
      const size = page.getSize();
      if (!(size.width > 0 && size.height > 0)) throw Error();
    });
    return;
  }
  const required = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml'];
  let entries = 0,
    total = 0;
  const names = new Set<string>();
  const files = unzipSync(data, {
    filter: file => {
      total += file.originalSize;
      if (
        ++entries > 1000 ||
        total > 20 * 1024 * 1024 ||
        file.originalSize > 10 * 1024 * 1024 ||
        names.has(file.name) ||
        file.name.includes('..') ||
        file.name.startsWith('/')
      )
        throw Error();
      names.add(file.name);
      return required.includes(file.name);
    },
  });
  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    processEntities: false,
  });
  const parts = required.map(name => {
    if (!files[name]?.length || files[name].length > 10 * 1024 * 1024) throw Error();
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(files[name]);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw Error();
    return parser.parse(xml);
  });
  const overrides = parts[0]?.Types?.Override;
  const relationships = parts[1]?.Relationships?.Relationship;
  if (
    !(Array.isArray(overrides) ? overrides : [overrides]).some(
      item =>
        item?.['@_PartName'] === '/word/document.xml' &&
        item?.['@_ContentType'] ===
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    ) ||
    !(Array.isArray(relationships) ? relationships : [relationships]).some(
      item =>
        item?.['@_Type']?.endsWith('/officeDocument') &&
        item?.['@_Target']?.replace(/^\//, '') === 'word/document.xml',
    ) ||
    !parts[2]?.document ||
    !Object.hasOwn(parts[2].document, 'body')
  )
    throw Error();
}
if (!isMainThread) {
  validate(Buffer.from(workerData.data), workerData.mimeType).then(
    () => parentPort!.postMessage(true),
    error =>
      parentPort!.postMessage(
        error instanceof UnsupportedPdfContentError ? 'unsupported-pdf-content' : false,
      ),
  );
}
