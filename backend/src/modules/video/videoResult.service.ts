import { isIP } from 'node:net';
import type { GeneratedVideo } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { withDatabaseRetry, withSerializedDatabaseWrite } from '../../utils/databaseRetry';
import { logger } from '../../utils/logger';
import { isBlockedIpAddress } from '../../utils/safeRemoteUrl';
import { resolveGrokVideoAssetUrl } from '../../services/grokVideo';
import { getVideoStorage, getVideoUploadDirectory, videoStorageDirectoryForRecord } from '../../services/videoStorage';
import { failVideoGeneration, videoLeaseWhere, type VideoPollLease } from '../../services/videoGenerationLifecycle';

export function isPublicHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host
      || host === 'localhost'
      || host.endsWith('.localhost')
      || host.endsWith('.local')
      || host.endsWith('.internal')
    ) {
      return false;
    }
    if (isIP(host) && isBlockedIpAddress(host)) return false;
    return true;
  } catch {
    return false;
  }
}

function isPrivateHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function downloadableVideoUrl(remoteUrl: string, credentials?: { apiKey: string; baseUrl: string }): string {
  if (!credentials) return remoteUrl;
  return resolveGrokVideoAssetUrl(remoteUrl, credentials.baseUrl);
}

async function storeCompletedVideo(
  id: string,
  status: string,
  remoteUrl: string,
  credentials?: { apiKey: string; baseUrl: string; proxyUrl?: string | null },
): Promise<{
  videoUrl: string;
  storageDir?: string;
  storageRoot?: string;
}> {
  const downloadUrl = downloadableVideoUrl(remoteUrl, credentials);
  if (status !== 'completed' || !isPrivateHttpUrl(downloadUrl)) return { videoUrl: remoteUrl };
  const storageDirectory = getVideoUploadDirectory();
  try {
    const stored = await getVideoStorage(storageDirectory).save(id, downloadUrl, credentials ? {
      headers: { Authorization: `Bearer ${credentials.apiKey}` },
      trustedOrigin: credentials.baseUrl,
      allowPrivateHosts: true,
      ...(credentials.proxyUrl ? { proxyUrl: credentials.proxyUrl } : {}),
    } : undefined);
    return {
      videoUrl: stored.videoUrl,
      storageDir: videoStorageDirectoryForRecord(storageDirectory),
      storageRoot: storageDirectory,
    };
  } catch (error) {
    logger.warn(`Unable to store completed video ${id} locally; retaining remote URL: ${String(error)}`);
    return { videoUrl: isPublicHttpUrl(downloadUrl) ? downloadUrl : remoteUrl };
  }
}

export interface RemoteVideoResult {
  taskId: string;
  videoId: string;
  status: string;
  progress: number;
  videoUrl: string;
  error: string;
}

export async function persistRemoteVideoResult(
  video: GeneratedVideo,
  remote: RemoteVideoResult,
  credentials?: { apiKey: string; baseUrl: string; proxyUrl?: string | null },
  lease?: VideoPollLease,
): Promise<GeneratedVideo> {
  // A provider can report a terminal failure in an otherwise successful HTTP
  // response. It must use the same atomic transition/refund as request errors.
  if (remote.status === 'failed') {
    const durationMs = Math.max(0, Date.now() - video.createdAt.getTime());
    logger.warn(`Video generation failed [${video.provider}] id=${video.id} model=${video.model} duration=${durationMs}ms remoteError=${remote.error || 'none'}`);
    const failed = await failVideoGeneration(video.id, '视频供应商报告生成失败，请检查任务参数或联系管理员', {
      remoteTaskId: remote.taskId || video.remoteTaskId,
      remoteVideoId: remote.videoId || video.remoteVideoId,
      progress: remote.progress,
    }, { userId: video.userId, lease, definitive: true });
    if (failed) return failed;
    const current = await withDatabaseRetry('Read terminal video generation', () => prisma.generatedVideo.findUnique({ where: { id: video.id } }));
    if (!current) throw new HttpError(404, 'Not found');
    return current;
  }
  const remoteUrl = remote.videoUrl || video.videoUrl;
  const persisted = await withSerializedDatabaseWrite('Persist remote video result', async () => {
    // 数据库租约与epoch共同裁决跨进程结果，终态永不回退。
    const changed = await prisma.generatedVideo.updateMany({
      where: { id: video.id, userId: video.userId, status: { in: ['queued', 'in_progress'] }, ...(lease ? videoLeaseWhere(lease) : {}) },
      data: {
        acceptanceState: remote.status === 'completed' ? 'reconciled' : 'accepted',
        providerRequestId: remote.taskId || remote.videoId || video.providerRequestId,
        remoteTaskId: remote.taskId || video.remoteTaskId,
        remoteVideoId: remote.videoId || video.remoteVideoId,
        status: remote.status,
        progress: remote.progress,
        videoUrl: remoteUrl,
        error: remote.error ? '视频供应商返回状态警告，请稍后刷新' : null,
        completedAt: remote.status === 'completed' ? new Date() : null,
      },
    });
    const current = await prisma.generatedVideo.findUnique({ where: { id: video.id } });
    if (!current) throw new HttpError(404, 'Not found');
    return { video: current, changed: changed.count === 1 };
  });
  const persistedRemote = persisted.video;

  if (persistedRemote.status !== 'completed' || remote.status !== 'completed') return persistedRemote;
  if (persisted.changed) {
    const durationMs = Math.max(0, (persistedRemote.completedAt?.getTime() ?? Date.now()) - persistedRemote.createdAt.getTime());
    logger.info(`Video generation completed [${persistedRemote.provider}] id=${persistedRemote.id} model=${persistedRemote.model} duration=${durationMs}ms`);
  }
  if ((!persisted.changed && video.status !== 'completed') || persistedRemote.videoUrl.startsWith('/videos/')) return persistedRemote;

  if (lease) {
    const owned = await prisma.generatedVideo.updateMany({
      where: { id: video.id, ...videoLeaseWhere(lease), status: 'completed' },
      data: { pollLeaseUntil: new Date(Date.now() + 180_000) },
    });
    if (!owned.count) return persistedRemote;
  }
  const stored = await storeCompletedVideo(lease ? `${video.id}-${lease.pollEpoch}-${lease.pollOwner}` : video.id, remote.status, remoteUrl, credentials);
  if (!stored.storageDir || !stored.storageRoot) return persistedRemote;

  try {
    const saved = await withSerializedDatabaseWrite('Persist local video result', () => prisma.generatedVideo.update({
      where: { id: video.id, userId: video.userId, status: 'completed', user: { isActive: true }, ...(lease ? videoLeaseWhere(lease) : {}) },
      data: {
        videoUrl: stored.videoUrl,
        storageDir: stored.storageDir,
      },
    }));
    logger.info(`Video generation stored [${video.provider}] id=${video.id} path=${stored.videoUrl}`);
    return saved;
  } catch (error) {
    // 提交成功但回执丢失时不能删除已被记录引用的媒体；读库失败也先保留待对账。
    const current = await prisma.generatedVideo.findFirst({ where: { id: video.id, userId: video.userId } }).catch(() => undefined);
    if (current !== undefined && current?.videoUrl !== stored.videoUrl) await getVideoStorage(stored.storageRoot).remove(stored.videoUrl);
    logger.warn(`Unable to persist local video path for ${video.id}; retaining remote URL: ${String(error)}`);
    return current || persistedRemote;
  }
}
