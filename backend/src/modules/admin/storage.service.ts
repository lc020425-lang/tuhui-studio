import { prisma } from '../../utils/prisma';
import { getUploadDirectory } from '../../services/imageStorage';
import { getVideoUploadDirectory } from '../../services/videoStorage';

export async function getAdminStorageSummary() {
  const [imageCount, completedCount, videoCount, completedVideoCount, localVideoCount] = await Promise.all([
    prisma.generatedImage.count(),
    prisma.generatedImage.count({ where: { status: 'completed' } }),
    prisma.generatedVideo.count(),
    prisma.generatedVideo.count({ where: { status: 'completed' } }),
    prisma.generatedVideo.count({ where: { videoUrl: { startsWith: '/videos/' } } }),
  ]);
  return {
    uploadDir: getUploadDirectory(),
    imageCount,
    completedCount,
    videoUploadDir: getVideoUploadDirectory(),
    videoCount,
    completedVideoCount,
    localVideoCount,
  };
}
