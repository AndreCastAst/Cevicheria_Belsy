import nodemailer from 'nodemailer';
import dns from 'dns';

const { GMAIL_USER, GMAIL_APP_PASSWORD } = process.env;

let enabled = false;

export function initEmailService() {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD) {
    console.warn('[EMAIL] Gmail credentials not configured, email service disabled.');
    return;
  }
  enabled = true;
  console.log('[EMAIL] Service initialized with:', GMAIL_USER);
}

// Nodemailer resuelve smtp.gmail.com a IPv4 e IPv6 y elige una dirección al azar
// para conectarse; en Railway el tráfico IPv6 de salida no está enrutado, así que
// cuando le toca una dirección IPv6 la conexión falla con ENETUNREACH. Para
// evitarlo, resolvemos nosotros mismos solo el registro A (IPv4) y nos conectamos
// directo a esa IP, indicando el hostname real vía "servername" para que el
// certificado TLS siga validando correctamente.
async function resolveGmailSmtpIpv4(): Promise<string | null> {
  try {
    const addresses = await dns.promises.resolve4('smtp.gmail.com');
    if (addresses[0]) return addresses[0];
  } catch {
    // Algunas redes bloquean consultas DNS crudas (resolve4); se intenta lookup nativo.
  }
  try {
    const { address } = await dns.promises.lookup('smtp.gmail.com', { family: 4 });
    return address;
  } catch (err) {
    console.warn('[EMAIL] No se pudo resolver IPv4 de smtp.gmail.com, se usa el hostname:', err);
    return null;
  }
}

async function createGmailTransporter() {
  const host = (await resolveGmailSmtpIpv4()) ?? 'smtp.gmail.com';
  return nodemailer.createTransport({
    host,
    port: 465,
    secure: true,
    tls: { servername: 'smtp.gmail.com' },
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_APP_PASSWORD,
    },
  });
}

export async function sendPasswordResetEmail(
  to: string,
  username: string,
  resetLink: string,
): Promise<boolean> {
  if (!enabled) {
    console.warn('[EMAIL] Transporter not initialized, skipping email.');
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
    const transporter = await createGmailTransporter();
    await transporter.sendMail({
      from: GMAIL_USER,
      to,
      subject: 'Recuperación de Contraseña - Cevichería Belsy',
      html,
    });
    console.log('[EMAIL] Reset email sent to:', to);
    return true;
  } catch (err) {
    console.error('[EMAIL] Error sending reset email:', err);
    return false;
  }
}
