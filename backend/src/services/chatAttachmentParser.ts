import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { HttpError } from '../utils/httpError';

export const ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;
export const ATTACHMENT_MAX_COUNT = 4;
export const ATTACHMENT_TEXT_LIMIT = 24000;
const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json' };
export interface ParsedAttachment { name: string; mimeType: string; kind: 'image' | 'document'; text: string; truncated: boolean; preview?: Buffer; }

// Untrusted document parsers run off the API thread, with a deadline and heap limit.
const DOCUMENT_WORKER = String.raw`const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const data = new Uint8Array(workerData.data);
  let text = '';
  if (workerData.extension === 'pdf') {
    const pdfjs = await import(workerData.pdfjs);
    const task = pdfjs.getDocument({
      data,
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      disableAutoFetch: true,
      maxImageSize: 0,
      stopAtErrors: true,
    });
    const doc = await task.promise;
    try {
      if (doc.numPages > 30) throw new Error('PDF 最多支持 30 页，请拆分后上传');
      const maxAccumulated = workerData.limit + 4096;
      for (let page = 1; page <= doc.numPages && text.length <= workerData.limit; page++) {
        const value = await (await doc.getPage(page)).getTextContent();
        for (const item of value.items) {
          if (typeof item.str !== 'string') continue;
          text += item.str + (item.hasEOL ? '\n' : ' ');
          if (text.length > maxAccumulated) break;
        }
        text += '\n';
      }
    } finally { await task.destroy(); }
  } else {
    const { Unzip, UnzipInflate, strFromU8 } = require(workerData.fflate);
    const MAX_DOCX_XML_BYTES = 4 * 1024 * 1024;
    const MAX_ZIP_ENTRIES = 500;
    let entryCount = 0;
    let foundDocument = false;
    let decodedBytes = 0;
    const chunks = [];
    const unzipper = new Unzip(file => {
      entryCount += 1;
      if (entryCount > MAX_ZIP_ENTRIES) throw new Error('DOCX 压缩包条目过多，请精简文档');
      if (file.name !== 'word/document.xml') return;
      if (foundDocument) throw new Error('DOCX 文档结构异常');
      foundDocument = true;
      if (file.originalSize > MAX_DOCX_XML_BYTES) throw new Error('DOCX 解压内容过大，请精简文档');
      file.ondata = (err, chunk) => {
        if (err) throw err;
        decodedBytes += chunk.byteLength;
        if (decodedBytes > MAX_DOCX_XML_BYTES) throw new Error('DOCX 解压内容过大，请精简文档');
        chunks.push(chunk);
      };
      file.start();
    });
    unzipper.register(UnzipInflate);
    unzipper.push(data, true);
    if (!foundDocument || !decodedBytes) throw new Error('这不是有效的 DOCX 文档');
    const merged = new Uint8Array(decodedBytes);
    let offset = 0;
    for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
    const xml = strFromU8(merged);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('不支持带自定义实体的文档');
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    text = (xml.match(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>|<w:tab\b[^>]*\/>|<\/w:p>/g) || []).map(part => {
      if (part === '</w:p>') return '\n';
      if (part.startsWith('<w:tab')) return '\t';
      return part.replace(/^<w:t(?:\s[^>]*)?>|<\/w:t>$/g, '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, value) => {
        if (!value.startsWith('#')) return entities[value] || '';
        const code = value[1] === 'x' ? parseInt(value.slice(2),16) : parseInt(value.slice(1),10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      });
    }).join('');
  }
  text = text.trim();
  if (!text) throw new Error('未提取到文字；扫描件请改为上传图片，或使用含文字的文档');
  parentPort.postMessage({ text: text.slice(0, workerData.limit), truncated: text.length > workerData.limit });
})().catch(error => parentPort.postMessage({ error: /password|encrypted/i.test(error.message) ? '不支持加密文档，请解密后上传' : error.message }));`;

function extractDocument(data: Buffer, extension: string): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(DOCUMENT_WORKER, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 }, workerData: { data, extension, limit: ATTACHMENT_TEXT_LIMIT, pdfjs: pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href, fflate: require.resolve('fflate') } });
    const timer = setTimeout(() => { void worker.terminate(); reject(new HttpError(400, '文档解析超时，请缩小文件后重试')); }, 12000);
    worker.once('message', result => { clearTimeout(timer); void worker.terminate(); if (result.error) reject(new HttpError(400, String(result.error).slice(0, 180))); else resolve(result); });
    worker.once('error', () => { clearTimeout(timer); reject(new HttpError(400, '文档解析失败，请检查格式或缩小文件')); });
    worker.once('exit', code => { clearTimeout(timer); if (code !== 0) reject(new HttpError(400, '文档解析中断，请缩小文件后重试')); });
  });
}

export async function parseChatAttachment(data: Buffer, rawName: string): Promise<ParsedAttachment> {
  if (!Buffer.isBuffer(data) || !data.length) throw new HttpError(400, '请选择非空文件');
  if (data.length > ATTACHMENT_MAX_BYTES) throw new HttpError(413, '单个附件不能超过 8 MB');
  const name = rawName.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180);
  const extension = name.split('.').pop()!.toLowerCase();
  const mimeType = TYPES[extension];
  if (!name || !mimeType) throw new HttpError(400, '支持 JPG、PNG、WebP、PDF、DOCX、TXT、MD、CSV、JSON');
  if (mimeType.startsWith('image/')) {
    try {
      const image = sharp(data, { limitInputPixels: 40000000, animated: false });
      const metadata = await image.metadata();
      if (metadata.format !== (extension === 'jpg' ? 'jpeg' : extension) || (metadata.pages || 1) > 1) throw new Error('format');
      const preview = await image.rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
      return { name, mimeType, kind: 'image', text: '', truncated: false, preview };
    } catch { throw new HttpError(400, '图片损坏、格式不符或超过 4000 万像素，请重新导出'); }
  }
  let extracted: { text: string; truncated: boolean };
  if (extension === 'pdf' || extension === 'docx') {
    if (extension === 'pdf' ? data.subarray(0,5).toString() !== '%PDF-' : data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) throw new HttpError(400, '文件内容与扩展名不一致');
    extracted = await extractDocument(data, extension);
  } else {
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data).trim(); } catch { throw new HttpError(400, '文本附件请使用 UTF-8 编码'); }
    if (!text || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new HttpError(400, '附件不是可读取的文本文件');
    if (extension === 'json') { try { JSON.parse(text); } catch { throw new HttpError(400, 'JSON 格式不正确'); } }
    extracted = { text: text.slice(0, ATTACHMENT_TEXT_LIMIT), truncated: text.length > ATTACHMENT_TEXT_LIMIT };
  }
  return { name, mimeType, kind: 'document', ...extracted };
}
