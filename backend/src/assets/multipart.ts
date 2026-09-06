import busboy from 'busboy';
import { Request } from 'express';
import { Transform } from 'node:stream';
import { HttpError } from '../utils/httpError';
import { AssetUpload } from './types';
import { MAX_ASSET_BYTES } from './storage';

/** Buffer at most one bounded file; validation happens before any filesystem write.
 * The total envelope cap also bounds discarded fields, headers, epilogues and chunked bodies.
 */
export function readAssetMultipart(req: Request): Promise<{ fields: Record<string, string>; file: AssetUpload }> {
  if (!req.is('multipart/form-data')) throw new HttpError(415, 'Use multipart/form-data with one file');
  const envelopeLimit = MAX_ASSET_BYTES + 64 * 1024;
  const length = req.headers['content-length'];
  if (length && (!/^\d+$/.test(length) || Number(length) > envelopeLimit)) throw new HttpError(413, 'Upload is too large');
  return new Promise((resolve, reject) => {
    let parser: ReturnType<typeof busboy>;
    try {
      parser = busboy({ headers: req.headers, limits: { fileSize: MAX_ASSET_BYTES + 1, files: 1, fields: 5, parts: 7, fieldSize: 4000, fieldNameSize: 80, headerPairs: 30 } });
    } catch { reject(new HttpError(400, 'Malformed multipart upload')); return; }
    const form: Record<string, string> = {};
    const chunks: Buffer[] = [];
    let file: AssetUpload | undefined;
    let failure: HttpError | undefined;
    let settled = false;
    let received = 0;
    let fileBytes = 0;
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > envelopeLimit) callback(new HttpError(413, 'Upload is too large'));
      else callback(null, chunk);
    } });
    const cleanup = () => {
      clearTimeout(timer);
      req.off('aborted', aborted); req.off('error', aborted);
      req.unpipe(meter); meter.unpipe(parser);
    };
    const fail = (error: HttpError) => {
      if (settled) return;
      settled = true; cleanup();
      parser.destroy(); meter.destroy(); req.resume(); chunks.length = 0;
      reject(error);
    };
    const aborted = () => fail(new HttpError(400, 'Upload interrupted'));
    const timer = setTimeout(() => fail(new HttpError(408, 'Upload timed out')), 30_000);
    timer.unref();
    req.once('aborted', aborted); req.once('error', aborted);
    meter.on('error', () => fail(new HttpError(413, 'Upload is too large')));
    parser.on('error', () => fail(new HttpError(400, 'Malformed multipart upload')));
    parser.on('field', (name, value, info) => {
      if (!['name', 'description', 'visibility', 'projectId', 'schemeId'].includes(name) || Object.prototype.hasOwnProperty.call(form, name) || info.nameTruncated || info.valueTruncated) failure = new HttpError(400, 'Invalid multipart fields');
      else form[name] = value;
    });
    parser.on('file', (name, stream, info) => {
      // Rejected/drained file streams can still error when the form is truncated.
      // Register before every early return so malformed input cannot crash Node.
      stream.on('error', aborted);
      if (name !== 'file' || file) { failure = new HttpError(400, 'Exactly one file is required'); stream.resume(); return; }
      file = { bytes: Buffer.alloc(0), mime: info.mimeType };
      stream.on('limit', () => { failure = new HttpError(413, 'File exceeds 5 MB'); });
      stream.on('data', (chunk: Buffer) => {
        fileBytes += chunk.length;
        if (fileBytes > MAX_ASSET_BYTES) failure = new HttpError(413, 'File exceeds 5 MB');
        if (!failure) chunks.push(chunk);
      });
    });
    parser.on('filesLimit', () => { failure = new HttpError(400, 'Exactly one file is required'); });
    parser.on('fieldsLimit', () => { failure = new HttpError(400, 'Too many multipart fields'); });
    parser.on('partsLimit', () => { failure = new HttpError(400, 'Too many multipart parts'); });
    parser.on('close', () => {
      if (settled) return;
      if (failure) { fail(failure); return; }
      if (!file || !fileBytes) { fail(new HttpError(400, 'A non-empty file is required')); return; }
      settled = true; cleanup(); meter.destroy();
      resolve({ fields: form, file: { bytes: Buffer.concat(chunks), mime: file.mime } });
    });
    req.pipe(meter).pipe(parser);
  });
}
