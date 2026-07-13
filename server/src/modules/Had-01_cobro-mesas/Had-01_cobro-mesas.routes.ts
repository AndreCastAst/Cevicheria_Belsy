import { Router } from 'express';
import {
  getPaymentTablesSummary,
  downloadReceipt,
  getTableBill,
  getTakeawayBill,
  getTakeawayOrderBill,
  processTablePayment,
  processTakeawayPayment,
  processTakeawayOrderPayment,
  releaseTable,
} from './Had-01_cobro-mesas.controller';
import {
  createMercadopagoPreferenceForTable,
  createMercadopagoPreferenceForTakeaway,
  createMercadopagoQrForTable,
  createMercadopagoQrForTakeaway,
  createMercadopagoYapeForTable,
  createMercadopagoYapeForTakeaway,
  getMercadopagoPaymentStatus,
  mercadopagoWebhook,
} from './Had-01_cobro-mesas.mercadopago.controller';
import { authenticate } from '../../shared/middlewares/authenticate';
import { authorize } from '../../shared/middlewares/authorize';

const router = Router();

// Cajero/Admin access only (authorize middleware already grants ADMIN universal access)
router.get('/summary', authenticate, authorize('ADMIN'), getPaymentTablesSummary);
router.get('/receipt/:paymentId', authenticate, authorize('ADMIN'), downloadReceipt);
router.get('/takeaway/bill', authenticate, authorize('ADMIN'), getTakeawayBill);
router.get('/takeaway/:orderId/bill', authenticate, authorize('ADMIN'), getTakeawayOrderBill);
router.get('/tables/:tableId/bill', authenticate, authorize('ADMIN'), getTableBill);
router.post('/tables/:tableId', authenticate, authorize('ADMIN'), processTablePayment);
router.patch('/tables/:tableId/release', authenticate, authorize('ADMIN'), releaseTable);
router.post('/takeaway', authenticate, authorize('ADMIN'), processTakeawayPayment);
router.post('/takeaway/:orderId', authenticate, authorize('ADMIN'), processTakeawayOrderPayment);

// ─── MercadoPago (Had-10): pasarela de pago real vía Checkout Pro ─────────────
router.post('/mercadopago/tables/:tableId', authenticate, authorize('ADMIN'), createMercadopagoPreferenceForTable);
router.post('/mercadopago/takeaway/:orderId', authenticate, authorize('ADMIN'), createMercadopagoPreferenceForTakeaway);
// ─── MercadoPago QR dinámico (Yape/Plin/banca móvil) ──────────────────────────
router.post('/mercadopago/qr/tables/:tableId', authenticate, authorize('ADMIN'), createMercadopagoQrForTable);
router.post('/mercadopago/qr/takeaway/:orderId', authenticate, authorize('ADMIN'), createMercadopagoQrForTakeaway);
// ─── MercadoPago Yape (teléfono + OTP): cobro inmediato sin QR/POS ────────────
router.post('/mercadopago/yape/tables/:tableId', authenticate, authorize('ADMIN'), createMercadopagoYapeForTable);
router.post('/mercadopago/yape/takeaway/:orderId', authenticate, authorize('ADMIN'), createMercadopagoYapeForTakeaway);
router.get('/mercadopago/status/:paymentId', authenticate, authorize('ADMIN'), getMercadopagoPaymentStatus);
// Único endpoint público del módulo: MercadoPago no envía JWT en sus notificaciones
router.post('/mercadopago/webhook', mercadopagoWebhook);

export default router;
