import path from 'node:path';
import { HttpError } from '../utils/httpError';
import { prisma } from '../utils/prisma';
import { isValidVideoAccessToken, isValidVideoSourceAccessToken, isValidVideoSourceFilename } from './videoAccess';
import { getVideoUploadDirectory, resolveVideoStorageDirectory } from './videoStorage';

const completedFilename = /^[a-zA-Z0-9._-]{4,160}\.(?:mp4|mov|webm)$/i;
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

export async function resolveSignedVideoAsset(value: string): Promise<{ filename: string; filePath: string } | null> {
  const input = value.trim();
  if (!input.startsWith('/') && !/^https?:\/\//i.test(input)) return null;
  const relative = input.startsWith('/') && !input.startsWith('//');
  let url: URL;
  try {
    url = relative ? new URL(input, 'http://localhost') : new URL(input);
  } catch { return null; }
  if (url.username || url.password) return null;

  const match = /^\/(?:api\/)?videos\/(sources\/)?([^/]+)$/.exec(url.pathname);
  if (!match) return null;
  const localOrigin = relative || loopbackHosts.has(url.hostname)
    || Boolean(process.env.PUBLIC_APP_URL && url.origin === new URL(process.env.PUBLIC_APP_URL).origin);
  const tokens = url.searchParams.getAll('access_token');
  const token = tokens.length === 1 ? tokens[0] : '';
  // External providers can use the same URL layout. Only a verified app token can select a local file.
  if (/^[A-Za-z0-9_-]{43}$/.test(token)) {
    let filename: string;
    try { filename = decodeURIComponent(match[2]); }
    catch { throw new HttpError(400, '素材地址无效'); }
    if (match[1]) {
      if (isValidVideoSourceFilename(filename) && isValidVideoSourceAccessToken(filename, token)) {
        return { filename, filePath: path.join(getVideoUploadDirectory(), 'sources', filename) };
      }
    } else if (completedFilename.test(filename)) {
      const videoUrl = '/videos/' + filename;
      const video = await prisma.generatedVideo.findFirst({
        where: { videoUrl },
        select: { id: true, userId: true, storageDir: true, user: { select: { isActive: true } } },
      });
      if (video && video.user?.isActive !== false && isValidVideoAccessToken(video, token)) {
        const directory = await resolveVideoStorageDirectory(video.storageDir, videoUrl);
        return { filename, filePath: path.join(directory, filename) };
      }
    }
  }
  if (localOrigin) throw new HttpError(403, '素材访问凭据无效，请重新选择素材');
  return null;
}
