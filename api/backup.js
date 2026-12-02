import {
  applyCors,
  checkRateLimit,
  clearAuthFailures,
  getClientIp,
  getSessionSecret,
  recordAuthFailure,
  verifyPassword,
  verifySessionCookie,
  waitMs
} from './_security.js';

const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

function mergeTombstoneMaps(localMap, cloudMap, now) {
  const merged = {};
  const sources = [cloudMap, localMap];
  for (const src of sources) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const [id, rawTs] of Object.entries(src)) {
      const ts = Number(rawTs);
      if (!id || !Number.isFinite(ts) || ts <= 0) continue;
      if (now - ts > TOMBSTONE_TTL_MS) continue;
      if (!merged[id] || ts > merged[id]) {
        merged[id] = ts;
      }
    }
  }
  return merged;
}

// Función para fusionar de forma no destructiva la base de datos local y la de la nube
export function mergeDatabases(localData, cloudData, now = Date.now()) {
  const safeLocal = localData && typeof localData === 'object' ? localData : {};
  const deletedLinks = mergeTombstoneMaps(
    safeLocal.deletedLinks,
    cloudData && typeof cloudData === 'object' ? cloudData.deletedLinks : null,
    now
  );
  const deletedCampaigns = mergeTombstoneMaps(
    safeLocal.deletedCampaigns,
    cloudData && typeof cloudData === 'object' ? cloudData.deletedCampaigns : null,
    now
  );

  if (!cloudData || typeof cloudData !== 'object') {
    const localLinksFiltered = (Array.isArray(safeLocal.links) ? safeLocal.links : []).filter((l) => {
      if (!l || !l.code) return false;
      const delTs = deletedLinks[l.code];
      if (!delTs) return true;
      const itemTs = Number(l.updated_at || l.created_at || 0);
      if (itemTs > delTs) {
        delete deletedLinks[l.code];
        return true;
      }
      return false;
    });

    const localCampaignsFiltered = (Array.isArray(safeLocal.campaigns) ? safeLocal.campaigns : []).filter((c) => {
      if (!c || !c.id) return false;
      const delTs = deletedCampaigns[c.id];
      if (!delTs) return true;
      const itemTs = Number(c.updated_at || c.created_at || 0);
      if (itemTs > delTs) {
        delete deletedCampaigns[c.id];
        return true;
      }
      return false;
    });

    return {
      links: localLinksFiltered,
      campaigns: localCampaignsFiltered,
      settings: safeLocal.settings || {},
      deletedLinks,
      deletedCampaigns,
      timestamp: now
    };
  }

  const cloudLinks = Array.isArray(cloudData.links) ? cloudData.links : [];
  const localLinks = Array.isArray(safeLocal.links) ? safeLocal.links : [];

  const mergedLinksMap = new Map();

  // 1. Cargar enlaces de la nube como punto de partida
  for (const cLink of cloudLinks) {
    if (!cLink || !cLink.code) continue;
    mergedLinksMap.set(cLink.code, { ...cLink });
  }

  // 2. Fusionar con enlaces locales
  for (const lLink of localLinks) {
    if (!lLink || !lLink.code) continue;

    if (!mergedLinksMap.has(lLink.code)) {
      // Enlace nuevo creado en local
      mergedLinksMap.set(lLink.code, { ...lLink });
    } else {
      // El enlace existe en ambos lados: combinar visitas sin duplicados
      const existing = mergedLinksMap.get(lLink.code);
      const visitsMap = new Map();

      const existingVisits = Array.isArray(existing.visits) ? existing.visits : [];
      const localVisits = Array.isArray(lLink.visits) ? lLink.visits : [];

      for (const v of existingVisits) {
        if (v && v.timestamp) visitsMap.set(v.timestamp, v);
      }
      for (const v of localVisits) {
        if (v && v.timestamp) visitsMap.set(v.timestamp, v);
      }

      const mergedVisits = Array.from(visitsMap.values()).sort((a, b) => b.timestamp - a.timestamp);
      const maxClicks = Math.max(mergedVisits.length, existing.clicks || 0, lLink.clicks || 0);

      // Prevalecen los metadatos del registro más reciente (o local en caso de empate)
      const cloudUpdatedAt = Number(existing.updated_at || existing.created_at || 0);
      const localUpdatedAt = Number(lLink.updated_at || lLink.created_at || 0);
      const baseRecord = localUpdatedAt >= cloudUpdatedAt
        ? { ...existing, ...lLink }
        : { ...lLink, ...existing };

      mergedLinksMap.set(lLink.code, {
        ...baseRecord,
        clicks: maxClicks,
        visits: mergedVisits
      });
    }
  }

  // Aplicar tombstones de enlaces
  for (const [code, link] of mergedLinksMap.entries()) {
    const delTs = deletedLinks[code];
    if (!delTs) continue;
    const itemTs = Number(link.updated_at || link.created_at || 0);
    if (itemTs > delTs) {
      delete deletedLinks[code];
    } else {
      mergedLinksMap.delete(code);
    }
  }

  // 3. Fusionar campañas por ID único
  const cloudCampaigns = Array.isArray(cloudData.campaigns) ? cloudData.campaigns : [];
  const localCampaigns = Array.isArray(safeLocal.campaigns) ? safeLocal.campaigns : [];
  const campaignsMap = new Map();

  for (const c of cloudCampaigns) {
    if (c && c.id) campaignsMap.set(c.id, c);
  }
  for (const c of localCampaigns) {
    if (!c || !c.id) continue;
    if (!campaignsMap.has(c.id)) {
      campaignsMap.set(c.id, c);
    } else {
      const existing = campaignsMap.get(c.id);
      const cloudTs = Number(existing.updated_at || existing.created_at || 0);
      const localTs = Number(c.updated_at || c.created_at || 0);
      campaignsMap.set(c.id, localTs >= cloudTs ? { ...existing, ...c } : { ...c, ...existing });
    }
  }

  // Aplicar tombstones de campañas
  for (const [id, camp] of campaignsMap.entries()) {
    const delTs = deletedCampaigns[id];
    if (!delTs) continue;
    const itemTs = Number(camp.updated_at || camp.created_at || 0);
    if (itemTs > delTs) {
      delete deletedCampaigns[id];
    } else {
      campaignsMap.delete(id);
    }
  }

  // 4. Fusionar ajustes
  const settings = {
    ...(cloudData.settings || {}),
    ...(safeLocal.settings || {})
  };

  return {
    links: Array.from(mergedLinksMap.values()),
    campaigns: Array.from(campaignsMap.values()),
    settings,
    deletedLinks,
    deletedCampaigns,
    timestamp: now
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  // CORS restrictivo al mismo origen o ALLOWED_ORIGIN
  const corsAllowed = applyCors(req, res, {
    methods: 'GET, POST, OPTIONS',
    allowHeaders: 'Content-Type, x-backup-password',
    allowCredentials: true
  });

  if (!corsAllowed) {
    return res.status(403).json({ error: 'Origen no autorizado.' });
  }

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // 1. Validar secreto y contraseña del servidor antes de operar
  const passwordEnv = process.env.BACKUP_PASSWORD;
  const sessionSecret = getSessionSecret();

  if (!passwordEnv || !sessionSecret) {
    console.error('Falta BACKUP_PASSWORD en las variables de entorno.');
    return res.status(500).json({
      error: 'Configuración de seguridad incompleta en el servidor.'
    });
  }

  // 2. Autenticación por cookie HttpOnly o cabecera x-backup-password en tiempo constante
  const hasValidCookie = verifySessionCookie(req, sessionSecret);
  if (!hasValidCookie) {
    const requestPassword = req.headers['x-backup-password'];
    if (typeof requestPassword !== 'string' || !requestPassword) {
      return res.status(401).json({ error: 'Sesión no iniciada o expirada. Acceso no autorizado.' });
    }

    const ip = getClientIp(req);
    const rate = checkRateLimit(ip);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: 'Demasiados intentos fallidos. Espera unos minutos antes de volver a intentarlo.'
      });
    }

    if (!verifyPassword(requestPassword, passwordEnv)) {
      recordAuthFailure(ip);
      await waitMs(300);
      return res.status(401).json({ error: 'Contraseña de seguridad incorrecta. Acceso no autorizado.' });
    }

    clearAuthFailures(ip);
  }

  // 3. Validar configuración de almacenamiento en GitHub solo tras autenticar
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPO;
  const filePath = process.env.BACKUP_FILE_PATH || 'backup.json';

  if (!token || !repo) {
    console.error('Faltan variables de entorno críticas: GITHUB_TOKEN o GITHUB_REPO');
    return res.status(500).json({
      error: 'Configuración incompleta en el servidor. Faltan variables de entorno.'
    });
  }

  const githubUrl = `https://api.github.com/repos/${repo}/contents/${filePath}`;

  // Cabeceras comunes para la API de GitHub
  const headersCommon = {
    'Authorization': `token ${token}`,
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'GooShort-Vercel-Backup-Function'
  };

  // --- MANEJO DE GET (RESTAURAR) ---
  if (req.method === 'GET') {
    try {
      const response = await fetch(githubUrl, {
        method: 'GET',
        headers: headersCommon
      });

      if (response.status === 404) {
        return res.status(404).json({ error: 'No se encontró ningún archivo de respaldo en la nube.' });
      }

      if (!response.ok) {
        const errText = await response.text();
        console.error(`Error de GitHub API (GET): ${response.status} - ${errText}`);
        return res.status(502).json({ error: 'No se pudo consultar el archivo de respaldo en la nube.' });
      }

      const data = await response.json();
      
      // Decodificar Base64 de GitHub a UTF-8 string
      const decodedContent = Buffer.from(data.content, 'base64').toString('utf-8');
      let parsedData;
      try {
        parsedData = JSON.parse(decodedContent);
      } catch (e) {
        return res.status(500).json({ error: 'El archivo de respaldo en la nube no tiene un formato JSON válido.' });
      }

      return res.status(200).json(parsedData);

    } catch (error) {
      console.error('Error al restaurar:', error);
      return res.status(500).json({ error: 'Error interno al consultar el respaldo en la nube.' });
    }
  }

  // --- MANEJO DE POST (FUSIÓN Y RESPALDO INTELIGENTE) ---
  if (req.method === 'POST') {
    try {
      const backupData = req.body;
      if (!backupData || typeof backupData !== 'object') {
        return res.status(400).json({ error: 'El cuerpo de la petición debe contener los datos de respaldo en formato JSON.' });
      }

      // A. Consultar si el archivo ya existe en GitHub para obtener su contenido y SHA
      let currentSha = null;
      let cloudData = null;

      const getResponse = await fetch(githubUrl, {
        method: 'GET',
        headers: headersCommon
      });

      if (getResponse.ok) {
        const currentFileData = await getResponse.json();
        currentSha = currentFileData.sha;
        try {
          const decodedContent = Buffer.from(currentFileData.content, 'base64').toString('utf-8');
          cloudData = JSON.parse(decodedContent);
        } catch (e) {
          console.warn('El archivo de respaldo existente en GitHub no pudo parsearse como JSON.');
        }
      } else if (getResponse.status !== 404) {
        const errText = await getResponse.text();
        console.error(`Error al verificar existencia del archivo en GitHub: ${getResponse.status} - ${errText}`);
        return res.status(502).json({ error: 'No se pudo consultar el respaldo previo en la nube.' });
      }

      // B. Fusión inteligente bidireccional (Smart Merge)
      const mergedData = mergeDatabases(backupData, cloudData);

      // C. Codificar el nuevo contenido JSON a Base64
      const stringifiedData = JSON.stringify(mergedData, null, 2);
      const base64Content = Buffer.from(stringifiedData, 'utf-8').toString('base64');

      // D. Guardar archivo consolidado en GitHub
      const putBody = {
        message: `Sync: Sincronización y fusión inteligente - ${new Date().toLocaleString('es-ES')}`,
        content: base64Content
      };
      if (currentSha) {
        putBody.sha = currentSha;
      }

      const putResponse = await fetch(githubUrl, {
        method: 'PUT',
        headers: {
          ...headersCommon,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(putBody)
      });

      if (!putResponse.ok) {
        const errText = await putResponse.text();
        console.error(`Error de GitHub API (PUT): ${putResponse.status} - ${errText}`);
        return res.status(502).json({ error: 'No se pudo guardar el respaldo en la nube.' });
      }

      return res.status(200).json({
        message: 'Base de datos sincronizada y fusionada correctamente en la nube.',
        data: mergedData
      });

    } catch (error) {
      console.error('Error al sincronizar y respaldar:', error);
      return res.status(500).json({ error: 'Error interno al sincronizar el respaldo en la nube.' });
    }
  }

  // Si no es GET, POST o OPTIONS
  return res.status(405).json({ error: `Método ${req.method} no permitido.` });
}
