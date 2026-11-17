import { prisma } from '../../utils/prisma';
import { IMAGE_LIFECYCLE } from '../../services/imageLifecycle';
import { getUploadDirectory } from '../../services/imageStorage';
import {
  getProcessMemorySnapshot,
  getRetentionRuntimeStatus,
  measureDirectoryStats,
} from '../../services/mediaRetention';
import { getVideoUploadDirectory } from '../../services/videoStorage';

export async function getAdminStorageSummary() {
  const uploadDir = getUploadDirectory();
  const videoUploadDir = getVideoUploadDirectory();

  const [
    imageCount,
    completedCount,
    keptCount,
    unkeptActiveCount,
    videoCount,
    completedVideoCount,
    localVideoCount,
    imageDisk,
    videoDisk,
    retention,
  ] = await Promise.all([
    prisma.generatedImage.count(),
    prisma.generatedImage.count({ where: { status: 'completed' } }),
    prisma.generatedImage.count({
      where: { status: 'completed', OR: [{ lifecycle: IMAGE_LIFECYCLE.kept }, { keptAt: { not: null } }] },
    }),
    prisma.generatedImage.count({
      where: {
        status: 'completed',
        keptAt: null,
        lifecycle: IMAGE_LIFECYCLE.active,
        galleryGroupId: null,
        imageUrl: { not: '' },
      },
    }),
    prisma.generatedVideo.count(),
    prisma.generatedVideo.count({ where: { status: 'completed' } }),
    prisma.generatedVideo.count({ where: { videoUrl: { startsWith: '/videos/' } } }),
    measureDirectoryStats(uploadDir),
    measureDirectoryStats(videoUploadDir),
    getRetentionRuntimeStatus(),
  ]);

  return {
    uploadDir,
    imageCount,
    completedCount,
    keptCount,
    unkeptActiveCount,
    imageFileCount: imageDisk.fileCount,
    imageDiskBytes: imageDisk.totalBytes,
    videoUploadDir,
    videoCount,
    completedVideoCount,
    localVideoCount,
    videoFileCount: videoDisk.fileCount,
    videoDiskBytes: videoDisk.totalBytes,
    processMemory: getProcessMemorySnapshot(),
    retention,
  };
}
