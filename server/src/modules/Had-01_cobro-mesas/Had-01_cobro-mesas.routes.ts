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
import {
  createTaypiQrForTable,
  createTaypiQrForTakeaway,
  getTaypiPaymentStatus,
  taypiWebhook,
} from './Had-01_cobro-mesas.taypi.controller';
import {
  createFlowQrForTable,
  createFlowQrForTakeaway,
  getFlowPaymentStatusEndpoint,
  flowWebhook,
  flowReturnPage,
  getFlowPendingRefunds,
  confirmFlowRefund,
} from './Had-01_cobro-mesas.flow.controller';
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

// ─── TAYPI: QR dinámico interoperable (Yape/Plin) con monto fijo + webhook ────
router.post('/taypi/qr/tables/:tableId', authenticate, authorize('ADMIN'), createTaypiQrForTable);
router.post('/taypi/qr/takeaway/:orderId', authenticate, authorize('ADMIN'), createTaypiQrForTakeaway);
router.get('/taypi/status/:paymentId', authenticate, authorize('ADMIN'), getTaypiPaymentStatus);
// Único endpoint público del módulo TAYPI: la pasarela no envía JWT en sus notificaciones
router.post('/taypi/webhook', taypiWebhook);

// ─── Flow (flow.cl / Flow Perú): proveedor ACTIVO del botón "QR (Yape/Plin)" ──
// Redirige a una página hospedada por Flow con el QR (no hay imagen embebida).
router.post('/flow/qr/tables/:tableId', authenticate, authorize('ADMIN'), createFlowQrForTable);
router.post('/flow/qr/takeaway/:orderId', authenticate, authorize('ADMIN'), createFlowQrForTakeaway);
router.get('/flow/status/:paymentId', authenticate, authorize('ADMIN'), getFlowPaymentStatusEndpoint);
// ─── Flow: pagos con monto insuficiente pendientes de devolución manual ───────
router.get('/flow/refunds-pending', authenticate, authorize('ADMIN'), getFlowPendingRefunds);
router.patch('/flow/refunds/:paymentId/confirm', authenticate, authorize('ADMIN'), confirmFlowRefund);
// Único endpoint público del módulo Flow: la pasarela no envía JWT en sus notificaciones
router.post('/flow/webhook', flowWebhook);
// Página de retorno del pagador (Flow redirige aquí vía POST) — pública, sin JWT
router.post('/flow/return', flowReturnPage);
router.get('/flow/return', flowReturnPage);

export default router;
