import { Router, Response } from 'express';
import { body, param } from 'express-validator';
import { AuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { prisma } from '../../utils/prisma';
import { asyncHandler } from '../../utils/asyncHandler';
import { getUploadDirectory, resolveImageStorageDirectory, storageDirectoryForRecord } from '../../services/imageStorage';
import { HttpError } from '../../utils/httpError';
import { randomUUID } from 'crypto';
import { generateProductSuiteTemplates, ProductSuitePromptItem } from '../../services/visionPrompt';
import { isProductSuitePromptItem, isProductSubcategoryPreset, PRODUCT_SUITE_PLATFORMS, readProductSuiteReferenceImages, removeProductSuitePresetDirectory, removeProductSuiteReferenceImages, serializeProductCategoryPreset, serializeProductSuitePreset, storeProductSuiteReferenceImages } from '../../services/productSuitePresets';

const PRODUCT_SUITE_REGIONS = ['domestic', 'overseas'];

const presetFieldsValidator = [
  body('name').isString().trim().isLength({ min: 1, max: 80 }).withMessage('name must contain 1 to 80 characters'),
  body('region').isIn(PRODUCT_SUITE_REGIONS).withMessage('region must be domestic or overseas'),
  body('platform').isIn(PRODUCT_SUITE_PLATFORMS).withMessage('platform is not supported'),
  body('isActive').isBoolean().withMessage('isActive must be a boolean'),
  body('referenceImages').isArray({ min: 1, max: 4 }).withMessage('referenceImages must contain 1 to 4 images'),
  body('referenceImages.*').isString().withMessage('each reference image must be a string'),
  body('templates').isArray({ max: 12 }).withMessage('templates must contain at most 12 items'),
  body('templates.*').custom(isProductSuitePromptItem).withMessage('a template item is invalid'),
];

const categoryPresetFieldsValidator = [
  body('name').isString().trim().isLength({ min: 1, max: 60 }).withMessage('name must contain 1 to 60 characters'),
  body('isActive').isBoolean().withMessage('isActive must be a boolean'),
  body('templates').isArray({ min: 1, max: 12 }).withMessage('templates must contain 1 to 12 items'),
  body('templates.*').custom(isProductSuitePromptItem).withMessage('a template item is invalid'),
  body('subcategories')
    .optional()
    .isArray({ max: 30 }).withMessage('subcategories must contain at most 30 items')
    .bail()
    .custom(value => {
      if (!(value as unknown[]).every(isProductSubcategoryPreset)) {
        throw new Error('a subcategory or its template item is invalid');
      }
      const subcategories = value as Array<{ id: string; name: string }>;
      const ids = new Set(subcategories.map(item => item.id));
      const names = new Set(subcategories.map(item => item.name.trim().toLowerCase()));
      if (ids.size !== subcategories.length || names.size !== subcategories.length) {
        throw new Error('subcategory ids and names must be unique within a category');
      }
      return true;
    }),
];

export function registerPresetRoutes(adminRouter: Router): void {
  adminRouter.get('/product-suite-presets', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    const presets = await prisma.productSuitePreset.findMany({ orderBy: { updatedAt: 'desc' } });
    res.json(presets.map(serializeProductSuitePreset));
  }));

  adminRouter.post(
    '/product-suite-presets',
    ...presetFieldsValidator,
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const id = randomUUID();
      const templates = req.body.templates as ProductSuitePromptItem[];
      try {
        const storageDirectory = getUploadDirectory();
        const stored = await storeProductSuiteReferenceImages(id, req.body.referenceImages as string[], storageDirectory);
        const preset = await prisma.productSuitePreset.create({
          data: {
            id,
            name: req.body.name,
            region: req.body.region,
            platform: req.body.platform,
            isActive: req.body.isActive,
            referenceImages: JSON.stringify(stored.urls),
            templates: JSON.stringify(templates),
            storageDir: storageDirectoryForRecord(storageDirectory),
          },
        });
        res.status(201).json(serializeProductSuitePreset(preset));
      } catch (error) {
        await removeProductSuitePresetDirectory(id, getUploadDirectory());
        throw error;
      }
    }),
  );

  adminRouter.put(
    '/product-suite-presets/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    ...presetFieldsValidator,
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const existing = await prisma.productSuitePreset.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new HttpError(404, 'Product suite preset not found');
      const previous = serializeProductSuitePreset(existing);
      const storageDirectory = await resolveImageStorageDirectory(existing.storageDir, previous.referenceImages);
      const stored = await storeProductSuiteReferenceImages(req.params.id, req.body.referenceImages as string[], storageDirectory);
      try {
        const preset = await prisma.productSuitePreset.update({
          where: { id: req.params.id },
          data: {
            name: req.body.name,
            region: req.body.region,
            platform: req.body.platform,
            isActive: req.body.isActive,
            referenceImages: JSON.stringify(stored.urls),
            templates: JSON.stringify(req.body.templates as ProductSuitePromptItem[]),
            storageDir: storageDirectoryForRecord(storageDirectory),
          },
        });
        const removed = previous.referenceImages.filter(url => !stored.urls.includes(url));
        await removeProductSuiteReferenceImages(req.params.id, removed, storageDirectory);
        res.json(serializeProductSuitePreset(preset));
      } catch (error) {
        await removeProductSuiteReferenceImages(req.params.id, stored.createdUrls, storageDirectory);
        throw error;
      }
    }),
  );

  adminRouter.post(
    '/product-suite-presets/:id/generate-templates',
    param('id').isUUID().withMessage('id must be a UUID'),
    body('count').optional().isInt({ min: 6, max: 12 }).withMessage('count must be an integer from 6 to 12').toInt(),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const existing = await prisma.productSuitePreset.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new HttpError(404, 'Product suite preset not found');
      const preset = serializeProductSuitePreset(existing);
      const storageDirectory = await resolveImageStorageDirectory(existing.storageDir, preset.referenceImages);
      const referenceImages = await readProductSuiteReferenceImages(preset.id, preset.referenceImages, storageDirectory);
      const templates = await generateProductSuiteTemplates({
        name: preset.name,
        platform: preset.platform,
        count: typeof req.body.count === 'number' ? req.body.count : 10,
        referenceImages,
      });
      const updated = await prisma.productSuitePreset.update({
        where: { id: preset.id },
        data: { templates: JSON.stringify(templates) },
      });
      res.json(serializeProductSuitePreset(updated));
    }),
  );

  adminRouter.delete(
    '/product-suite-presets/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const existing = await prisma.productSuitePreset.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new HttpError(404, 'Product suite preset not found');
      await prisma.productSuitePreset.delete({ where: { id: req.params.id } });
      const previous = serializeProductSuitePreset(existing);
      const storageDirectory = await resolveImageStorageDirectory(existing.storageDir, previous.referenceImages);
      await removeProductSuitePresetDirectory(req.params.id, storageDirectory);
      res.json({ success: true });
    }),
  );

  adminRouter.get('/product-suite-category-presets', asyncHandler<AuthRequest>(async (_req, res: Response) => {
    const presets = await prisma.productCategoryPreset.findMany({ orderBy: { updatedAt: 'desc' } });
    res.json(presets.map(serializeProductCategoryPreset));
  }));

  adminRouter.post(
    '/product-suite-category-presets',
    ...categoryPresetFieldsValidator,
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const name = (req.body.name as string).trim();
      const duplicate = await prisma.productCategoryPreset.findUnique({ where: { name } });
      if (duplicate) throw new HttpError(409, 'A category preset with this name already exists');
      const preset = await prisma.productCategoryPreset.create({
        data: {
          name,
          isActive: req.body.isActive,
          templates: JSON.stringify(req.body.templates as ProductSuitePromptItem[]),
          subcategories: JSON.stringify(req.body.subcategories || []),
        },
      });
      res.status(201).json(serializeProductCategoryPreset(preset));
    }),
  );

  adminRouter.put(
    '/product-suite-category-presets/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    ...categoryPresetFieldsValidator,
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const existing = await prisma.productCategoryPreset.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new HttpError(404, 'Product category preset not found');
      const name = (req.body.name as string).trim();
      const duplicate = await prisma.productCategoryPreset.findFirst({ where: { name, id: { not: existing.id } } });
      if (duplicate) throw new HttpError(409, 'A category preset with this name already exists');
      const preset = await prisma.productCategoryPreset.update({
        where: { id: existing.id },
        data: {
          name,
          isActive: req.body.isActive,
          templates: JSON.stringify(req.body.templates as ProductSuitePromptItem[]),
          subcategories: req.body.subcategories === undefined
            ? existing.subcategories
            : JSON.stringify(req.body.subcategories),
        },
      });
      res.json(serializeProductCategoryPreset(preset));
    }),
  );

  adminRouter.delete(
    '/product-suite-category-presets/:id',
    param('id').isUUID().withMessage('id must be a UUID'),
    handleValidationErrors,
    asyncHandler<AuthRequest>(async (req, res: Response) => {
      const existing = await prisma.productCategoryPreset.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new HttpError(404, 'Product category preset not found');
      await prisma.productCategoryPreset.delete({ where: { id: existing.id } });
      res.json({ success: true });
    }),
  );
}
