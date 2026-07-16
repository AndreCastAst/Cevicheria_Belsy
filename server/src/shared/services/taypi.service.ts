import crypto from 'crypto';

// ─── Cliente HTTP TAYPI: firma HMAC-SHA256 + idempotencia ─────────────────────
// Referencia: docs/Integracion_TAYPI_Ligo_QR_Dinamico_Restaurante.md — el string
// exacto a firmar (`${timestamp}.${body}`) sigue la convención estándar (estilo
// Stripe) que TAYPI declara usar. Las requests salientes se firman con la secret
// key (taypi_sk_live_...); el webhook entrante se verifica con TAYPI_WEBHOOK_SECRET
// (whs_..., entregado al registrar la URL en el panel) — son secretos distintos.
// Si el primer webhook real no valida, confirmar el formato exacto con soporte.

function getBaseUrl(): string {
  const baseUrl = process.env.TAYPI_BASE_URL;
  if (!baseUrl) throw new Error('TAYPI_BASE_URL no está configurado en el servidor');
  return baseUrl;
}

function getSecretKey(): string {
  const secretKey = process.env.TAYPI_SECRET_KEY;
  if (!secretKey) throw new Error('TAYPI_SECRET_KEY no está configurado en el servidor');
  return secretKey;
}

// Secreto dedicado de firma de webhooks (prefijo whs_), distinto de la secret key
// de la API — lo entrega el panel de TAYPI al registrar la URL del webhook.
function getWebhookSecret(): string {
  const webhookSecret = process.env.TAYPI_WEBHOOK_SECRET;
  if (!webhookSecret) throw new Error('TAYPI_WEBHOOK_SECRET no está configurado en el servidor');
  return webhookSecret;
}

function signRequest(timestamp: string, body: string): string {
  return crypto.createHmac('sha256', getSecretKey()).update(`${timestamp}.${body}`).digest('hex');
}

async function taypiRequest<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const bodyStr = body ? JSON.stringify(body) : '';
  const signature = signRequest(timestamp, bodyStr);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${getSecretKey()}`,
    'Taypi-Timestamp': timestamp,
    'Taypi-Signature': signature,
    'Content-Type': 'application/json',
  };
  if (method === 'POST') {
    headers['Idempotency-Key'] = crypto.randomUUID();
  }

  const res = await fetch(`${getBaseUrl()}${path}`, {
    method,
    headers,
    body: bodyStr || undefined,
  });

  const json = (await res.json().catch(() => null)) as { data?: T; message?: string } | null;
  if (!res.ok) {
    throw new Error(`TAYPI ${res.status}: ${json?.message ?? JSON.stringify(json)}`);
  }
  if (!json?.data) {
    throw new Error('TAYPI no devolvió los datos esperados');
  }
  return json.data;
}

interface TaypiPaymentData {
  payment_id: string;
  status: string;
  qr_image: string;
  checkout_url?: string;
  expires_at: string;
}

// ─── Crear el cobro (QR con monto fijo) ────────────────────────────────────────
export async function createTaypiPayment(opts: {
  amount: number;
  reference: string; // Payment.id local, usado como external reference
}): Promise<{ providerPaymentId: string; qrImage: string; checkoutUrl: string | null; expiresAt: Date }> {
  const data = await taypiRequest<TaypiPaymentData>('POST', '/api/v1/payments', {
    amount: opts.amount.toFixed(2),
    reference: opts.reference,
  });

  return {
    providerPaymentId: data.payment_id,
    qrImage: data.qr_image,
    checkoutUrl: data.checkout_url ?? null,
    expiresAt: new Date(data.expires_at),
  };
}

// ─── Consultar estado (respaldo de polling y status endpoint) ─────────────────
export async function getTaypiPaymentById(providerPaymentId: string): Promise<TaypiPaymentData> {
  return taypiRequest<TaypiPaymentData>('GET', `/api/v1/payments/${providerPaymentId}`);
}

// ─── Verificación de firma del webhook: SIEMPRE sobre el Buffer crudo, nunca ──
// ─── sobre JSON.stringify(JSON.parse(body)) (el reordenamiento de keys rompe ──
// ─── la firma calculada por TAYPI sobre los bytes originales) ─────────────────
export function verifyTaypiWebhookSignature(
  rawBody: Buffer,
  timestamp: string | undefined,
  signature: string | undefined,
): boolean {
  if (!timestamp || !signature) return false;
  const expected = crypto
    .createHmac('sha256', getWebhookSecret())
    .update(`${timestamp}.${rawBody.toString('utf8')}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected);
  const signatureBuf = Buffer.from(signature);
  if (expectedBuf.length !== signatureBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, signatureBuf);
}
