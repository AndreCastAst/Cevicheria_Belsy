import { Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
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
  createMercadopagoPreference,
  createDynamicQrOrder,
  createYapeToken,
  createYapePayment,
  getMercadopagoPaymentById,
  findMercadopagoPaymentByExternalReference,
} from '../../shared/services/mercadopago.service';

const createPreferenceSchema = z.object({
  orderItemIds: z.array(z.string()).min(1, 'Seleccione al menos un ítem a cobrar'),
  documentType: z.enum(['BOLETA', 'FACTURA']),
  customerDocument: z.string().optional(),
  customerName: z.string().optional(),
  isPartial: z.boolean().optional().default(false),
});

const createYapePaymentSchema = createPreferenceSchema.extend({
  phoneNumber: z.string().min(9, 'Ingrese un número de celular Yape válido'),
  otp: z.string().min(6, 'Ingrese el código de aprobación de 6 dígitos de Yape'),
  deviceId: z.string().optional(),
});

type PendingSnapshot = { itemIds: string[]; isPartial: boolean };

function originBaseUrl(req: Request): string {
  return `${req.protocol}://${req.get('host')}`;
}

// ─── POST /api/payments/mercadopago/tables/:tableId ───────────────────────────
export async function createMercadopagoPreferenceForTable(req: Request, res: Response): Promise<void> {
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

    const { paymentId, initPoint } = await createMercadopagoPending(req, res, {
      activeOrders,
      tableId,
      orderId: null,
      isTakeaway: false,
      description: `Mesa ${table.number} - Cevichería Belsy`,
    });
    if (!paymentId) return; // ya se respondió el error dentro de createMercadopagoPending

    res.status(201).json({ paymentId, initPoint });
  } catch (err) {
    console.error('[mercadopago-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── POST /api/payments/mercadopago/takeaway/:orderId ─────────────────────────
export async function createMercadopagoPreferenceForTakeaway(req: Request, res: Response): Promise<void> {
  try {
    const orderId = req.params['orderId'] as string;
    const activeOrders = await fetchActiveTakeawayOrders();
    const order = activeOrders.find((o) => o.id === orderId);
    if (!order) {
      res.status(404).json({ error: 'Pedido para llevar no encontrado o ya cobrado' });
      return;
    }

    const { paymentId, initPoint } = await createMercadopagoPending(req, res, {
      activeOrders: [order] as ActiveOrder[],
      tableId: null,
      orderId,
      isTakeaway: true,
      description: `Pedido para llevar ${order.code ?? ''} - Cevichería Belsy`,
    });
    if (!paymentId) return;

    res.status(201).json({ paymentId, initPoint });
  } catch (err) {
    console.error('[mercadopago-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── Lógica compartida de creación de preferencia (mesa y takeaway) ────────────
async function createMercadopagoPending(
  req: Request,
  res: Response,
  ctx: {
    activeOrders: ActiveOrder[];
    tableId: number | null;
    orderId: string | null;
    isTakeaway: boolean;
    description: string;
  },
): Promise<{ paymentId: string | null; initPoint: string }> {
  const parsed = createPreferenceSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    res.status(400).json({ error: firstIssue?.message ?? 'Datos de pago inválidos' });
    return { paymentId: null, initPoint: '' };
  }
  const { orderItemIds, documentType, customerDocument, customerName, isPartial } = parsed.data;

  const docError = validateDocumentData(documentType, customerDocument, customerName);
  if (docError) {
    res.status(400).json({ error: docError });
    return { paymentId: null, initPoint: '' };
  }

  const unpaidItems = getUnpaidItems(ctx.activeOrders);
  const unpaidById = new Map(unpaidItems.map((item) => [item.id, item]));
  const selectedItems = orderItemIds.map((id) => unpaidById.get(id)).filter(Boolean) as ActiveOrderItem[];

  if (selectedItems.length !== orderItemIds.length) {
    res.status(400).json({ error: 'Uno o más ítems seleccionados no están disponibles para cobro' });
    return { paymentId: null, initPoint: '' };
  }

  const amount = selectedItems.reduce((sum, item) => sum + Number(item.subtotal), 0);
  if (amount <= 0) {
    res.status(400).json({ error: 'Seleccione al menos un ítem con monto pendiente' });
    return { paymentId: null, initPoint: '' };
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
      method: 'MERCADOPAGO',
      mode: 'FULL', // valor provisional; se recalcula en finalizeApprovedPayment al confirmarse
      status: 'PENDING',
      provider: 'MERCADOPAGO',
      documentType,
      customerDocument: customerDocument ?? null,
      customerName: customerName ?? null,
      isTakeaway: ctx.isTakeaway,
      pendingItemIds: pendingSnapshot,
    },
  });

  try {
    const { initPoint, preferenceId } = await createMercadopagoPreference({
      paymentId: payment.id,
      amount,
      description: ctx.description,
      originBaseUrl: originBaseUrl(req),
    });
    await prisma.payment.update({ where: { id: payment.id }, data: { providerPreferenceId: preferenceId } });
    return { paymentId: payment.id, initPoint };
  } catch (err) {
    console.error('[mercadopago-preference]', err);
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED' } });
    res.status(502).json({ error: 'No se pudo iniciar el pago con MercadoPago. Intente nuevamente.' });
    return { paymentId: null, initPoint: '' };
  }
}

// ─── POST /api/payments/mercadopago/qr/tables/:tableId ────────────────────────
// Genera un QR dinámico (Yape/Plin/banca móvil) con el monto exacto de la mesa.
export async function createMercadopagoQrForTable(req: Request, res: Response): Promise<void> {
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

    const { paymentId, qrImage } = await createMercadopagoQrPending(req, res, {
      activeOrders,
      tableId,
      orderId: null,
      isTakeaway: false,
      title: `Mesa ${table.number}`,
      description: `Mesa ${table.number} - Cevichería Belsy`,
    });
    if (!paymentId) return; // ya se respondió el error dentro de createMercadopagoQrPending

    res.status(201).json({ paymentId, qrImage });
  } catch (err) {
    console.error('[mercadopago-qr-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── POST /api/payments/mercadopago/qr/takeaway/:orderId ──────────────────────
export async function createMercadopagoQrForTakeaway(req: Request, res: Response): Promise<void> {
  try {
    const orderId = req.params['orderId'] as string;
    const activeOrders = await fetchActiveTakeawayOrders();
    const order = activeOrders.find((o) => o.id === orderId);
    if (!order) {
      res.status(404).json({ error: 'Pedido para llevar no encontrado o ya cobrado' });
      return;
    }

    const { paymentId, qrImage } = await createMercadopagoQrPending(req, res, {
      activeOrders: [order] as ActiveOrder[],
      tableId: null,
      orderId,
      isTakeaway: true,
      title: `Pedido ${order.code ?? ''}`,
      description: `Pedido para llevar ${order.code ?? ''} - Cevichería Belsy`,
    });
    if (!paymentId) return;

    res.status(201).json({ paymentId, qrImage });
  } catch (err) {
    console.error('[mercadopago-qr-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── Lógica compartida de creación de QR dinámico (mesa y takeaway) ────────────
async function createMercadopagoQrPending(
  req: Request,
  res: Response,
  ctx: {
    activeOrders: ActiveOrder[];
    tableId: number | null;
    orderId: string | null;
    isTakeaway: boolean;
    title: string;
    description: string;
  },
): Promise<{ paymentId: string | null; qrImage: string }> {
  const parsed = createPreferenceSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    res.status(400).json({ error: firstIssue?.message ?? 'Datos de pago inválidos' });
    return { paymentId: null, qrImage: '' };
  }
  const { orderItemIds, documentType, customerDocument, customerName, isPartial } = parsed.data;

  const docError = validateDocumentData(documentType, customerDocument, customerName);
  if (docError) {
    res.status(400).json({ error: docError });
    return { paymentId: null, qrImage: '' };
  }

  const unpaidItems = getUnpaidItems(ctx.activeOrders);
  const unpaidById = new Map(unpaidItems.map((item) => [item.id, item]));
  const selectedItems = orderItemIds.map((id) => unpaidById.get(id)).filter(Boolean) as ActiveOrderItem[];

  if (selectedItems.length !== orderItemIds.length) {
    res.status(400).json({ error: 'Uno o más ítems seleccionados no están disponibles para cobro' });
    return { paymentId: null, qrImage: '' };
  }

  const amount = selectedItems.reduce((sum, item) => sum + Number(item.subtotal), 0);
  if (amount <= 0) {
    res.status(400).json({ error: 'Seleccione al menos un ítem con monto pendiente' });
    return { paymentId: null, qrImage: '' };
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
      method: 'MERCADOPAGO',
      mode: 'FULL', // valor provisional; se recalcula en finalizeApprovedPayment al confirmarse
      status: 'PENDING',
      provider: 'MERCADOPAGO',
      documentType,
      customerDocument: customerDocument ?? null,
      customerName: customerName ?? null,
      isTakeaway: ctx.isTakeaway,
      pendingItemIds: pendingSnapshot,
    },
  });

  try {
    const { qrImage } = await createDynamicQrOrder({
      paymentId: payment.id,
      amount,
      title: ctx.title,
      description: ctx.description,
      originBaseUrl: originBaseUrl(req),
    });
    return { paymentId: payment.id, qrImage };
  } catch (err) {
    console.error('[mercadopago-qr]', err);
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED' } });
    res.status(502).json({ error: 'No se pudo generar el QR de MercadoPago. Intente nuevamente.' });
    return { paymentId: null, qrImage: '' };
  }
}

// ─── Confirmación idempotente (compartida por el webhook y el retorno del checkout) ─
export async function confirmMercadopagoPayment(
  localPaymentId: string,
  providerPaymentId: string,
): Promise<void> {
  const payment = await prisma.payment.findUnique({ where: { id: localPaymentId } });
  if (!payment || payment.provider !== 'MERCADOPAGO' || payment.status !== 'PENDING') return;

  // Idempotencia: evitar que dos Payments locales reclamen el mismo pago de MercadoPago
  const dupe = await prisma.payment.findUnique({ where: { providerPaymentId } });
  if (dupe && dupe.id !== payment.id) return;

  const activeOrders: ActiveOrder[] = payment.isTakeaway
    ? ((await fetchActiveTakeawayOrders()).filter((o) => o.id === payment.orderId) as ActiveOrder[])
    : await fetchActiveOrders(payment.tableId as number);

  if (activeOrders.length === 0) {
    // La mesa/pedido ya no tiene ítems activos (se liberó/canceló mientras se esperaba el pago)
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED', providerPaymentId } });
    return;
  }

  const snapshot = (payment.pendingItemIds as unknown as PendingSnapshot | null) ?? { itemIds: [], isPartial: false };
  const unpaidItems = getUnpaidItems(activeOrders);
  const unpaidById = new Map(unpaidItems.map((item) => [item.id, item]));
  const selectedItems = snapshot.itemIds.map((id) => unpaidById.get(id)).filter(Boolean) as ActiveOrderItem[];

  if (selectedItems.length === 0) {
    // Los ítems ya fueron cobrados o liberados por otra vía mientras se esperaba la confirmación
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED', providerPaymentId } });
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
}

// ─── Arma la respuesta de estado/resultado a partir de un Payment ya actualizado ─
async function buildPaymentStatusPayload(paymentId: string) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) return null;

  const activeOrders: ActiveOrder[] = payment.isTakeaway
    ? ((await fetchActiveTakeawayOrders()).filter((o) => o.id === payment.orderId) as ActiveOrder[])
    : await fetchActiveOrders(payment.tableId as number);

  // Si las órdenes ya no aparecen "activas" es porque este pago las completó
  // (quedaron en status PAID) — se usa el propio monto del pago como referencia.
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

// ─── GET /api/payments/mercadopago/status/:paymentId ──────────────────────────
// Usado al volver del checkout hospedado: nunca confía en los query params del
// navegador, siempre re-verifica el estado real contra la API de MercadoPago.
export async function getMercadopagoPaymentStatus(req: Request, res: Response): Promise<void> {
  try {
    const paymentId = req.params['paymentId'] as string;
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.provider !== 'MERCADOPAGO') {
      res.status(404).json({ error: 'Pago con MercadoPago no encontrado' });
      return;
    }

    if (payment.status === 'PENDING') {
      const mpPayment = payment.providerPaymentId
        ? await getMercadopagoPaymentById(payment.providerPaymentId)
        : await findMercadopagoPaymentByExternalReference(payment.id);

      if (mpPayment?.status === 'approved' && mpPayment.id) {
        await confirmMercadopagoPayment(payment.id, String(mpPayment.id));
      } else if (mpPayment?.status === 'rejected' || mpPayment?.status === 'cancelled') {
        await prisma.payment.update({
          where: { id: payment.id },
          data: { status: mpPayment.status.toUpperCase() },
        });
      }
    }

    const result = await buildPaymentStatusPayload(paymentId);
    if (!result) {
      res.status(404).json({ error: 'Pago no encontrado' });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('[mercadopago-status]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── POST /api/payments/mercadopago/yape/tables/:tableId ──────────────────────
// Yape vía Checkout API (teléfono + OTP): cobro inmediato, sin QR ni polling.
export async function createMercadopagoYapeForTable(req: Request, res: Response): Promise<void> {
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

    await createMercadopagoYapeCharge(req, res, {
      activeOrders,
      tableId,
      orderId: null,
      isTakeaway: false,
      description: `Mesa ${table.number} - Cevichería Belsy`,
    });
  } catch (err) {
    console.error('[mercadopago-yape-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── POST /api/payments/mercadopago/yape/takeaway/:orderId ────────────────────
export async function createMercadopagoYapeForTakeaway(req: Request, res: Response): Promise<void> {
  try {
    const orderId = req.params['orderId'] as string;
    const activeOrders = await fetchActiveTakeawayOrders();
    const order = activeOrders.find((o) => o.id === orderId);
    if (!order) {
      res.status(404).json({ error: 'Pedido para llevar no encontrado o ya cobrado' });
      return;
    }

    await createMercadopagoYapeCharge(req, res, {
      activeOrders: [order] as ActiveOrder[],
      tableId: null,
      orderId,
      isTakeaway: true,
      description: `Pedido para llevar ${order.code ?? ''} - Cevichería Belsy`,
    });
  } catch (err) {
    console.error('[mercadopago-yape-controller]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// ─── Lógica compartida del cobro directo con Yape (mesa y takeaway) ───────────
async function createMercadopagoYapeCharge(
  req: Request,
  res: Response,
  ctx: {
    activeOrders: ActiveOrder[];
    tableId: number | null;
    orderId: string | null;
    isTakeaway: boolean;
    description: string;
  },
): Promise<void> {
  const parsed = createYapePaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    res.status(400).json({ error: firstIssue?.message ?? 'Datos de pago inválidos' });
    return;
  }
  const { orderItemIds, documentType, customerDocument, customerName, isPartial, phoneNumber, otp, deviceId } = parsed.data;

  const docError = validateDocumentData(documentType, customerDocument, customerName);
  if (docError) {
    res.status(400).json({ error: docError });
    return;
  }

  const unpaidItems = getUnpaidItems(ctx.activeOrders);
  const unpaidById = new Map(unpaidItems.map((item) => [item.id, item]));
  const selectedItems = orderItemIds.map((id) => unpaidById.get(id)).filter(Boolean) as ActiveOrderItem[];

  if (selectedItems.length !== orderItemIds.length) {
    res.status(400).json({ error: 'Uno o más ítems seleccionados no están disponibles para cobro' });
    return;
  }

  const amount = selectedItems.reduce((sum, item) => sum + Number(item.subtotal), 0);
  if (amount <= 0) {
    res.status(400).json({ error: 'Seleccione al menos un ítem con monto pendiente' });
    return;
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
      method: 'MERCADOPAGO',
      mode: 'FULL',
      status: 'PENDING',
      provider: 'MERCADOPAGO',
      documentType,
      customerDocument: customerDocument ?? null,
      customerName: customerName ?? null,
      isTakeaway: ctx.isTakeaway,
      pendingItemIds: pendingSnapshot,
    },
  });

  try {
    console.log('[mercadopago-yape] deviceId recibido del frontend:', deviceId || '(vacío/undefined)');
    const token = await createYapeToken({ phoneNumber, otp });
    const { providerPaymentId, status, statusDetail } = await createYapePayment({
      paymentId: payment.id,
      token,
      amount,
      description: ctx.description,
      payerEmail: 'cliente@cevicheriabelsy.com',
      deviceId,
    });

    if (status === 'approved') {
      await confirmMercadopagoPayment(payment.id, providerPaymentId);
      const result = await buildPaymentStatusPayload(payment.id);
      res.status(201).json(result);
      return;
    }

    if (status === 'rejected' || status === 'cancelled') {
      console.error('[mercadopago-yape] rechazado, status_detail:', statusDetail);
      await prisma.payment.update({ where: { id: payment.id }, data: { status: status.toUpperCase(), providerPaymentId } });
      res.status(402).json({ error: 'El pago con Yape fue rechazado (' + statusDetail + '). Verifique el código e intente nuevamente.' });
      return;
    }

    // in_process / pending: se mantiene PENDING y el frontend puede consultar el status endpoint
    await prisma.payment.update({ where: { id: payment.id }, data: { providerPaymentId } });
    res.status(202).json({ paymentId: payment.id, status: 'PENDING' });
  } catch (err) {
    console.error('[mercadopago-yape]', err);
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'CANCELLED' } });
    const message = err instanceof Error ? err.message : 'No se pudo procesar el pago con Yape';
    res.status(502).json({ error: message });
  }
}

// ─── POST /api/payments/mercadopago/webhook (público, sin JWT) ────────────────
export async function mercadopagoWebhook(req: Request, res: Response): Promise<void> {
  try {
    const body = req.body as { type?: string; data?: { id?: string } } | undefined;
    const type = body?.type ?? (req.query['type'] as string | undefined);
    const mpId = body?.data?.id ?? (req.query['data.id'] as string | undefined);

    if (type !== 'payment' || !mpId) {
      res.sendStatus(200); // ack de eventos que no nos interesan, sin reintentos
      return;
    }

    // Nunca confiar en el body del webhook: siempre re-verificar contra la API con el Access Token
    const mpPayment = await getMercadopagoPaymentById(mpId);
    const externalReference = mpPayment.external_reference;
    if (!externalReference) {
      res.sendStatus(200);
      return;
    }

    if (mpPayment.status === 'approved' && mpPayment.id) {
      await confirmMercadopagoPayment(externalReference, String(mpPayment.id));
    } else if (mpPayment.status === 'rejected' || mpPayment.status === 'cancelled') {
      await prisma.payment.updateMany({
        where: { id: externalReference, status: 'PENDING' },
        data: { status: mpPayment.status.toUpperCase() },
      });
    }

    res.sendStatus(200);
  } catch (err) {
    console.error('[mercadopago-webhook]', err);
    res.sendStatus(200); // evitar reintentos agresivos de MercadoPago ante errores propios
  }
}
