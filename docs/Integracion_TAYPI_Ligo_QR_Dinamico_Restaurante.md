# Integración de pago QR dinámico (Yape/Plin interoperable) vía TAYPI + contingencia Ligo
### Guía técnica de implementación — Stack: Node.js + Express + PostgreSQL/Prisma + WebSockets
Perú, julio 2026

---

## 0. Resumen del diseño

```
┌─────────────┐      1. POST /orders/:id/pay        ┌──────────────────┐
│  Frontend    │ ───────────────────────────────────▶│  Backend Express  │
│  (caja)      │                                       │  paymentService   │
└─────────────┘                                       └────────┬──────────┘
       ▲                                                        │ 2. POST /api/v1/payments (HMAC)
       │ 5. WS: payment:completed                               ▼
       │                                               ┌──────────────────┐
       │                                               │      TAYPI       │
┌─────────────┐      3. qr_image (base64) + WS         └────────┬──────────┘
│  Socket.IO   │◀──────────────────────────────────────────────┘
│  Gateway     │                                                │ 4. Webhook POST /webhooks/taypi
└─────────────┘◀───────────────────────────────────────────────┘
                                                        (verifica firma → actualiza Payment
                                                         en Postgres vía Prisma → emite WS)
```

**Principio rector (igual que en el informe anterior):** el frontend nunca decide si un pago está pagado. Solo el webhook verificado (con respaldo de polling) puede marcar una orden como `PAID`. El WebSocket es solo el canal de *notificación* hacia la caja/mesero, no la fuente de verdad.

---

## 1. Prerrequisitos y afiliación

### 1.1 TAYPI (proveedor primario)
- Razón social: NEO TECHNOLOGY PERÚ E.I.R.L., RUC 20605446788, regulada bajo infraestructura supervisada por SBS/BCRP.
- Registro self-service en `https://app.taypi.pe/register`. No requiere asesor comercial para sandbox.
- Requisitos para producción: RUC del restaurante + proceso KYC/PLAFT.
- En el panel obtienes 4 credenciales distintas por ambiente (sandbox/producción):
  - `taypi_sk_live_…` / `taypi_sk_test_…` — **Secret Key** (solo backend, nunca al frontend).
  - `taypi_pk_live_…` / `taypi_pk_test_…` — **Public Key** (frontend, si usas Checkout.js).
  - URL de **webhook** que registras tú en el panel (`webhook_url`).
- Guarda ambas keys en variables de entorno, nunca en el repo:
  ```env
  TAYPI_SECRET_KEY=taypi_sk_test_xxxxx
  TAYPI_PUBLIC_KEY=taypi_pk_test_xxxxx
  TAYPI_WEBHOOK_SECRET=whsec_xxxxx   # si el panel te da un secreto de firma dedicado para webhooks, distinto al sk
  TAYPI_BASE_URL=https://app.taypi.pe
  ```

### 1.2 Ligo / LigoPay (contingencia)
Punto importante que debes tener claro antes de diseñar el fallback: **LigoPay no tiene, a diferencia de TAYPI, un portal self-service con documentación pública de API tipo "crea tu cuenta y copia tus keys".** Su web de desarrolladores (`ligopay.pe`) presenta el producto "API — Integración para pagos y cobros" pero el acceso se solicita comercialmente vía formulario ("Solicitar ahora" / `ligopay.pe/contacta`), con onboarding tipo BaaS (Host-to-Host, API especializada o interfaz web). Esto confirma lo señalado en el informe original: Ligo es más accesible en su modalidad **billetera / QR personal sin RUC** (vía app), pero su API B2B para negocios requiere gestión comercial, no es "integra en una tarde" como TAYPI.

**Implicancia para tu arquitectura:** diseña Ligo como contingencia en dos niveles, no uno:

- **Nivel A (automatizable, mediano plazo):** solicitar acceso a LigoPay API/Host-to-Host vía `ligopay.pe/contacta`, con tu RUC, para tener un segundo proveedor con webhook real. Esto toma días/semanas (proceso comercial + KYC), no lo tendrás el día 1.
- **Nivel B (contingencia inmediata, día 1):** QR de Ligo (o Yape Negocio) mostrado manualmente en pantalla de caja cuando TAYPI esté caído, con **conciliación manual por el cajero** (marca "pagado" a mano en el sistema tras confirmar visualmente en la app). Esto es explícitamente el modo degradado, no automático — igual que el informe original advertía sobre el QR estático sin webhook.

Diséñalo así en tu modelo de datos desde el inicio para no tener que reescribir el estado de la orden más adelante.

---

## 2. Modelo de datos (Prisma)

```prisma
// schema.prisma

enum PaymentProvider {
  TAYPI
  LIGO
  MANUAL // contingencia nivel B: conciliación manual por cajero
}

enum PaymentStatus {
  PENDING
  COMPLETED
  EXPIRED
  CANCELLED
  FAILED
  REJECTED
}

model Order {
  id          String   @id @default(uuid())
  reference   String   @unique // ej. "ORD-4821", correlativo interno
  amount      Decimal  @db.Decimal(10, 2)
  currency    String   @default("PEN")
  status      PaymentStatus @default(PENDING)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  payments    Payment[]
}

model Payment {
  id              String          @id @default(uuid())
  orderId         String
  order           Order           @relation(fields: [orderId], references: [id])

  provider        PaymentProvider
  providerPaymentId String?       @unique // payment_id que devuelve TAYPI/Ligo
  idempotencyKey  String          @unique
  status          PaymentStatus   @default(PENDING)

  amount          Decimal         @db.Decimal(10, 2)
  currency        String          @default("PEN")

  qrImage         String?         @db.Text // base64
  checkoutUrl     String?
  expiresAt       DateTime?
  paidAt          DateTime?

  rawWebhookPayload Json?         // guarda el payload crudo para auditoría/conciliación

  createdAt       DateTime        @default(now())
  updatedAt       DateTime        @updatedAt

  @@index([orderId])
  @@index([status])
}

model WebhookLog {
  id          String   @id @default(uuid())
  provider    PaymentProvider
  headers     Json
  payload     Json
  signatureOk Boolean
  receivedAt  DateTime @default(now())
}
```

Guardar el **payload crudo del webhook** y un `WebhookLog` de auditoría es clave para la conciliación diaria que exige SUNAT/tu contabilidad (mismo punto que señalaba el informe original sobre trazabilidad de `transaction_id`, referencia y timestamp).

---

## 3. Servicio TAYPI (backend)

### 3.1 Cliente HTTP con firma HMAC-SHA256

TAYPI firma cada request con `Taypi-Timestamp` + `Taypi-Signature` (HMAC-SHA256 sobre secret key) e idempotencia vía header `Idempotency-Key` en los `POST`. El algoritmo exacto de concatenación para construir el string a firmar (típicamente `timestamp + "." + body` o similar) debe confirmarse en el panel/documentación de tu cuenta TAYPI antes de producción, ya que puede variar; el patrón de abajo sigue la convención estándar de la industria (Stripe-like) que TAYPI declara usar. Verifica el string exacto contra su documentación autenticada o con soporte antes del primer cobro real.

```js
// src/services/taypi/client.js
const crypto = require('crypto');
const { randomUUID } = require('crypto');

const BASE_URL = process.env.TAYPI_BASE_URL; // https://app.taypi.pe
const SECRET_KEY = process.env.TAYPI_SECRET_KEY;

function signRequest(timestamp, body) {
  const payload = `${timestamp}.${body}`;
  return crypto.createHmac('sha256', SECRET_KEY).update(payload).digest('hex');
}

async function taypiRequest(method, path, body, idempotencyKey) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const bodyStr = body ? JSON.stringify(body) : '';
  const signature = signRequest(timestamp, bodyStr);

  const headers = {
    'Authorization': `Bearer ${SECRET_KEY}`,
    'Taypi-Timestamp': timestamp,
    'Taypi-Signature': signature,
    'Content-Type': 'application/json',
  };
  if (method === 'POST' && idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: bodyStr || undefined,
  });

  const json = await res.json();
  if (!res.ok) {
    const err = new Error(`TAYPI ${res.status}: ${JSON.stringify(json)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json.data;
}

module.exports = { taypiRequest, randomUUID };
```

### 3.2 Crear el cobro (QR con monto fijo)

```js
// src/services/taypi/createPayment.js
const { taypiRequest, randomUUID } = require('./client');
const { prisma } = require('../../db');

async function createTaypiPayment(order) {
  const idempotencyKey = randomUUID();

  const data = await taypiRequest('POST', '/api/v1/payments', {
    amount: order.amount.toFixed(2), // string, "85.50"
    reference: order.reference,       // ej. "ORD-4821"
  }, idempotencyKey);

  // data: { payment_id, status, qr_image, checkout_url, expires_at }

  const payment = await prisma.payment.create({
    data: {
      orderId: order.id,
      provider: 'TAYPI',
      providerPaymentId: data.payment_id,
      idempotencyKey,
      status: 'PENDING',
      amount: order.amount,
      currency: 'PEN',
      qrImage: data.qr_image,
      checkoutUrl: data.checkout_url,
      expiresAt: new Date(data.expires_at),
    },
  });

  return payment;
}

module.exports = { createTaypiPayment };
```

**Nota sobre monto no editable:** el monto se fija en este `POST` (`amount`) y es TAYPI quien lo codifica en el QR EMVCo; el cliente no puede alterarlo al escanear — esto es justamente lo que resuelve tu requisito frente al QR estático de Yape Negocio, donde el cliente digita el monto.

### 3.3 Endpoint Express que dispara el cobro

```js
// src/routes/orders.js
const router = require('express').Router();
const { prisma } = require('../db');
const { createTaypiPayment } = require('../services/taypi/createPayment');
const { io } = require('../ws'); // instancia de socket.io

router.post('/orders/:id/pay', async (req, res) => {
  const order = await prisma.order.findUnique({ where: { id: req.params.id } });
  if (!order) return res.status(404).json({ error: 'Orden no encontrada' });
  if (order.status === 'COMPLETED') return res.status(409).json({ error: 'Orden ya pagada' });

  try {
    const payment = await createTaypiPayment(order);

    // Empuja el QR a la pantalla de caja/cliente en tiempo real
    io.to(`order:${order.id}`).emit('payment:qr_ready', {
      paymentId: payment.id,
      qrImage: payment.qrImage,
      checkoutUrl: payment.checkoutUrl,
      expiresAt: payment.expiresAt,
      amount: payment.amount,
    });

    res.status(201).json({ paymentId: payment.id, qrImage: payment.qrImage, expiresAt: payment.expiresAt });
  } catch (err) {
    console.error('Error creando pago TAYPI', err);
    // Aquí decides si intentas fallback automático a Ligo Nivel A o degradas a manual (ver sección 6)
    res.status(502).json({ error: 'No se pudo generar el QR con TAYPI', fallback: true });
  }
});

module.exports = router;
```

---

## 4. Webhook TAYPI: verificación + registro automático

Este es el punto más crítico de todo el sistema: **nunca marques una orden como pagada por lo que diga el frontend o el polling optimista; solo por webhook verificado o por consulta activa al endpoint de estado.**

```js
// src/routes/webhooks.js
const router = require('express').Router();
const crypto = require('crypto');
const { prisma } = require('../db');
const { io } = require('../ws');

// IMPORTANTE: este endpoint necesita el body RAW (sin parsear) para poder
// recalcular la firma exactamente como la calculó TAYPI. Usa express.raw()
// solo en esta ruta, antes de cualquier express.json() global.
router.post(
  '/webhooks/taypi',
  require('express').raw({ type: 'application/json' }),
  async (req, res) => {
    const rawBody = req.body.toString('utf8');
    const signatureHeader = req.headers['taypi-signature'];
    const timestampHeader = req.headers['taypi-timestamp'];

    const expectedSignature = crypto
      .createHmac('sha256', process.env.TAYPI_SECRET_KEY)
      .update(`${timestampHeader}.${rawBody}`)
      .digest('hex');

    const signatureOk = timingSafeEqual(expectedSignature, signatureHeader);

    const payload = JSON.parse(rawBody);

    // Log de auditoría SIEMPRE, firme o no, para poder investigar intentos falsos
    await prisma.webhookLog.create({
      data: {
        provider: 'TAYPI',
        headers: req.headers,
        payload,
        signatureOk,
      },
    });

    if (!signatureOk) {
      return res.status(401).json({ error: 'Firma inválida' });
    }

    // payload: { payment_id, status, amount, currency, reference, paid_at }
    const payment = await prisma.payment.findUnique({
      where: { providerPaymentId: payload.payment_id },
      include: { order: true },
    });

    if (!payment) {
      // Puede pasar en sandbox/pruebas cruzadas; responde 200 igual para que TAYPI no reintente indefinidamente
      return res.status(200).json({ received: true, warning: 'payment no encontrado' });
    }

    // Validación de monto: nunca confíes ciegamente, compara contra tu orden
    const amountMatches = Number(payload.amount) === Number(payment.amount);
    if (!amountMatches) {
      console.error('Monto de webhook no coincide con la orden', payload, payment);
      // Marca como FAILED por seguridad y no proceses el pago
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED', rawWebhookPayload: payload },
      });
      return res.status(200).json({ received: true, warning: 'monto no coincide' });
    }

    const statusMap = {
      completed: 'COMPLETED',
      expired: 'EXPIRED',
      cancelled: 'CANCELLED',
      failed: 'FAILED',
      rejected: 'REJECTED',
    };
    const newStatus = statusMap[payload.status] ?? 'FAILED';

    await prisma.$transaction([
      prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: newStatus,
          paidAt: payload.paid_at ? new Date(payload.paid_at) : null,
          rawWebhookPayload: payload,
        },
      }),
      prisma.order.update({
        where: { id: payment.orderId },
        data: { status: newStatus },
      }),
    ]);

    // Notifica en tiempo real a la caja/mesero
    io.to(`order:${payment.orderId}`).emit(
      newStatus === 'COMPLETED' ? 'payment:completed' : 'payment:updated',
      { orderId: payment.orderId, status: newStatus, paidAt: payload.paid_at }
    );

    // Responde 200 rápido; TAYPI reintenta si no recibe 200 en tiempo razonable
    res.status(200).json({ received: true });
  }
);

function timingSafeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

module.exports = router;
```

**En `app.js`, monta esta ruta antes del `express.json()` global**, o usa `express.json({ verify })` para capturar el rawBody sin romper el resto de tus rutas:

```js
// app.js
const express = require('express');
const app = express();

app.use('/webhooks', require('./routes/webhooks')); // raw body, sin json() global aquí
app.use(express.json()); // recién aquí para el resto de rutas
app.use('/api', require('./routes/orders'));
```

---

## 5. Respaldo por polling (por si el webhook falla)

TAYPI reintenta el envío del webhook, pero tu sistema debe tener un respaldo activo: un job que consulte el estado de pagos `PENDING` próximos a expirar.

```js
// src/jobs/pollPendingPayments.js
const { prisma } = require('../db');
const { taypiRequest } = require('../services/taypi/client');
const { io } = require('../ws');

async function pollPendingPayments() {
  const pending = await prisma.payment.findMany({
    where: { status: 'PENDING', provider: 'TAYPI' },
  });

  for (const payment of pending) {
    try {
      const data = await taypiRequest('GET', `/api/v1/payments/${payment.providerPaymentId}`);
      if (data.status !== 'pending') {
        // Reutiliza la misma lógica de actualización del webhook
        // (factorízala en una función compartida applyPaymentStatus(payment, data))
      }
    } catch (err) {
      console.error(`Error consultando estado de pago ${payment.id}`, err);
    }
  }
}

// Ejecuta cada 15-20s mientras haya pagos pendientes activos (setInterval o un scheduler tipo BullMQ/node-cron)
module.exports = { pollPendingPayments };
```

Recomendación: factoriza la lógica de "aplicar nuevo estado" del webhook (sección 4) en una función compartida `applyPaymentStatus(payment, statusData)` que usen tanto el webhook como este job, para no duplicar la validación de monto y la emisión WebSocket.

---

## 6. Frontend de caja (WebSocket)

```js
// cliente Socket.IO en la pantalla de caja
import { io } from 'socket.io-client';
const socket = io(process.env.WS_URL);

function startCheckout(orderId) {
  socket.emit('join_order_room', orderId); // el backend hace socket.join(`order:${orderId}`)

  socket.on('payment:qr_ready', ({ qrImage, expiresAt }) => {
    renderQr(qrImage); // <img src={`data:image/svg+xml;base64,${qrImage}`} />
    startCountdown(expiresAt);
  });

  socket.on('payment:completed', ({ orderId }) => {
    showSuccessScreen();
    printReceipt(orderId);
  });

  socket.on('payment:updated', ({ status }) => {
    if (status === 'EXPIRED') showExpiredScreen();
  });
}
```

En el gateway de sockets (`src/ws.js`), el patrón de "rooms" por orden evita que todas las cajas reciban eventos de todas las órdenes:

```js
// src/ws.js
const { Server } = require('socket.io');

function initWs(httpServer) {
  const io = new Server(httpServer, { cors: { origin: '*' } });
  io.on('connection', (socket) => {
    socket.on('join_order_room', (orderId) => {
      socket.join(`order:${orderId}`);
    });
  });
  return io;
}

module.exports = { initWs };
```

---

## 7. Contingencia Ligo — diseño en dos niveles

### 7.1 Nivel A — Ligo como segundo proveedor automatizado (mediano plazo)

Pasos web a seguir:
1. Entra a `https://ligopay.pe/contacta` y solicita acceso comercial al producto **API** o **Host to Host**, indicando volumen estimado de transacciones/día y tu RUC.
2. El equipo comercial te lleva por onboarding tipo BaaS (KYC/PLAFT, contrato, alta técnica). No hay sandbox self-service públicamente documentado como el de TAYPI; solicita explícitamente credenciales de pruebas antes de firmar producción.
3. Una vez tengas endpoint y credenciales reales de LigoPay, replica exactamente el mismo patrón que usaste con TAYPI:
   - Un `ligoService.js` con su propio esquema de firma/autenticación (confírmalo con tu contacto técnico de Ligo, ya que no está publicado como el de TAYPI).
   - Un endpoint `POST /webhooks/ligo` con su propia verificación de firma.
   - Reutiliza el mismo modelo `Payment` (ya tiene `provider: LIGO` contemplado) y la misma función `applyPaymentStatus`.
4. Lógica de fallback automático en `POST /orders/:id/pay`: si `createTaypiPayment` lanza error (timeout, 5xx, caída del servicio), intenta `createLigoPayment` antes de degradar a manual.

```js
async function createPaymentWithFallback(order) {
  try {
    return await createTaypiPayment(order);
  } catch (taypiErr) {
    console.error('TAYPI falló, probando Ligo', taypiErr);
    try {
      return await createLigoPayment(order); // implementar cuando tengas acceso Nivel A
    } catch (ligoErr) {
      console.error('Ligo también falló, degradando a manual', ligoErr);
      return await createManualPayment(order); // Nivel B
    }
  }
}
```

### 7.2 Nivel B — contingencia manual inmediata (día 1, sin depender de aprobación comercial)

Mientras no tengas Nivel A activo, tu contingencia real es operativa, no técnica:

1. El cajero tiene a mano (impreso o en la app de Ligo/Yape Negocio en un dispositivo de respaldo) un QR **estático** de cobro.
2. El sistema crea un `Payment` con `provider: MANUAL`, `status: PENDING`, sin `qrImage` propio — solo referencia visual al monto que el cajero debe verificar.
3. El cliente paga por su cuenta (digitando el monto en su app, ya que el QR estático no lo trae fijado — mismo límite que señalaba el informe original).
4. El cajero **confirma manualmente** en el sistema (botón "Confirmar pago manual") tras verificar en la app bancaria/Yape que el abono llegó. Este paso debe:
   - Requerir un usuario autenticado con permiso específico (no cualquier mesero).
   - Registrar `confirmedBy` y `confirmedAt` para auditoría (agrega estos campos a `Payment` si activas este flujo).
   - Generar una alerta/reporte diario de "pagos confirmados manualmente" para que administración los revise contra el estado de cuenta real — es el único punto donde puede colarse un error humano o fraude, y por eso debe quedar trazado aparte de los pagos automáticos.

```prisma
model Payment {
  // ...campos anteriores
  confirmedBy   String? // userId del cajero que confirmó manualmente
  confirmedAt   DateTime?
}
```

---

## 8. Checklist de producción

- [ ] Webhook `TAYPI_SECRET_KEY` distinto en sandbox y producción; nunca mezclar.
- [ ] Verificación de firma HMAC activa y confirmada contra el algoritmo exacto documentado en tu panel TAYPI (no asumas el patrón de la sección 3.1 sin validarlo con un webhook de prueba real).
- [ ] Idempotency-Key único por intento de cobro (usa UUID v4, guárdalo antes de llamar a la API).
- [ ] Comparación de monto webhook vs. monto de la orden antes de marcar `COMPLETED`.
- [ ] Manejo explícito de `expired`, `cancelled`, `failed`, `rejected`, no solo `completed`.
- [ ] Job de polling de respaldo activo para pagos `PENDING` (por si el webhook no llega).
- [ ] `WebhookLog` guardando payloads crudos para auditoría/conciliación diaria.
- [ ] Ruta de webhook con `express.raw()` montada **antes** del `express.json()` global.
- [ ] HTTPS/TLS en producción para el `webhook_url` registrado en TAYPI.
- [ ] Flujo Nivel B (manual) probado y con permisos restringidos + trazabilidad de quién confirma.
- [ ] Solicitud comercial a LigoPay iniciada con anticipación (no es integración de un día).
- [ ] Conciliación diaria automatizada: cruzar `Payment.status = COMPLETED` contra reportes de TAYPI/tu banco.

---

## 9. Fuentes consultadas

- TAYPI — Developers (API REST, Checkout.js, webhooks, HMAC, idempotencia): https://taypi.pe/desarrolladores
- TAYPI — Guía de webhooks en tiempo real: https://taypi.pe/blog/guia-completa-webhooks-pagos-tiempo-real/
- TAYPI — Cómo funciona la interoperabilidad QR BCRP: https://taypi.pe/blog/como-funciona-interoperabilidad-qr-bcrp/
- LigoPay — Producto y modalidades de conexión (API, Host to Host, Web): https://ligopay.pe/
- Ligo — QR interoperable persona natural / mypes (LigoPay): https://ligo.pe/qr-ligo/

**Nota:** al igual que en el informe base, las comisiones y detalles exactos de firma/algoritmo de cada proveedor deben confirmarse en el panel autenticado o con soporte técnico directo antes de comprometer producción — la documentación pública no siempre expone el 100% del detalle criptográfico o de pricing.
