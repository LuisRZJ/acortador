import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = process.env.PORT || 3000;
const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

const server = http.createServer(async (req, res) => {
  for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(header, value);
  }

  // Emulación de helpers de entorno serverless (Vercel)
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (data) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(data));
    return res;
  };

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost:' + PORT}`);
  const pathname = decodeURIComponent(parsedUrl.pathname);

  // Manejo de endpoints API locales (/api/auth, /api/backup, /api/redirect)
  if (pathname.startsWith('/api/')) {
    req.query = Object.fromEntries(parsedUrl.searchParams.entries());

    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      const chunks = [];
      let totalBytes = 0;
      let tooLarge = false;

      for await (const chunk of req) {
        totalBytes += chunk.length;
        if (totalBytes > MAX_BODY_BYTES) {
          tooLarge = true;
          break;
        }
        chunks.push(chunk);
      }

      if (tooLarge) {
        return res.status(413).json({ error: 'El tamaño de la petición supera el límite permitido.' });
      }

      const body = Buffer.concat(chunks).toString('utf-8');
      try {
        req.body = body ? JSON.parse(body) : {};
      } catch (e) {
        req.body = body;
      }
    }

    try {
      if (pathname === '/api/auth') {
        const authModule = await import('./api/auth.js?t=' + Date.now());
        return await authModule.default(req, res);
      }
      if (pathname === '/api/backup') {
        const backupModule = await import('./api/backup.js?t=' + Date.now());
        return await backupModule.default(req, res);
      }
      if (pathname === '/api/redirect') {
        const redirectModule = await import('./api/redirect.js?t=' + Date.now());
        return await redirectModule.default(req, res);
      }
      return res.status(404).json({ error: 'Endpoint API no encontrado.' });
    } catch (err) {
      console.error('Error al ejecutar API local:', err);
      return res.status(500).json({ error: 'Error interno en la API local.' });
    }
  }

  // Manejo de archivos estáticos y SPA Fallback con protección contra path traversal
  const requestedRelative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(__dirname);
  const filePath = path.resolve(resolvedRoot, requestedRelative);

  if (filePath !== resolvedRoot && !filePath.startsWith(resolvedRoot + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Acceso denegado');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (!err && stats.isFile()) {
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType });
      fs.createReadStream(filePath).pipe(res);
    } else {
      // Fallback SPA (rutas SPA internas como /gestion, /analiticas, /campanas, /ajustes o códigos cortos /:code)
      const indexPath = path.join(__dirname, 'index.html');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(indexPath).pipe(res);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Vista previa activa en: http://localhost:${PORT}`);
});
