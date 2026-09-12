import crypto from 'crypto';

// ─── Cliente HTTP Flow (flow.cl / Flow Perú) ───────────────────────────────────
// Contrato verificado contra el cliente oficial (github.com/flowcl/PHP-API-CLIENT)
// y contra la API real en producción (no solo documentación):
// - Firma: ordenar los nombres de parámetro alfabéticamente, concatenar como
//   "clave1valor1clave2valor2..." (sin separadores), HMAC-SHA256 con el
//   secretKey, salida en hex. El apiKey se incluye entre los parámetros
//   firmados; el parámetro "s" se agrega DESPUÉS de firmar (no se autofirma).
// - Requests van como application/x-www-form-urlencoded, NO JSON.
// - payment/create responde { token, url, flowOrder }; el link de pago real
//   para redirigir al cliente es `${url}?token=${token}`.
// - payment/getStatus.status: 1=pendiente, 2=pagada, 3=rechazada, 4=anulada
//   (confirmado contra developers.flow.cl/en/docs/tutorial-basics/status y con
//   una orden de prueba real).

function getApiUrl(): string {
  const apiUrl = process.env.FLOW_API_URL;
  if (!apiUrl) throw new Error('FLOW_API_URL no está configurado en el servidor');
  return apiUrl;
}

function getApiKey(): string {
  const apiKey = process.env.FLOW_API_KEY;
  if (!apiKey) throw new Error('FLOW_API_KEY no está configurado en el servidor');
  return apiKey;
}

function getSecretKey(): string {
  const secretKey = process.env.FLOW_SECRET_KEY;
  if (!secretKey) throw new Error('FLOW_SECRET_KEY no está configurado en el servidor');
  return secretKey;
}

function signParams(params: Record<string, string>): string {
  const sortedKeys = Object.keys(params).sort();
  const toSign = sortedKeys.map((key) => `${key}${params[key]}`).join('');
  return crypto.createHmac('sha256', getSecretKey()).update(toSign).digest('hex');
}

function buildSignedParams(params: Record<string, string>): Record<string, string> {
  const withApiKey = { apiKey: getApiKey(), ...params };
  return { ...withApiKey, s: signParams(withApiKey) };
}

async function flowRequest<T>(method: 'GET' | 'POST', service: string, params: Record<string, string>): Promise<T> {
  const signed = buildSignedParams(params);
  const url = `${getApiUrl()}/${service}`;
  const body = new URLSearchParams(signed).toString();

  const res = method === 'GET'
    ? await fetch(`${url}?${body}`)
    : await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });

  const json = (await res.json().catch(() => null)) as (T & { code?: number; message?: string }) | null;
  if (!res.ok || !json || json.code !== undefined) {
    throw new Error(`Flow: ${json?.message ?? `HTTP ${res.status}`}`);
  }
  return json;
}

interface FlowCreateResponse {
  token: string;
  url: string;
  flowOrder: number;
}

// ─── Crear la orden de pago (redirige al cliente a la página de Flow con el QR) ─
export async function createFlowPayment(opts: {
  amount: number;
  commerceOrder: string; // Payment.id local
  subject: string;
  urlConfirmation: string;
  urlReturn: string;
  timeoutSeconds: number;
}): Promise<{ providerPaymentId: string; checkoutUrl: string; expiresAt: Date }> {
  const payerEmail = process.env.FLOW_PAYER_EMAIL;
  if (!payerEmail) throw new Error('FLOW_PAYER_EMAIL no está configurado en el servidor');

  const data = await flowRequest<FlowCreateResponse>('POST', 'payment/create', {
    commerceOrder: opts.commerceOrder,
    subject: opts.subject,
    currency: 'PEN',
    amount: opts.amount.toFixed(2), // verificado: Flow sí acepta decimales en PEN
    email: payerEmail,
    urlConfirmation: opts.urlConfirmation,
    urlReturn: opts.urlReturn,
    timeout: String(opts.timeoutSeconds),
  });

  return {
    providerPaymentId: data.token,
    checkoutUrl: `${data.url}?token=${data.token}`,
    expiresAt: new Date(Date.now() + opts.timeoutSeconds * 1000),
  };
}

export type FlowStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

const STATUS_MAP: Record<number, FlowStatus> = {
  1: 'PENDING',
  2: 'APPROVED',
  3: 'REJECTED',
  4: 'CANCELLED',
};

// ─── Consultar el estado real (respaldo de polling, status endpoint y webhook) ─
// Nunca confiar en el body del webhook de Flow (solo trae el token): esta es la
// única fuente de verdad sobre si el pago realmente se completó.
export async function getFlowPaymentStatus(token: string): Promise<{ status: FlowStatus; amount: number }> {
  const data = await flowRequest<{ status: number; amount: string | number }>('GET', 'payment/getStatus', { token });
  return {
    status: STATUS_MAP[data.status] ?? 'PENDING',
    amount: Number(data.amount),
  };
}
