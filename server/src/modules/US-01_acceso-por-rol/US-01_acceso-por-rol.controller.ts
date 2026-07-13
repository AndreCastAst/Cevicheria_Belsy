import { Request, Response } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../../lib/prisma';
import { sendPasswordResetEmail } from '../../shared/services/email.service';

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export async function login(req: Request, res: Response): Promise<void> {
  try {
    const result = loginSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.flatten() });
      return;
    }
    const { username, password } = result.data;

    const user = await prisma.user.findUnique({ where: { username } });
    if (!user || user.status === 'INACTIVE') {
      res.status(401).json({ error: 'Credenciales incorrectas' });
      return;
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Credenciales incorrectas' });
      return;
    }

    const token = jwt.sign(
      { userId: user.id, username: user.username, role: user.role },
      process.env.JWT_SECRET!,
      { expiresIn: '30m' },
    );

    res.json({ token, role: user.role, username: user.username });
  } catch {
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

export async function logout(_req: Request, res: Response): Promise<void> {
  res.status(200).json({ message: 'Sesión cerrada' });
}

// ─── Recuperación de contraseña para admin ─────────────────────────

const resetRequestSchema = z.object({
  username: z.string().min(1),
});

const resetConfirmSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(6),
});

export async function requestPasswordReset(req: Request, res: Response): Promise<void> {
  try {
    const result = resetRequestSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: 'Usuario requerido' });
      return;
    }

    const { username } = result.data;
    const user = await prisma.user.findUnique({ where: { username } });

    const successMessage = 'Si la cuenta existe, se envió un email de recuperación. Revisa tu bandeja de entrada.';

    // Solo procesar si el usuario es admin, está activo y tiene email registrado
    if (!user || user.role !== 'ADMIN' || user.status === 'INACTIVE' || !user.email) {
      res.status(200).json({ message: successMessage });
      return;
    }

    // Generar token JWT de reset con 15 min de expiración
    const resetToken = jwt.sign(
      { userId: user.id, username: user.username, type: 'password_reset' },
      process.env.JWT_SECRET!,
      { expiresIn: '15m' },
    );

    const resetLink = `${process.env.CLIENT_URL || 'http://localhost:3001'}/Login/recuperar-contrasena.html?token=${resetToken}`;

    await sendPasswordResetEmail(user.email, username, resetLink);

    // Siempre retornar el mismo mensaje, incluso si el email falla (por seguridad)
    res.status(200).json({ message: successMessage });
  } catch {
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

export async function confirmPasswordReset(req: Request, res: Response): Promise<void> {
  try {
    const result = resetConfirmSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: 'Token y nueva contraseña requeridos' });
      return;
    }

    const { token, newPassword } = result.data;

    let decoded: any;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET!);
    } catch {
      res.status(401).json({ error: 'Token inválido o expirado' });
      return;
    }

    if (decoded.type !== 'password_reset') {
      res.status(401).json({ error: 'Token no es válido para reset de contraseña' });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: decoded.userId } });
    if (!user || user.role !== 'ADMIN') {
      res.status(401).json({ error: 'Usuario no encontrado o no es admin' });
      return;
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });

    res.status(200).json({ message: 'Contraseña actualizada correctamente. Inicia sesión con tu nueva contraseña.' });
  } catch {
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// -EDITADOv2 (habilitado login de ADMIN para Had-02)
