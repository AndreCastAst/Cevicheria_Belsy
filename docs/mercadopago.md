# Integración de Yape mediante Mercado Pago (Proyecto Existente)

## Objetivo

Integrar **Yape como método de pago** utilizando **Mercado Pago Checkout API**, de manera que el pago se registre automáticamente en el sistema y el estado del pedido se actualice sin intervención manual.

---

# Arquitectura del flujo

```text
Cliente
   │
   ▼
Proyecto Web (Frontend)
   │
   ▼
Selecciona "Pagar con Yape"
   │
   ▼
SDK de Mercado Pago
   │
   ▼
Usuario ingresa:
- Número de celular
- Código OTP de Yape
   │
   ▼
Mercado Pago procesa el pago
   │
   ▼
Backend del proyecto
   │
   ▼
API de Mercado Pago
   │
   ▼
Pago aprobado
   │
   ▼
Webhook de Mercado Pago
   │
   ▼
Actualizar Base de Datos
   │
   ▼
Pedido = PAGADO
```

---

# Requisitos

Se asume que el proyecto ya cuenta con:

- Base de datos implementada.
- Sistema de autenticación (si aplica).
- Gestión de pedidos o compras.
- Backend funcionando.
- Frontend desarrollado.

La integración solo añadirá el proceso de pago mediante Mercado Pago.

---

# Paso 1. Crear la aplicación en Mercado Pago

1. Crear una cuenta de Mercado Pago (si aún no existe).
2. Ingresar al portal de desarrolladores.
3. Crear una aplicación.
4. Obtener las credenciales:

- Public Key
- Access Token

La **Public Key** se utilizará únicamente en el frontend.

El **Access Token** se utilizará únicamente en el backend.

---

# Paso 2. Adaptar la base de datos existente

No es necesario crear nuevas tablas si ya existe una tabla de pedidos.

Solo verificar que exista información suficiente para almacenar el pago.

Ejemplo:

| Campo | Descripción |
|--------|-------------|
| id | Pedido |
| estado | Pendiente / Pagado |
| payment_id | ID del pago en Mercado Pago |
| fecha_pago | Fecha de confirmación |
| metodo_pago | Yape |

Si alguno de estos campos no existe, puede añadirse mediante una migración.

---

# Paso 3. Integración en el Frontend

Instalar el SDK de Mercado Pago.

Inicializarlo:

```javascript
const mp = new MercadoPago("PUBLIC_KEY");
```

Agregar un botón:

```
Pagar con Yape
```

Cuando el usuario presione el botón:

1. Ingresa su número de celular.
2. Ingresa el código OTP generado por Yape.
3. Mercado Pago genera un **token**.

Ese token representa la autorización del usuario para realizar el pago.

El token debe enviarse al backend.

---

# Paso 4. Crear el pago desde el Backend

El backend recibirá una solicitud similar a:

```json
{
  "token": "...",
  "amount": 120.50,
  "orderId": 1001
}
```

Con el **Access Token** se realiza la petición a la API de Mercado Pago para crear el pago.

Respuesta esperada:

```json
{
  "id": 987654321,
  "status": "approved",
  "status_detail": "accredited"
}
```

Aunque el estado pueda ser `approved`, la actualización definitiva del pedido debe realizarse tras recibir el webhook.

---

# Paso 5. Configurar el Webhook

Mercado Pago notificará automáticamente cuando cambie el estado de un pago.

Ejemplo:

```
https://midominio.com/api/webhook/mercadopago
```

Cuando se confirme un pago, Mercado Pago enviará un POST como:

```json
{
  "type": "payment",
  "data": {
    "id": "987654321"
  }
}
```

---

# Paso 6. Consultar el estado del pago

Al recibir el webhook:

1. Obtener el `payment_id`.
2. Consultar la API de Mercado Pago.
3. Verificar el estado real del pago.

Ejemplo:

```json
{
  "id":987654321,
  "status":"approved",
  "transaction_amount":120.50
}
```

---

# Paso 7. Actualizar la base de datos

Si el estado es:

```
approved
```

Actualizar el pedido correspondiente.

Ejemplo:

```sql
UPDATE pedidos
SET
    estado = 'Pagado',
    payment_id = '987654321',
    metodo_pago = 'Yape',
    fecha_pago = NOW()
WHERE id = 1001;
```

Si el proyecto utiliza un ORM (Entity Framework, Hibernate, Sequelize, Prisma, etc.), esta actualización deberá realizarse mediante las entidades correspondientes en lugar de SQL directo.

---

# Paso 8. Acciones posteriores

Después de actualizar el pedido pueden ejecutarse procesos adicionales:

- Confirmar la compra.
- Enviar correo de confirmación.
- Enviar mensaje por WhatsApp.
- Generar comprobante.
- Liberar acceso al producto o servicio.
- Actualizar inventario.

---

# Flujo completo

```text
Cliente
    │
Selecciona Yape
    │
Ingresa celular
    │
Ingresa OTP
    │
Mercado Pago valida
    │
Backend crea el pago
    │
Mercado Pago procesa
    │
Webhook
    │
Backend consulta el pago
    │
Estado = approved
    │
Actualizar pedido existente
    │
Enviar confirmación
```

---

# Recomendaciones

- Nunca exponer el **Access Token** en el frontend.
- Utilizar HTTPS en producción.
- Verificar la autenticidad de los webhooks mediante la firma enviada por Mercado Pago.
- Evitar procesar dos veces el mismo webhook almacenando el `payment_id`.
- Registrar eventos y errores para facilitar la auditoría y el soporte.
- Realizar pruebas en el entorno Sandbox antes de habilitar el entorno de producción.

---

# Resumen

La integración se incorpora sobre el proyecto existente sin modificar su arquitectura principal.

El flujo consiste en:

1. El usuario selecciona **Yape**.
2. El frontend obtiene el token mediante el SDK de Mercado Pago.
3. El backend crea el pago usando el Access Token.
4. Mercado Pago procesa la transacción.
5. El webhook notifica el resultado.
6. El backend consulta el estado del pago.
7. Se actualiza el pedido existente en la base de datos.
8. Se ejecutan las acciones posteriores (notificaciones, inventario, etc.).

Con esta integración, el sistema registra automáticamente los pagos realizados con Yape y mantiene sincronizado el estado de los pedidos sin necesidad de validaciones manuales.