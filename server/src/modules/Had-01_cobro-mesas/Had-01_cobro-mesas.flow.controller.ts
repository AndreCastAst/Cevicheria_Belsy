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
import { createFlowPayment, getFlowPaymentStatus } from '../../shared/services/flow.service';

const createQrSchema = z.object({
  orderItemIds: z.array(z.string()).min(1, 'Seleccione al menos un ítem a cobrar'),
  documentType: z.enum(['BOLETA', 'FACTURA']),
  customerDocument: z.string().optional(),
  customerName: z.string().optional(),
  isPartial: z.boolean().optional().default(false),
});

type PendingSnapshot = { itemIds: string[]; isPartial: boolean };

const FLOW_POLL_INTERVAL_MS = 20_000;
const FLOW_ORDER_TIMEOUT_SECONDS = 600; // 10 min para escanear y pagar el QR

function originBaseUrl(req: Request): string {
  return `${req.protocol}://${req.get('host')}`;
}

// ─── POST /api/payments/flow/qr/tables/:tableId ────────────────────────────────
export async function createFlowQrForTable(req: Request, res: Response): Promise<void> {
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

    const result = await createFlowQrPending(req, res, {
      activeOrders,
      tableId,
      orderId: null,
      isTakeaway: false,
      subject: `Mesa ${table.number} - Cevichería Belsy`,
    });
    if (!result.paymentId) return; // ya se respondió el error dentro de createFlowQrPending

    res.status(201).json(result);
  } catch (err) {
    console.error('[flow-qr-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── POST /api/payments/flow/qr/takeaway/:orderId ──────────────────────────────
export async function createFlowQrForTakeaway(req: Request, res: Response): Promise<void> {
  try {
    const orderId = req.params['orderId'] as string;
    const activeOrders = await fetchActiveTakeawayOrders();
    const order = activeOrders.find((o) => o.id === orderId);
    if (!order) {
      res.status(404).json({ error: 'Pedido para llevar no encontrado o ya cobrado' });
      return;
    }

    const result = await createFlowQrPending(req, res, {
      activeOrders: [order] as ActiveOrder[],
      tableId: null,
      orderId,
      isTakeaway: true,
      subject: `Pedido para llevar ${order.code ?? ''} - Cevichería Belsy`,
    });
    if (!result.paymentId) return;

    res.status(201).json(result);
  } catch (err) {
    console.error('[flow-qr-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── Lógica compartida de creación de orden Flow (mesa y takeaway) ─────────────
async function createFlowQrPending(
  req: Request,
  res: Response,
  ctx: {
    activeOrders: ActiveOrder[];
    tableId: number | null;
    orderId: string | null;
    isTakeaway: boolean;
    subject: string;
  },
): Promise<{ paymentId: string | null; checkoutUrl?: string; expiresAt?: Date }> {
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
      provider: 'FLOW',
      documentType,
      customerDocument: customerDocument ?? null,
      customerName: customerName ?? null,
      isTakeaway: ctx.isTakeaway,
      pendingItemIds: pendingSnapshot,
    },
  });

  try {
    const base = originBaseUrl(req);
    const { providerPaymentId, checkoutUrl, expiresAt } = await createFlowPayment({
      amount,
      commerceOrder: payment.id,
      subject: ctx.subject,
      urlConfirmation: `${base}/api/payments/flow/webhook`,
      // Flow redirige el navegador del pagador aquí vía POST (form con el token).
      // No puede apuntar directo al HTML estático: express.static solo sirve GET.
      urlReturn: `${base}/api/payments/flow/return`,
      timeoutSeconds: FLOW_ORDER_TIMEOUT_SECONDS,
    });
    await prisma.payment.update({ where: { id: payment.id }, data: { providerPaymentId, expiresAt } });
    return { paymentId: payment.id, checkoutUrl, expiresAt };
  } catch (err) {
    console.error('[flow-qr]', err);
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED' } });
    res.status(502).json({ error: 'No se pudo generar el link de pago con Flow. Intente nuevamente.' });
    return { paymentId: null };
  }
}

// ─── Confirmación idempotente (compartida por el webhook, el status endpoint y ─
// ─── el job de polling) — `verifiedAmount` viene siempre de una llamada propia ─
// ─── y autenticada a payment/getStatus, nunca del body del webhook de Flow ────
export async function confirmFlowPayment(
  localPaymentId: string,
  providerPaymentId: string,
  verifiedAmount: number,
): Promise<void> {
  const payment = await prisma.payment.findUnique({ where: { id: localPaymentId } });
  if (!payment || payment.provider !== 'FLOW' || payment.status !== 'PENDING') return;

  const owedAmount = Number(payment.amount);
  const diff = verifiedAmount - owedAmount; // > 0 = pagó de más, < 0 = pagó de menos

  if (diff < -0.01) {
    // Pagó de MENOS: el pago NO se registra (los ítems siguen pendientes). Se
    // guarda como REFUND_PENDING — requiere que el cajero confirme que devolvió
    // el dinero recibido antes de que la notificación desaparezca.
    console.warn('[flow] monto insuficiente recibido', { localPaymentId, verifiedAmount, owedAmount });
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'REFUND_PENDING', providerPaymentId, receivedAmount: verifiedAmount, changeAmount: 0 },
    });
    emitFlowStatus(payment.id, 'REFUND_PENDING');
    return;
  }

  // Pagó exacto o de MÁS: se registra igual que un pago en efectivo, con vuelto
  // si corresponde (mismo criterio que la modalidad Efectivo).
  const changeAmount = diff > 0.01 ? diff : 0;

  const activeOrders: ActiveOrder[] = payment.isTakeaway
    ? ((await fetchActiveTakeawayOrders()).filter((o) => o.id === payment.orderId) as ActiveOrder[])
    : await fetchActiveOrders(payment.tableId as number);

  if (activeOrders.length === 0) {
    // La mesa/pedido ya no tiene ítems activos (se liberó/canceló mientras se esperaba el pago)
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED', providerPaymentId } });
    emitFlowStatus(payment.id, 'CANCELLED');
    return;
  }

  const snapshot = (payment.pendingItemIds as unknown as PendingSnapshot | null) ?? { itemIds: [], isPartial: false };
  const unpaidItems = getUnpaidItems(activeOrders);
  const unpaidById = new Map(unpaidItems.map((item) => [item.id, item]));
  const selectedItems = snapshot.itemIds.map((id) => unpaidById.get(id)).filter(Boolean) as ActiveOrderItem[];

  if (selectedItems.length === 0) {
    // Los ítems ya fueron cobrados o liberados por otra vía mientras se esperaba la confirmación
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED', providerPaymentId } });
    emitFlowStatus(payment.id, 'CANCELLED');
    return;
  }

  const remainingBefore = calculateRemainingBalance(activeOrders);
  const amount = owedAmount;
  const isFullyPaid = Math.abs(amount - remainingBefore) < 0.001;
  const mode = snapshot.isPartial && !isFullyPaid ? 'PARTIAL' : 'FULL';

  let tableNumber: number | null = null;
  if (!payment.isTakeaway && payment.tableId !== null) {
    const table = await prisma.diningTable.findUnique({ where: { id: payment.tableId } });
    tableNumber = table?.number ?? null;
  }

  await prisma.payment.update({
    where: { id: payment.id },
    data: { providerPaymentId, receivedAmount: verifiedAmount, changeAmount },
  });

  await finalizeApprovedPayment({
    paymentId: payment.id,
    tableId: payment.tableId,
    isTakeaway: payment.isTakeaway,
    tableNumber,
    activeOrders,
    selectedItems,
    amount,
    receivedAmount: verifiedAmount,
    changeAmount,
    documentType: (payment.documentType as 'BOLETA' | 'FACTURA') ?? 'BOLETA',
    customerDocument: payment.customerDocument,
    customerName: payment.customerName,
    method: payment.method,
    mode,
    isFullyPaid,
    remainingBefore,
  });

  emitFlowStatus(payment.id, 'APPROVED');
}

// ─── Marca como no-pendiente (rechazado/cancelado) sin pasar por finalize ──────
async function rejectOrCancelFlowPayment(localPaymentId: string, status: 'REJECTED' | 'CANCELLED', providerPaymentId?: string): Promise<void> {
  const result = await prisma.payment.updateMany({
    where: { id: localPaymentId, provider: 'FLOW', status: 'PENDING' },
    data: { status, ...(providerPaymentId ? { providerPaymentId } : {}) },
  });
  if (result.count > 0) emitFlowStatus(localPaymentId, status);
}

// ─── Notificación en tiempo real (push instantáneo); el polling del frontend ──
// ─── sigue siendo la fuente de verdad, esto solo acelera la percepción ────────
function emitFlowStatus(paymentId: string, status: 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'REFUND_PENDING'): void {
  try {
    getIo().emit('payment:flow_status', { paymentId, status });
  } catch {
    // socket.io puede no estar inicializado en algunos contextos de test/arranque
  }
}

// ─── Consulta el estado real en Flow (payment/getStatus, autenticado con ──────
// ─── nuestro secretKey) y aplica el resultado — única fuente de verdad ────────
async function applyFlowRemoteStatus(localPaymentId: string, providerPaymentId: string, expiresAt: Date | null): Promise<void> {
  try {
    const { status, amount } = await getFlowPaymentStatus(providerPaymentId);
    if (status === 'APPROVED') {
      await confirmFlowPayment(localPaymentId, providerPaymentId, amount);
    } else if (status === 'REJECTED') {
      await rejectOrCancelFlowPayment(localPaymentId, 'REJECTED', providerPaymentId);
    } else if (status === 'CANCELLED') {
      await rejectOrCancelFlowPayment(localPaymentId, 'CANCELLED', providerPaymentId);
    } else if (expiresAt && expiresAt.getTime() < Date.now()) {
      // Flow sigue reportando pendiente pero ya venció localmente: no dejar colgado el checkout.
      await rejectOrCancelFlowPayment(localPaymentId, 'CANCELLED', providerPaymentId);
    }
  } catch (err) {
    console.error(`[flow-poll] error consultando estado de pago ${localPaymentId}`, err);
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

// ─── GET /api/payments/flow/status/:paymentId ──────────────────────────────────
// Polling del frontend + respaldo: si el webhook no llegó, re-consulta a Flow.
export async function getFlowPaymentStatusEndpoint(req: Request, res: Response): Promise<void> {
  try {
    const paymentId = req.params['paymentId'] as string;
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.provider !== 'FLOW') {
      res.status(404).json({ error: 'Pago con Flow no encontrado' });
      return;
    }

    if (payment.status === 'PENDING' && payment.providerPaymentId) {
      await applyFlowRemoteStatus(payment.id, payment.providerPaymentId, payment.expiresAt ?? null);
    }

    const result = await buildPaymentStatusPayload(paymentId);
    if (!result) {
      res.status(404).json({ error: 'Pago no encontrado' });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('[flow-status]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── POST /api/payments/flow/webhook (público, sin JWT) ───────────────────────
// Flow solo envía el token por form-urlencoded (sin firma). Nunca se confía en
// el body: siempre se vuelve a consultar payment/getStatus server-to-server.
export async function flowWebhook(req: Request, res: Response): Promise<void> {
  try {
    const token = (req.body as { token?: string } | undefined)?.token;

    await prisma.webhookLog.create({
      data: {
        provider: 'FLOW',
        headers: req.headers as object,
        payload: { token: token ?? null },
        signatureOk: true, // Flow no firma este webhook; la verificación real es el re-fetch a getStatus
      },
    });

    if (!token) {
      res.sendStatus(200);
      return;
    }

    const payment = await prisma.payment.findUnique({ where: { providerPaymentId: token } });
    if (!payment) {
      res.sendStatus(200); // puede ser de otra prueba/cuenta; no reintentar indefinidamente
      return;
    }

    await applyFlowRemoteStatus(payment.id, token, payment.expiresAt ?? null);

    res.sendStatus(200);
  } catch (err) {
    console.error('[flow-webhook]', err);
    res.sendStatus(200); // evitar reintentos agresivos de Flow ante errores propios
  }
}

// ─── POST|GET /api/payments/flow/return (público, sin JWT) ────────────────────
// Página a la que Flow redirige el navegador del PAGADOR (vía POST con el
// token) al terminar el checkout. No es la fuente de verdad del pago — eso lo
// resuelve el webhook + polling del lado del cajero — así que solo muestra un
// mensaje simple; no necesita sesión ni consultar nada.
export function flowReturnPage(_req: Request, res: Response): void {
  res.status(200).type('html').send(
    '<!doctype html><html lang="es"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Cevichería Belsy</title></head>' +
    '<body style="font-family:sans-serif;text-align:center;padding:48px 24px;">' +
    '<h2>¡Gracias!</h2>' +
    '<p>Tu pago está siendo confirmado. Puedes cerrar esta ventana y volver con el cajero.</p>' +
    '</body></html>',
  );
}

// ─── GET /api/payments/flow/refunds-pending ────────────────────────────────────
// Pagos con monto insuficiente recibidos por Flow, pendientes de que el cajero
// confirme que devolvió el dinero al cliente. Global: cualquier caja lo ve, y no
// desaparece hasta que alguien lo confirme (ver confirmFlowRefund).
export async function getFlowPendingRefunds(_req: Request, res: Response): Promise<void> {
  try {
    const pending = await prisma.payment.findMany({
      where: { provider: 'FLOW', status: 'REFUND_PENDING' },
      orderBy: { createdAt: 'asc' },
      include: {
        table: { select: { number: true } },
        order: { select: { code: true } },
      },
    });

    res.json(
      pending.map((p) => ({
        id: p.id,
        amountOwed: Number(p.amount),
        amountReceived: Number(p.receivedAmount),
        label: p.isTakeaway
          ? `Pedido para llevar ${p.order?.code ?? ''}`
          : `Mesa ${p.table?.number ?? '?'}`,
        createdAt: p.createdAt,
      })),
    );
  } catch (err) {
    console.error('[flow-refunds-pending]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── PATCH /api/payments/flow/refunds/:paymentId/confirm ──────────────────────
// El cajero confirma que ya devolvió al cliente el dinero recibido de menos.
// Cierra el Payment (nunca contó como cobro real) y deja auditoría de quién y
// cuándo lo confirmó.
export async function confirmFlowRefund(req: Request, res: Response): Promise<void> {
  try {
    const paymentId = req.params['paymentId'] as string;
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.provider !== 'FLOW' || payment.status !== 'REFUND_PENDING') {
      res.status(404).json({ error: 'No hay una devolución pendiente con ese id' });
      return;
    }

    await prisma.payment.update({
      where: { id: paymentId },
      data: {
        status: 'CANCELLED',
        refundConfirmedAt: new Date(),
        refundConfirmedById: req.user!.userId,
      },
    });

    emitFlowStatus(paymentId, 'CANCELLED');
    res.json({ ok: true });
  } catch (err) {
    console.error('[flow-confirm-refund]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── Respaldo por polling: por si el webhook no llega (server.ts lo arranca) ──
export function startFlowPollingJob(): void {
  setInterval(async () => {
    try {
      const pending = await prisma.payment.findMany({
        where: { provider: 'FLOW', status: 'PENDING', providerPaymentId: { not: null } },
      });
      for (const payment of pending) {
        await applyFlowRemoteStatus(payment.id, payment.providerPaymentId as string, payment.expiresAt ?? null);
      }
    } catch (err) {
      console.error('[flow-poll-job]', err);
    }
  }, FLOW_POLL_INTERVAL_MS);
}
