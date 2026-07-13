import nodemailer from 'nodemailer';

const { GMAIL_USER, GMAIL_APP_PASSWORD } = process.env;

let transporter: nodemailer.Transporter | null = null;

export function initEmailService() {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD) {
    console.warn('[EMAIL] Gmail credentials not configured, email service disabled.');
    return;
  }
  transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_APP_PASSWORD,
    },
  });
  console.log('[EMAIL] Service initialized with:', GMAIL_USER);
}

export async function sendPasswordResetEmail(
  to: string,
  username: string,
  resetLink: string,
): Promise<boolean> {
  if (!transporter) {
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
