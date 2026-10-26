import { prisma } from '../utils/prisma';
import { channelLabel, channelModelEntries, parseChannelModels } from './modelRouting';
import { imageAspectRatios, loadProviderImagePresets, type ImageAspectRatio } from './imageModelPresets';

export interface ImageToolModel {
  id: string; provider: string; model: string; name: string;
  textToImage: boolean; imageToImage: boolean; ratios: ImageAspectRatio[];
}

/** Every entry points directly to a configured supplier and upstream model. */
export async function loadImageToolModels(): Promise<{ models: ImageToolModel[]; defaultModel: string }> {
  const channels = await prisma.apiConfig.findMany({
    where: { isActive: true },
    select: { provider: true, displayName: true, isActive: true, models: true, capabilities: true, apiProtocol: true },
    orderBy: { createdAt: 'asc' },
  });
  const presets = await loadProviderImagePresets(channels.map(channel => ({ provider: channel.provider, models: parseChannelModels(channel.models) })));
  const models: ImageToolModel[] = [];
  for (const channel of channels) for (const entry of channelModelEntries(channel).filter(item => item.capability === 'image')) {
    models.push({ id: channel.provider + '|' + entry.upstreamModel, provider: channel.provider, model: entry.upstreamModel,
      name: entry.upstreamModel + ' · ' + channelLabel(channel), textToImage: entry.flags.textToImage, imageToImage: entry.flags.imageToImage,
      ratios: imageAspectRatios(channel.provider, entry.upstreamModel, presets.get(channel.provider) || {}),
    });
  }
  const site = await prisma.siteConfig.findMany({ where: { key: { in: ['default_provider', 'default_model'] } } });
  const values = Object.fromEntries(site.map(row => [row.key, row.value]));
  const configured = (values.default_provider || '') + '|' + (values.default_model || '');
  return { models, defaultModel: models.some(model => model.id === configured) ? configured : models.find(model => model.textToImage)?.id || models[0]?.id || '' };
}
