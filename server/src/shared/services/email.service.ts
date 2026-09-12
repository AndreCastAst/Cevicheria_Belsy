const { RESEND_API_KEY } = process.env;

let enabled = false;

export function initEmailService() {
  if (!RESEND_API_KEY) {
    console.warn('[EMAIL] RESEND_API_KEY no configurado, servicio de email deshabilitado.');
    return;
  }
  enabled = true;
  console.log('[EMAIL] Service initialized (Resend)');
}

// Se usa la API HTTP de Resend (puerto 443) en vez de SMTP directo: Railway
// bloquea el tráfico SMTP saliente (puertos 25/465/587) por completo, incluso
// forzando IPv4, así que cualquier proveedor SMTP tradicional falla ahí.
export async function sendPasswordResetEmail(
  to: string,
  username: string,
  resetLink: string,
): Promise<boolean> {
  if (!enabled) {
    console.warn('[EMAIL] Servicio no inicializado, no se envía el email.');
    return false;
  }
  try {
    const html = `
      <h2>Recuperación de Contraseña</h2>
      <p>Hola <strong>${username}</strong>,</p>
      <p>Recibimos una solicitud para restablecer tu contraseña.</p>
      <p>
        <a href="${resetLink}" style="display:inline-block;padding:10px 20px;background-color:#1f2937;color:#fff;text-decoration:none;border-radius:5px;">
          Cambiar Contraseña
        </a>
      </p>
      <p>O copia este enlace en tu navegador:</p>
      <p><code>${resetLink}</code></p>
      <p>Este enlace expira en 15 minutos.</p>
      <p>Si no solicitaste este cambio, ignora este email.</p>
    `;
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'Cevichería Belsy <onboarding@resend.dev>',
        to: [to],
        subject: 'Recuperación de Contraseña - Cevichería Belsy',
        html,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`Resend respondió ${response.status}: ${errorBody}`);
    }

    console.log('[EMAIL] Reset email sent to:', to);
    return true;
  } catch (err) {
    console.error('[EMAIL] Error sending reset email:', err);
    return false;
  }
}
