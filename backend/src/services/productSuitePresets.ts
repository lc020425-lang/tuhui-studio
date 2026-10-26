import path from 'path';
import { promises as fs } from 'fs';
import { randomUUID } from 'crypto';
import { HttpError } from '../utils/httpError';
import { getUploadDirectory } from './imageStorage';
import { normalizeVisionImage, ProductSuitePromptItem } from './visionPrompt';

export const PRODUCT_SUITE_PLATFORMS = [
  'taobao', 'jd', 'douyin', 'xiaohongshu', 'pinduoduo',
  'amazon', 'shopify', 'ebay', 'etsy', 'tiktok', 'shopee',
  'temu', 'shein', 'aliexpress', 'walmart', 'lazada',
] as const;

type ProductSuiteRegion = 'domestic' | 'overseas';

export interface ProductSuitePresetRecord {
  id: string;
  name: string;
  region: string;
  platform: string;
  referenceImages: string;
  templates: string;
  storageDir: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductSuitePreset {
  id: string;
  name: string;
  region: ProductSuiteRegion;
  platform: string;
  referenceImages: string[];
  templates: ProductSuitePromptItem[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductCategoryPresetRecord {
  id: string;
  name: string;
  templates: string;
  subcategories: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductSubcategoryPreset {
  id: string;
  name: string;
  templates: ProductSuitePromptItem[];
}

export interface ProductCategoryPreset {
  id: string;
  name: string;
  templates: ProductSuitePromptItem[];
  subcategories: ProductSubcategoryPreset[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const PRESET_PUBLIC_PREFIX = '/uploads/suite-presets/';
const PRESET_FOLDER = 'suite-presets';

function parseStringArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(item => typeof item === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

export function isProductSuitePromptItem(value: unknown): value is ProductSuitePromptItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return typeof item.scene === 'string'
    && item.scene.trim().length > 0 && item.scene.length <= 80
    && typeof item.goal === 'string'
    && item.goal.trim().length > 0 && item.goal.length <= 160
    && typeof item.prompt === 'string'
    && item.prompt.trim().length > 0 && item.prompt.length <= 4_000
    && typeof item.negativePrompt === 'string'
    && item.negativePrompt.trim().length > 0 && item.negativePrompt.length <= 2_000
    && ['1024x1024', '1792x1024', '1024x1792'].includes(String(item.size))
    && (item.imageType === undefined || item.imageType === 'main' || item.imageType === 'sub');
}

export function parseProductSuiteTemplates(value: string): ProductSuitePromptItem[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(isProductSuitePromptItem)
      ? parsed.map((item, index) => ({
        ...item,
        imageType: item.imageType === 'main' || item.imageType === 'sub'
          ? item.imageType
          : index === 0 ? 'main' : 'sub',
      }))
      : [];
  } catch {
    return [];
  }
}

export function isProductSubcategoryPreset(value: unknown): value is ProductSubcategoryPreset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const subcategory = value as Record<string, unknown>;
  return typeof subcategory.id === 'string'
    && /^[a-zA-Z0-9_-]{1,80}$/.test(subcategory.id)
    && typeof subcategory.name === 'string'
    && subcategory.name.trim().length > 0
    && subcategory.name.length <= 60
    && Array.isArray(subcategory.templates)
    && subcategory.templates.length >= 1
    && subcategory.templates.length <= 12
    && subcategory.templates.every(isProductSuitePromptItem);
}

export function parseProductSubcategoryPresets(value: string): ProductSubcategoryPreset[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length > 30 || !parsed.every(isProductSubcategoryPreset)) return [];
    const ids = new Set(parsed.map(item => item.id));
    const names = new Set(parsed.map(item => item.name.trim().toLowerCase()));
    if (ids.size !== parsed.length || names.size !== parsed.length) return [];
    return parsed.map(item => ({
      id: item.id,
      name: item.name.trim(),
      templates: item.templates.map((template, index) => ({
        ...template,
        imageType: template.imageType === 'main' || template.imageType === 'sub'
          ? template.imageType
          : index === 0 ? 'main' : 'sub',
      })),
    }));
  } catch {
    return [];
  }
}

export function serializeProductSuitePreset(record: ProductSuitePresetRecord): ProductSuitePreset {
  return {
    id: record.id,
    name: record.name,
    region: record.region === 'overseas' ? 'overseas' : 'domestic',
    platform: record.platform,
    referenceImages: parseStringArray(record.referenceImages),
    templates: parseProductSuiteTemplates(record.templates),
    isActive: record.isActive,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function serializeProductCategoryPreset(record: ProductCategoryPresetRecord): ProductCategoryPreset {
  return {
    id: record.id,
    name: record.name,
    templates: parseProductSuiteTemplates(record.templates),
    subcategories: parseProductSubcategoryPresets(record.subcategories),
    isActive: record.isActive,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function productCategoryTemplatesForSelection(
  category: ProductCategoryPreset,
  subcategoryId?: string,
): ProductSuitePromptItem[] {
  if (!subcategoryId) return category.templates;
  const subcategory = category.subcategories.find(item => item.id === subcategoryId);
  if (!subcategory) throw new HttpError(404, 'Product subcategory preset not found');
  return [...category.templates, ...subcategory.templates];
}

function presetDirectory(presetId: string, root = getUploadDirectory()): string {
  return path.join(root, PRESET_FOLDER, presetId);
}

function publicUrlToPath(presetId: string, publicUrl: string, root?: string): string | null {
  const prefix = `${PRESET_PUBLIC_PREFIX}${presetId}/`;
  if (!publicUrl.startsWith(prefix)) return null;
  const filename = publicUrl.slice(prefix.length);
  if (!/^[0-9a-f-]+\.jpg$/i.test(filename)) return null;
  return path.join(presetDirectory(presetId, root), filename);
}

export async function storeProductSuiteReferenceImages(
  presetId: string,
  inputs: string[],
  root?: string,
): Promise<{ urls: string[]; createdUrls: string[] }> {
  if (inputs.length < 1 || inputs.length > 4) {
    throw new HttpError(400, 'Reference images must contain 1 to 4 images');
  }

  const urls: string[] = [];
  const createdUrls: string[] = [];
  const directory = presetDirectory(presetId, root);
  await fs.mkdir(directory, { recursive: true });

  try {
    for (let index = 0; index < inputs.length; index += 1) {
      const input = inputs[index];
      if (input.startsWith(PRESET_PUBLIC_PREFIX)) {
        if (!publicUrlToPath(presetId, input, root)) {
          throw new HttpError(400, 'A reference image does not belong to this preset');
        }
        urls.push(input);
        continue;
      }

      const normalized = await normalizeVisionImage(input, `referenceImages[${index}]`);
      const filename = `${randomUUID()}.jpg`;
      const publicUrl = `${PRESET_PUBLIC_PREFIX}${presetId}/${filename}`;
      await fs.writeFile(path.join(directory, filename), Buffer.from(normalized.split(',', 2)[1], 'base64'));
      urls.push(publicUrl);
      createdUrls.push(publicUrl);
    }
    return { urls, createdUrls };
  } catch (error) {
    await removeProductSuiteReferenceImages(presetId, createdUrls, root);
    throw error;
  }
}

export async function readProductSuiteReferenceImages(
  presetId: string,
  urls: string[],
  root?: string,
): Promise<string[]> {
  return Promise.all(urls.map(async url => {
    const filePath = publicUrlToPath(presetId, url, root);
    if (!filePath) throw new HttpError(500, 'A stored preset reference image is invalid');
    try {
      const buffer = await fs.readFile(filePath);
      return `data:image/jpeg;base64,${buffer.toString('base64')}`;
    } catch {
      throw new HttpError(500, 'A preset reference image is missing');
    }
  }));
}

export async function removeProductSuiteReferenceImages(presetId: string, urls: string[], root?: string): Promise<void> {
  await Promise.all(urls.map(async url => {
    const filePath = publicUrlToPath(presetId, url, root);
    if (filePath) await fs.rm(filePath, { force: true });
  }));
}

export async function removeProductSuitePresetDirectory(presetId: string, root?: string): Promise<void> {
  await fs.rm(presetDirectory(presetId, root), { recursive: true, force: true });
}
