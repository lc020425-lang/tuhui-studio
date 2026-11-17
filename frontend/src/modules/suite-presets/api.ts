import { apiClient as api } from '../../core/http/client';
import type { ProductSuitePlatform, ProductSuitePromptItem } from '../prompt/api';

type ProductSuiteRegion = 'domestic' | 'overseas';

export interface ProductSuitePreset {
  id: string;
  name: string;
  region: ProductSuiteRegion;
  platform: ProductSuitePlatform;
  referenceImages: string[];
  templates: ProductSuitePromptItem[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductSuitePresetPayload {
  name: string;
  region: ProductSuiteRegion;
  platform: ProductSuitePlatform;
  referenceImages: string[];
  templates: ProductSuitePromptItem[];
  isActive: boolean;
}

export interface ProductCategoryPreset {
  id: string;
  name: string;
  templates: ProductSuitePromptItem[];
  subcategories: ProductSubcategoryPreset[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductSubcategoryPreset {
  id: string;
  name: string;
  templates: ProductSuitePromptItem[];
}

export interface ProductCategoryPresetPayload {
  name: string;
  templates: ProductSuitePromptItem[];
  subcategories: ProductSubcategoryPreset[];
  isActive: boolean;
}

export const getProductSuitePresets = () =>
  api.get<ProductSuitePreset[]>('/admin/product-suite-presets').then(r => r.data);

export const createProductSuitePreset = (data: ProductSuitePresetPayload) =>
  api.post<ProductSuitePreset>('/admin/product-suite-presets', data, { timeout: 120_000 }).then(r => r.data);

export const updateProductSuitePreset = (id: string, data: ProductSuitePresetPayload) =>
  api.put<ProductSuitePreset>(`/admin/product-suite-presets/${id}`, data, { timeout: 120_000 }).then(r => r.data);

export const deleteProductSuitePreset = (id: string) =>
  api.delete(`/admin/product-suite-presets/${id}`).then(r => r.data);

export const generateProductSuitePresetTemplates = (id: string, count = 10) =>
  api.post<ProductSuitePreset>(`/admin/product-suite-presets/${id}/generate-templates`, { count }, { timeout: 120_000 }).then(r => r.data);

export const getProductCategoryPresets = () =>
  api.get<ProductCategoryPreset[]>('/admin/product-suite-category-presets').then(r => r.data);

export const createProductCategoryPreset = (data: ProductCategoryPresetPayload) =>
  api.post<ProductCategoryPreset>('/admin/product-suite-category-presets', data).then(r => r.data);

export const updateProductCategoryPreset = (id: string, data: ProductCategoryPresetPayload) =>
  api.put<ProductCategoryPreset>(`/admin/product-suite-category-presets/${id}`, data).then(r => r.data);

export const deleteProductCategoryPreset = (id: string) =>
  api.delete(`/admin/product-suite-category-presets/${id}`).then(r => r.data);

export const getPublicProductSuitePresets = () =>
  api.get<ProductSuitePreset[]>('/prompt/product-suite/presets').then(r => r.data);

export const getPublicProductCategoryPresets = () =>
  api.get<ProductCategoryPreset[]>('/prompt/product-suite/category-presets').then(r => r.data);
