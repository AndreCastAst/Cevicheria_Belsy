import { MercadoPagoConfig, Preference, Payment as MpPaymentClient } from 'mercadopago';
import QRCode from 'qrcode';

function getClient(): MercadoPagoConfig {
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!accessToken) {
    throw new Error('MERCADOPAGO_ACCESS_TOKEN no está configurado en el servidor');
  }
  return new MercadoPagoConfig({ accessToken, options: { timeout: 8000 } });
}

export function isSandboxToken(): boolean {
  return (process.env.MERCADOPAGO_ACCESS_TOKEN ?? '').startsWith('TEST-');
}

// MercadoPago exige que back_url.success sea una URL pública en HTTPS para poder
// usar auto_return; en localhost (desarrollo) hay que omitirlo o la API rechaza
// la preferencia con "auto_return invalid. back_url.success must be defined".
function isPubliclyReachable(originBaseUrl: string): boolean {
  return originBaseUrl.startsWith('https://');
}

// ─── Checkout Pro: crear preferencia y obtener la URL de redirección ──────────
export async function createMercadopagoPreference(opts: {
  paymentId: string; // external_reference: nuestro Payment.id (cuid)
  amount: number;
  description: string;
  originBaseUrl: string; // ej. "https://midominio.railway.app" u "http://localhost:3001", derivado del request
}): Promise<{ initPoint: string; preferenceId: string }> {
  const preference = new Preference(getClient());
  const canAutoReturn = isPubliclyReachable(opts.originBaseUrl);
  const response = await preference.create({
    body: {
      items: [
        {
          id: opts.paymentId,
          title: opts.description,
          quantity: 1,
          unit_price: opts.amount,
          currency_id: 'PEN',
        },
      ],
      external_reference: opts.paymentId,
      back_urls: {
        success: `${opts.originBaseUrl}/Admin/Had-01_cobro-mesas.html?mp_return=1`,
        pending: `${opts.originBaseUrl}/Admin/Had-01_cobro-mesas.html?mp_return=1`,
        failure: `${opts.originBaseUrl}/Admin/Had-01_cobro-mesas.html?mp_return=1`,
      },
      ...(canAutoReturn ? { auto_return: 'approved' as const } : {}),
      notification_url: `${opts.originBaseUrl}/api/payments/mercadopago/webhook`,
    },
  });

  const initPoint = isSandboxToken() ? response.sandbox_init_point : response.init_point;
  if (!initPoint || !response.id) {
    throw new Error('MercadoPago no devolvió una URL de checkout válida');
  }
  return { initPoint, preferenceId: response.id };
}

// ─── QR dinámico (Yape/Plin/banca móvil vía interoperabilidad) ────────────────
// Requiere una Tienda y un Punto de Venta (POS) registrados una sola vez en la
// cuenta de MercadoPago (ver MERCADOPAGO_COLLECTOR_ID y MERCADOPAGO_POS_EXTERNAL_ID).
export async function createDynamicQrOrder(opts: {
  paymentId: string; // external_reference: nuestro Payment.id (cuid)
  amount: number;
  title: string;
  description: string;
  originBaseUrl: string;
}): Promise<{ qrImage: string; inStoreOrderId: string }> {
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  const collectorId = process.env.MERCADOPAGO_COLLECTOR_ID;
  const posExternalId = process.env.MERCADOPAGO_POS_EXTERNAL_ID;
  if (!accessToken || !collectorId || !posExternalId) {
    throw new Error('MercadoPago QR no está configurado en el servidor (falta ACCESS_TOKEN, COLLECTOR_ID o POS_EXTERNAL_ID)');
  }

  // Igual que con auto_return en Checkout Pro: MercadoPago exige que notification_url
  // sea una URL pública en HTTPS; en localhost hay que omitirla (la confirmación
  // sigue funcionando vía polling directo contra la API, sin depender del webhook).
  const canNotify = isPubliclyReachable(opts.originBaseUrl);

  const response = await fetch(
    `https://api.mercadopago.com/instore/orders/qr/seller/collectors/${collectorId}/pos/${posExternalId}/qrs`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        external_reference: opts.paymentId,
        title: opts.title,
        description: opts.description,
        total_amount: opts.amount,
        ...(canNotify ? { notification_url: `${opts.originBaseUrl}/api/payments/mercadopago/webhook` } : {}),
        items: [
          {
            sku_number: opts.paymentId,
            category: 'food',
            title: opts.title,
            description: opts.description,
            unit_price: opts.amount,
            quantity: 1,
            unit_measure: 'unit',
            total_amount: opts.amount,
          },
        ],
      }),
    },
  );

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`MercadoPago no pudo generar el QR (${response.status}): ${errorBody}`);
  }

  const data = (await response.json()) as { qr_data?: string; in_store_order_id?: string };
  if (!data.qr_data || !data.in_store_order_id) {
    throw new Error('MercadoPago no devolvió los datos del QR');
  }

  const qrImage = await QRCode.toDataURL(data.qr_data, { margin: 1, width: 300 });
  return { qrImage, inStoreOrderId: data.in_store_order_id };
}

// ─── Yape vía Checkout API (teléfono + OTP): no requiere Tienda/POS ni QR ─────
// El cliente escribe su celular Yape y el código de aprobación (OTP) de su app;
// se genera un token de un solo uso y se cobra de inmediato, sin polling.
export async function createYapeToken(opts: {
  phoneNumber: string;
  otp: string;
}): Promise<string> {
  const publicKey = process.env.MERCADOPAGO_PUBLIC_KEY;
  if (!publicKey) {
    throw new Error('MERCADOPAGO_PUBLIC_KEY no está configurado en el servidor');
  }

  const response = await fetch(
    `https://api.mercadopago.com/platforms/pci/yape/v1/payment?public_key=${publicKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phoneNumber: opts.phoneNumber,
        otp: opts.otp,
        requestId: crypto.randomUUID(),
      }),
    },
  );

  const data = (await response.json()) as { id?: string; message?: string };
  if (!response.ok || !data.id) {
    throw new Error(data.message || 'No se pudo validar el código de Yape');
  }
  return data.id;
}

export async function createYapePayment(opts: {
  paymentId: string; // external_reference: nuestro Payment.id (cuid)
  token: string;
  amount: number;
  description: string;
  payerEmail: string;
  deviceId?: string;
}): Promise<{ providerPaymentId: string; status: string; statusDetail: string }> {
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!accessToken) {
    throw new Error('MERCADOPAGO_ACCESS_TOKEN no está configurado en el servidor');
  }

  const response = await fetch('https://api.mercadopago.com/v1/payments', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'x-idempotency-key': opts.paymentId,
      // Device ID antifraude (security.js del frontend): sin esto MercadoPago suele
      // rechazar pagos legítimos con status_detail "cc_rejected_high_risk".
      ...(opts.deviceId ? { 'X-meli-session-id': opts.deviceId } : {}),
    },
    body: JSON.stringify({
      token: opts.token,
      transaction_amount: opts.amount,
      description: opts.description,
      installments: 1,
      payment_method_id: 'yape',
      external_reference: opts.paymentId,
      payer: { email: opts.payerEmail },
    }),
  });

  const data = (await response.json()) as {
    id?: number;
    status?: string;
    status_detail?: string;
    message?: string;
  };
  console.log('[mercadopago-yape-payment] respuesta completa:', JSON.stringify(data));
  if (!response.ok || !data.id) {
    throw new Error(data.message || 'MercadoPago rechazó el pago con Yape');
  }
  return {
    providerPaymentId: String(data.id),
    status: data.status ?? 'pending',
    statusDetail: data.status_detail ?? '',
  };
}

// ─── Re-verificación server-to-server: nunca confiar en el body del webhook ───
// ─── ni en los query params del navegador, siempre volver a preguntar a la API ─
export async function getMercadopagoPaymentById(id: string | number) {
  return new MpPaymentClient(getClient()).get({ id });
}

export async function findMercadopagoPaymentByExternalReference(externalReference: string) {
  const result = await new MpPaymentClient(getClient()).search({
    options: { external_reference: externalReference, sort: 'date_created', criteria: 'desc' },
  });
  return result.results?.[0] ?? null;
}
