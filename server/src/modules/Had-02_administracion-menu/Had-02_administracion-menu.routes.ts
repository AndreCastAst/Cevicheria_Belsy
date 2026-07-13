import { Router } from 'express';
import {
  getCategories,
  getAdminCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
  setMenuItemStock,
  uploadMenuItemImage,
  deleteMenuItemImage,
  getBusinessSettings,
  uploadPaymentQr,
} from './Had-02_administracion-menu.controller';
import {
  getRecipe,
  setRecipe,
  removeRecipeItem,
} from '../Had-05_control-almacen/Had-05_control-almacen.controller'; // Had-06 -NUEVOv7
import { authenticate } from '../../shared/middlewares/authenticate';
import { authorize } from '../../shared/middlewares/authorize';
import { uploadImage } from '../../shared/middlewares/upload';

const router = Router();

// ─── Mesero: lectura ─────────────────────────────────────────────────────────
router.get('/categories', authenticate, authorize('MESERO'), getCategories);

// ─── Admin: gestión de categorías ────────────────────────────────────────────
router.get('/admin/categories', authenticate, authorize('ADMIN'), getAdminCategories);
router.post('/admin/categories', authenticate, authorize('ADMIN'), createCategory);
router.patch('/admin/categories/:id', authenticate, authorize('ADMIN'), updateCategory);
router.delete('/admin/categories/:id', authenticate, authorize('ADMIN'), deleteCategory);

// ─── Admin: gestión de platos ─────────────────────────────────────────────────
router.post('/admin/items', authenticate, authorize('ADMIN'), createMenuItem);
router.patch('/admin/items/:id', authenticate, authorize('ADMIN'), updateMenuItem);
router.delete('/admin/items/:id', authenticate, authorize('ADMIN'), deleteMenuItem);
router.patch('/admin/items/:id/stock', authenticate, authorize('ADMIN'), setMenuItemStock);

// ─── Admin: imagen de plato ───────────────────────────────────────────────────
router.patch(
  '/admin/items/:id/image',
  authenticate,
  authorize('ADMIN'),
  uploadImage,
  uploadMenuItemImage,
);
router.delete('/admin/items/:id/image', authenticate, authorize('ADMIN'), deleteMenuItemImage);

// ─── Admin: QR de pago del negocio (Yape/Plin) ────────────────────────────────
router.get('/admin/settings/qr', authenticate, authorize('ADMIN'), getBusinessSettings);
router.patch(
  '/admin/settings/qr',
  authenticate,
  authorize('ADMIN'),
  uploadImage,
  uploadPaymentQr,
);

// ─── Admin: receta del plato (Had-06) ─────────────────────────────────────────
router.get('/admin/items/:id/recipe', authenticate, authorize('ADMIN'), getRecipe);
router.put('/admin/items/:id/recipe', authenticate, authorize('ADMIN'), setRecipe);
router.delete('/admin/items/:id/recipe/:supplyId', authenticate, authorize('ADMIN'), removeRecipeItem);

export default router;

// -EDITADOv2 -EDITADOv5 -NUEVOv7 (added recipe routes for Had-06)
