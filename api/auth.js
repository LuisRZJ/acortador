import {
  applyCors,
  buildClearSessionCookie,
  buildSessionCookie,
  checkRateLimit,
  clearAuthFailures,
  createSessionToken,
  getClientIp,
  getSessionSecret,
  recordAuthFailure,
  verifyPassword,
  verifySessionCookie,
  waitMs
} from './_security.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  const corsAllowed = applyCors(req, res, {
    methods: 'GET, POST, DELETE, OPTIONS',
    allowHeaders: 'Content-Type',
    allowCredentials: true
  });

  if (!corsAllowed) {
    return res.status(403).json({ error: 'Origen no autorizado.' });
  }

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const passwordEnv = process.env.BACKUP_PASSWORD;
  const sessionSecret = getSessionSecret();

  if (!passwordEnv || !sessionSecret) {
    console.error('Falta BACKUP_PASSWORD en las variables de entorno del servidor.');
    return res.status(500).json({ error: 'Configuración de seguridad incompleta en el servidor.' });
  }

  // --- Verificar estado de sesión ---
  if (req.method === 'GET') {
    const authenticated = verifySessionCookie(req, sessionSecret);
    return res.status(200).json({ authenticated });
  }

  // --- Cerrar sesión (expirar cookie HttpOnly) ---
  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', buildClearSessionCookie(req));
    return res.status(200).json({ authenticated: false });
  }

  // --- Iniciar sesión y emitir cookie HttpOnly ---
  if (req.method === 'POST') {
    const ip = getClientIp(req);
    const rate = checkRateLimit(ip);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: 'Demasiados intentos fallidos. Espera unos minutos antes de volver a intentarlo.'
      });
    }

    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (!verifyPassword(password, passwordEnv)) {
      recordAuthFailure(ip);
      await waitMs(300);
      return res.status(401).json({ error: 'Contraseña de seguridad incorrecta. Acceso no autorizado.' });
    }

    clearAuthFailures(ip);
    const token = createSessionToken(sessionSecret);
    res.setHeader('Set-Cookie', buildSessionCookie(token, req));
    return res.status(200).json({ authenticated: true });
  }

  return res.status(405).json({ error: `Método ${req.method} no permitido.` });
}
