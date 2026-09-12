import { Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { getIo } from '../../shared/services/socket.service';
import {
  fetchActiveOrders,
  fetchActiveTakeawayOrders,
  getUnpaidItems,
  validateDocumentData,
  calculatePaidAmount,
  calculateRemainingBalance,
  finalizeApprovedPayment,
  ActiveOrder,
  ActiveOrderItem,
} from './Had-01_cobro-mesas.controller';
import {
  createTaypiPayment,
  getTaypiPaymentById,
  verifyTaypiWebhookSignature,
} from '../../shared/services/taypi.service';

const createQrSchema = z.object({
  orderItemIds: z.array(z.string()).min(1, 'Seleccione al menos un ítem a cobrar'),
  documentType: z.enum(['BOLETA', 'FACTURA']),
  customerDocument: z.string().optional(),
  customerName: z.string().optional(),
  isPartial: z.boolean().optional().default(false),
});

type PendingSnapshot = { itemIds: string[]; isPartial: boolean };

const TAYPI_POLL_INTERVAL_MS = 20_000;

// ─── POST /api/payments/taypi/qr/tables/:tableId ───────────────────────────────
export async function createTaypiQrForTable(req: Request, res: Response): Promise<void> {
  try {
    const tableId = parseInt(req.params['tableId'] as string, 10);
    if (isNaN(tableId)) {
      res.status(400).json({ error: 'ID de mesa inválido' });
      return;
    }

    const table = await prisma.diningTable.findUnique({ where: { id: tableId } });
    if (!table) {
      res.status(404).json({ error: 'Mesa no encontrada' });
      return;
    }

    const activeOrders = await fetchActiveOrders(tableId);
    if (activeOrders.length === 0) {
      res.status(404).json({ error: 'No hay pedidos activos en esta mesa' });
      return;
    }

    const result = await createTaypiQrPending(req, res, {
      activeOrders,
      tableId,
      orderId: null,
      isTakeaway: false,
      description: `Mesa ${table.number} - Cevichería Belsy`,
    });
    if (!result.paymentId) return; // ya se respondió el error dentro de createTaypiQrPending

    res.status(201).json(result);
  } catch (err) {
    console.error('[taypi-qr-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── POST /api/payments/taypi/qr/takeaway/:orderId ─────────────────────────────
export async function createTaypiQrForTakeaway(req: Request, res: Response): Promise<void> {
  try {
    const orderId = req.params['orderId'] as string;
    const activeOrders = await fetchActiveTakeawayOrders();
    const order = activeOrders.find((o) => o.id === orderId);
    if (!order) {
      res.status(404).json({ error: 'Pedido para llevar no encontrado o ya cobrado' });
      return;
    }

    const result = await createTaypiQrPending(req, res, {
      activeOrders: [order] as ActiveOrder[],
      tableId: null,
      orderId,
      isTakeaway: true,
      description: `Pedido para llevar ${order.code ?? ''} - Cevichería Belsy`,
    });
    if (!result.paymentId) return;

    res.status(201).json(result);
  } catch (err) {
    console.error('[taypi-qr-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── Lógica compartida de creación de QR dinámico (mesa y takeaway) ────────────
async function createTaypiQrPending(
  req: Request,
  res: Response,
  ctx: {
    activeOrders: ActiveOrder[];
    tableId: number | null;
    orderId: string | null;
    isTakeaway: boolean;
    description: string;
  },
): Promise<{ paymentId: string | null; qrImage?: string; expiresAt?: Date }> {
  const parsed = createQrSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    res.status(400).json({ error: firstIssue?.message ?? 'Datos de pago inválidos' });
    return { paymentId: null };
  }
  const { orderItemIds, documentType, customerDocument, customerName, isPartial } = parsed.data;

  const docError = validateDocumentData(documentType, customerDocument, customerName);
  if (docError) {
    res.status(400).json({ error: docError });
    return { paymentId: null };
  }

  const unpaidItems = getUnpaidItems(ctx.activeOrders);
  const unpaidById = new Map(unpaidItems.map((item) => [item.id, item]));
  const selectedItems = orderItemIds.map((id) => unpaidById.get(id)).filter(Boolean) as ActiveOrderItem[];

  if (selectedItems.length !== orderItemIds.length) {
    res.status(400).json({ error: 'Uno o más ítems seleccionados no están disponibles para cobro' });
    return { paymentId: null };
  }

  const amount = selectedItems.reduce((sum, item) => sum + Number(item.subtotal), 0);
  if (amount <= 0) {
    res.status(400).json({ error: 'Seleccione al menos un ítem con monto pendiente' });
    return { paymentId: null };
  }

  const pendingSnapshot: PendingSnapshot = { itemIds: orderItemIds, isPartial };

  const payment = await prisma.payment.create({
    data: {
      tableId: ctx.tableId,
      orderId: ctx.orderId,
      receivedById: req.user!.userId,
      amount,
      receivedAmount: amount,
      changeAmount: 0,
      method: 'QR',
      mode: 'FULL', // valor provisional; se recalcula en finalizeApprovedPayment al confirmarse
      status: 'PENDING',
      provider: 'TAYPI',
      documentType,
      customerDocument: customerDocument ?? null,
      customerName: customerName ?? null,
      isTakeaway: ctx.isTakeaway,
      pendingItemIds: pendingSnapshot,
    },
  });

  try {
    const { providerPaymentId, qrImage, expiresAt } = await createTaypiPayment({
      amount,
      reference: payment.id,
    });
    await prisma.payment.update({ where: { id: payment.id }, data: { providerPaymentId, expiresAt } });
    return { paymentId: payment.id, qrImage, expiresAt };
  } catch (err) {
    console.error('[taypi-qr]', err);
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED' } });
    res.status(502).json({ error: 'No se pudo generar el QR con TAYPI. Intente nuevamente.' });
    return { paymentId: null };
  }
}

// ─── Confirmación idempotente (compartida por el webhook y el job de polling) ─
// `verifiedAmount`: cuando viene de un webhook (fuente NO confiable), se exige
// que coincida con Payment.amount antes de finalizar. Cuando viene del job de
// polling (que consulta directamente la API de TAYPI con nuestra secret key),
// se omite — la fuente ya está autenticada del lado del servidor.
export async function confirmTaypiPayment(
  localPaymentId: string,
  providerPaymentId: string,
  verifiedAmount?: number,
): Promise<void> {
  const payment = await prisma.payment.findUnique({ where: { id: localPaymentId } });
  if (!payment || payment.provider !== 'TAYPI' || payment.status !== 'PENDING') return;

  if (verifiedAmount !== undefined && Math.abs(verifiedAmount - Number(payment.amount)) > 0.001) {
    console.error('[taypi] monto del webhook no coincide con la orden', { localPaymentId, verifiedAmount, expected: Number(payment.amount) });
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'REJECTED', providerPaymentId } });
    emitTaypiStatus(payment.id, 'REJECTED');
    return;
  }

  const activeOrders: ActiveOrder[] = payment.isTakeaway
    ? ((await fetchActiveTakeawayOrders()).filter((o) => o.id === payment.orderId) as ActiveOrder[])
    : await fetchActiveOrders(payment.tableId as number);

  if (activeOrders.length === 0) {
    // La mesa/pedido ya no tiene ítems activos (se liberó/canceló mientras se esperaba el pago)
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED', providerPaymentId } });
    emitTaypiStatus(payment.id, 'CANCELLED');
    return;
  }

  const snapshot = (payment.pendingItemIds as unknown as PendingSnapshot | null) ?? { itemIds: [], isPartial: false };
  const unpaidItems = getUnpaidItems(activeOrders);
  const unpaidById = new Map(unpaidItems.map((item) => [item.id, item]));
  const selectedItems = snapshot.itemIds.map((id) => unpaidById.get(id)).filter(Boolean) as ActiveOrderItem[];

  if (selectedItems.length === 0) {
    // Los ítems ya fueron cobrados o liberados por otra vía mientras se esperaba la confirmación
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED', providerPaymentId } });
    emitTaypiStatus(payment.id, 'CANCELLED');
    return;
  }

  const remainingBefore = calculateRemainingBalance(activeOrders);
  const amount = Number(payment.amount);
  const isFullyPaid = Math.abs(amount - remainingBefore) < 0.001;
  const mode = snapshot.isPartial && !isFullyPaid ? 'PARTIAL' : 'FULL';

  let tableNumber: number | null = null;
  if (!payment.isTakeaway && payment.tableId !== null) {
    const table = await prisma.diningTable.findUnique({ where: { id: payment.tableId } });
    tableNumber = table?.number ?? null;
  }

  await prisma.payment.update({ where: { id: payment.id }, data: { providerPaymentId } });

  await finalizeApprovedPayment({
    paymentId: payment.id,
    tableId: payment.tableId,
    isTakeaway: payment.isTakeaway,
    tableNumber,
    activeOrders,
    selectedItems,
    amount,
    receivedAmount: Number(payment.receivedAmount),
    changeAmount: Number(payment.changeAmount),
    documentType: (payment.documentType as 'BOLETA' | 'FACTURA') ?? 'BOLETA',
    customerDocument: payment.customerDocument,
    customerName: payment.customerName,
    method: payment.method,
    mode,
    isFullyPaid,
    remainingBefore,
  });

  emitTaypiStatus(payment.id, 'APPROVED');
}

// ─── Marca como no-pendiente (rechazado/cancelado) sin pasar por finalize ──────
async function rejectOrCancelTaypiPayment(localPaymentId: string, status: 'REJECTED' | 'CANCELLED', providerPaymentId?: string): Promise<void> {
  const result = await prisma.payment.updateMany({
    where: { id: localPaymentId, provider: 'TAYPI', status: 'PENDING' },
    data: { status, ...(providerPaymentId ? { providerPaymentId } : {}) },
  });
  if (result.count > 0) emitTaypiStatus(localPaymentId, status);
}

// ─── Notificación en tiempo real (push instantáneo); el polling del frontend ──
// ─── sigue siendo la fuente de verdad, esto solo acelera la percepción ────────
function emitTaypiStatus(paymentId: string, status: 'APPROVED' | 'REJECTED' | 'CANCELLED'): void {
  try {
    getIo().emit('payment:taypi_status', { paymentId, status });
  } catch {
    // socket.io puede no estar inicializado en algunos contextos de test/arranque
  }
}

// ─── Arma la respuesta de estado/resultado a partir de un Payment ya actualizado ─
async function buildPaymentStatusPayload(paymentId: string) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) return null;

  const activeOrders: ActiveOrder[] = payment.isTakeaway
    ? ((await fetchActiveTakeawayOrders()).filter((o) => o.id === payment.orderId) as ActiveOrder[])
    : await fetchActiveOrders(payment.tableId as number);

  const paidAmount = activeOrders.length > 0 ? calculatePaidAmount(activeOrders) : Number(payment.amount);
  const remainingBalance = activeOrders.length > 0 ? calculateRemainingBalance(activeOrders) : 0;
  const isFullyPaid = payment.status === 'APPROVED' && remainingBalance <= 0.001;

  return {
    payment: {
      id: payment.id,
      amount: Number(payment.amount),
      receivedAmount: Number(payment.receivedAmount),
      changeAmount: Number(payment.changeAmount),
      mode: payment.mode,
      method: payment.method,
      documentNumber: payment.documentNumber,
    },
    status: payment.status,
    isFullyPaid,
    paidAmount,
    remainingBalance,
    pdfPath: payment.pdfPath,
  };
}

// ─── GET /api/payments/taypi/status/:paymentId ─────────────────────────────────
// Polling del frontend + respaldo: si el webhook no llegó, re-consulta a TAYPI.
export async function getTaypiPaymentStatus(req: Request, res: Response): Promise<void> {
  try {
    const paymentId = req.params['paymentId'] as string;
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.provider !== 'TAYPI') {
      res.status(404).json({ error: 'Pago con TAYPI no encontrado' });
      return;
    }

    if (payment.status === 'PENDING' && payment.providerPaymentId) {
      await applyTaypiRemoteStatus(payment.id, payment.providerPaymentId, payment.expiresAt ?? null);
    }

    const result = await buildPaymentStatusPayload(paymentId);
    if (!result) {
      res.status(404).json({ error: 'Pago no encontrado' });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('[taypi-status]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── Consulta el estado real en TAYPI y aplica el resultado (sin validar monto: ─
// ─── la fuente es la propia API de TAYPI autenticada con nuestra secret key) ──
async function applyTaypiRemoteStatus(localPaymentId: string, providerPaymentId: string, expiresAt: Date | null): Promise<void> {
  try {
    const data = await getTaypiPaymentById(providerPaymentId);
    if (data.status === 'completed') {
      await confirmTaypiPayment(localPaymentId, providerPaymentId);
    } else if (data.status === 'failed' || data.status === 'rejected') {
      await rejectOrCancelTaypiPayment(localPaymentId, 'REJECTED', providerPaymentId);
    } else if (data.status === 'expired' || data.status === 'cancelled') {
      await rejectOrCancelTaypiPayment(localPaymentId, 'CANCELLED', providerPaymentId);
    } else if (expiresAt && expiresAt.getTime() < Date.now()) {
      // TAYPI sigue reportando pending pero ya venció localmente: no dejar colgado el checkout.
      await rejectOrCancelTaypiPayment(localPaymentId, 'CANCELLED', providerPaymentId);
    }
  } catch (err) {
    console.error(`[taypi-poll] error consultando estado de pago ${localPaymentId}`, err);
  }
}

// ─── POST /api/payments/taypi/webhook (público, sin JWT) ──────────────────────
export async function taypiWebhook(req: Request, res: Response): Promise<void> {
  try {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
    const signatureHeader = req.headers['taypi-signature'] as string | undefined;
    const timestampHeader = req.headers['taypi-timestamp'] as string | undefined;

    const signatureOk = verifyTaypiWebhookSignature(rawBody, timestampHeader, signatureHeader);
    const payload = (req.body ?? {}) as {
      payment_id?: string;
      status?: string;
      amount?: string;
      reference?: string;
      paid_at?: string;
    };

    // Log de auditoría SIEMPRE, firme o no, para poder investigar intentos falsos
    await prisma.webhookLog.create({
      data: {
        provider: 'TAYPI',
        headers: req.headers as object,
        payload: payload as object,
        signatureOk,
      },
    });

    if (!signatureOk) {
      res.status(401).json({ error: 'Firma inválida' });
      return;
    }

    if (!payload.payment_id) {
      res.sendStatus(200);
      return;
    }

    const payment = await prisma.payment.findUnique({ where: { providerPaymentId: payload.payment_id } });
    if (!payment) {
      // Puede pasar en pruebas cruzadas; responde 200 igual para que TAYPI no reintente indefinidamente
      res.status(200).json({ received: true, warning: 'payment no encontrado' });
      return;
    }

    await prisma.payment.update({ where: { id: payment.id }, data: { rawWebhookPayload: payload as object } });

    if (payload.status === 'completed') {
      await confirmTaypiPayment(payment.id, payload.payment_id, payload.amount !== undefined ? Number(payload.amount) : undefined);
    } else if (payload.status === 'failed' || payload.status === 'rejected') {
      await rejectOrCancelTaypiPayment(payment.id, 'REJECTED', payload.payment_id);
    } else if (payload.status === 'expired' || payload.status === 'cancelled') {
      await rejectOrCancelTaypiPayment(payment.id, 'CANCELLED', payload.payment_id);
    }

    res.sendStatus(200);
  } catch (err) {
    console.error('[taypi-webhook]', err);
    res.sendStatus(200); // evitar reintentos agresivos de TAYPI ante errores propios
  }
}

// ─── Respaldo por polling: por si el webhook no llega (server.ts lo arranca) ──
export function startTaypiPollingJob(): void {
  setInterval(async () => {
    try {
      const pending = await prisma.payment.findMany({
        where: { provider: 'TAYPI', status: 'PENDING', providerPaymentId: { not: null } },
      });
      for (const payment of pending) {
        await applyTaypiRemoteStatus(payment.id, payment.providerPaymentId as string, payment.expiresAt ?? null);
      }
    } catch (err) {
      console.error('[taypi-poll-job]', err);
    }
  }, TAYPI_POLL_INTERVAL_MS);
}
