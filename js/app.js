import { initDB, getLink, incrementClicks, saveLink } from './db.js';
import { renderGenerationView } from './components/generationView.js';
import { renderManagementView } from './components/managementView.js';
import { renderAnalyticsView } from './components/analyticsView.js';
import { renderCampaignsView } from './components/campaignsView.js';
import { renderSettingsView, syncWithCloud } from './components/settingsView.js';
import { parseMarkdown, escapeHTML, isValidHttpUrl } from './utils/markdown.js';

// Enlaces críticos blindados con destino garantizado
const CRITICAL_BLINDED_LINKS = {
  'W0DaR': 'https://docs.google.com/forms/d/e/1FAIpQLSf7mQPM3DIWd4qXDI030yxu886gErpvJ8RHAzuz0XGDAj0NvA/viewform'
};

// Elementos del DOM del layout
const appView = document.getElementById('app-router-view');
const themeToggle = document.getElementById('theme-toggle');
const themeIcon = document.getElementById('theme-icon');

// Configuración del Tema Oscuro/Claro
function initTheme() {
  const savedTheme = localStorage.getItem('theme');
  const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  
  if (savedTheme === 'dark' || (!savedTheme && systemPrefersDark)) {
    document.documentElement.setAttribute('data-theme', 'dark');
    themeIcon.textContent = 'light_mode';
  } else {
    document.documentElement.setAttribute('data-theme', 'light');
    themeIcon.textContent = 'dark_mode';
  }
}

themeToggle.addEventListener('click', () => {
  const currentTheme = document.documentElement.getAttribute('data-theme');
  if (currentTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', 'light');
    localStorage.setItem('theme', 'light');
    themeIcon.textContent = 'dark_mode';
  } else {
    document.documentElement.setAttribute('data-theme', 'dark');
    localStorage.setItem('theme', 'dark');
    themeIcon.textContent = 'light_mode';
  }
  window.dispatchEvent(new Event('theme-changed'));
});

// Escuchar cambios dinámicos del tema del sistema operativo para visitantes en modo redirección
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  const isRedirect = document.body.classList.contains('redirect-mode') || document.documentElement.classList.contains('redirect-mode');
  if (isRedirect) {
    document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
  }
});

// Guardia de Autenticación de Administrador (Estrategia estricta de bloqueo)
let isAuthModalOpen = false;
let currentViewCleanup = null;

function runViewCleanup() {
  if (typeof currentViewCleanup === 'function') {
    try {
      currentViewCleanup();
    } catch (e) {
      console.warn('Error al limpiar vista previa:', e);
    }
    currentViewCleanup = null;
  }
}

async function ensureAdminAuthenticated() {
  const legacyPassword = localStorage.getItem('cloud_backup_password');
  if (legacyPassword) {
    localStorage.removeItem('cloud_backup_password');
    sessionStorage.removeItem('cloud_backup_password');
  }

  try {
    const authRes = await fetch('/api/auth', {
      method: 'GET',
      credentials: 'same-origin'
    });
    if (authRes.ok) {
      const authData = await authRes.json();
      if (authData && authData.authenticated) {
        return true;
      }
    }
  } catch (e) {
    console.warn('No se pudo verificar la sesión actual:', e);
  }

  // Migración transparente única si había contraseña heredada en localStorage
  if (legacyPassword) {
    try {
      const migrateRes = await fetch('/api/auth', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: legacyPassword })
      });
      if (migrateRes.ok) {
        syncWithCloud(true).catch(err => console.warn('Sync inicial diferido:', err));
        return true;
      }
    } catch (e) {
      console.warn('No se pudo migrar la sesión heredada:', e);
    }
  }

  if (isAuthModalOpen) {
    return new Promise(() => {}); // Esperando desbloqueo
  }

  isAuthModalOpen = true;

  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'md-dialog-overlay';
    overlay.id = 'admin-auth-dialog-overlay';
    overlay.style.zIndex = '9999';
    overlay.style.backdropFilter = 'blur(8px)';
    overlay.style.backgroundColor = 'rgba(0, 0, 0, 0.7)';

    overlay.innerHTML = `
      <div class="md-dialog" style="max-width: 420px; padding: 28px; border-radius: 28px; box-shadow: var(--md-elevation-3); animation: scaleUp 300ms var(--md-transition-timing);">
        <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 8px;">
          <span class="material-symbols-outlined g-blue" style="font-size: 32px;">admin_panel_settings</span>
          <h3 class="md-dialog-title" style="margin: 0; font-size: 20px; font-weight: 500; color: var(--md-sys-color-on-surface);">Acceso de Administrador</h3>
        </div>
        <p style="font-size: 14px; color: var(--md-sys-color-on-surface-variant); line-height: 1.5; margin-bottom: 20px;">
          Para proteger la integridad de tus enlaces y sincronización con GitHub, ingresa la contraseña de seguridad para desbloquear la plataforma.
        </p>
        
        <form id="admin-auth-form" style="display: flex; flex-direction: column; gap: 16px;">
          <div class="outlined-text-field" id="admin-auth-field" style="margin: 0;">
            <input type="password" id="admin-auth-password" placeholder=" " required autofocus style="width: 100%; height: 56px; padding: 16px; border: 1px solid var(--md-sys-color-outline); border-radius: 8px; background: transparent; color: var(--md-sys-color-on-surface); font-family: var(--font-primary); font-size: 16px; outline: none;">
            <label for="admin-auth-password">Contraseña de seguridad</label>
            <div class="field-error-msg" id="admin-auth-error" style="margin-top: 4px;">Contraseña incorrecta. Inténtalo de nuevo.</div>
          </div>

          <div style="display: flex; justify-content: flex-end; margin-top: 8px;">
            <button type="submit" class="md-btn md-btn-primary" id="admin-auth-submit-btn" style="height: 48px; padding: 0 24px;">
              <span class="material-symbols-outlined">lock_open</span>
              Desbloquear panel
            </button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(overlay);

    const form = overlay.querySelector('#admin-auth-form');
    const input = overlay.querySelector('#admin-auth-password');
    const field = overlay.querySelector('#admin-auth-field');
    const submitBtn = overlay.querySelector('#admin-auth-submit-btn');

    input.focus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const enteredPass = input.value.trim();
      if (!enteredPass) return;

      submitBtn.disabled = true;
      const originalText = submitBtn.innerHTML;
      submitBtn.innerHTML = `<span class="md-spinner" style="width: 18px; height: 18px; border-width: 2px;"></span> Validando...`;
      field.classList.remove('error');

      const errorEl = overlay.querySelector('#admin-auth-error');
      if (errorEl) errorEl.textContent = 'Contraseña incorrecta. Inténtalo de nuevo.';

      try {
        const res = await fetch('/api/auth', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: enteredPass })
        });

        if (!res.ok) {
          let errBody = null;
          try { errBody = await res.json(); } catch (_) {}
          throw new Error(errBody?.error || 'Contraseña incorrecta. Inténtalo de nuevo.');
        }

        // Sincronización inicial silenciosa usando la cookie HttpOnly recién emitida
        syncWithCloud(true).catch(err => console.warn('Sync inicial diferido:', err));

        isAuthModalOpen = false;
        overlay.remove();
        resolve(true);

      } catch (err) {
        if (errorEl && err?.message) {
          errorEl.textContent = err.message;
        }
        field.classList.add('error');
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalText;
        input.focus();
        input.select();
      }
    });
  });
}

// Enrutador de la Aplicación SPA
async function router() {
  runViewCleanup();
  const path = window.location.pathname;

  // 1. Manejo de redirecciones de enlaces cortos
  // Si la ruta no es raíz, no es '/gestion', no es '/analiticas', no es '/ajustes', y no tiene extensión de archivo
  if (path !== '/' && path !== '/gestion' && path !== '/analiticas' && path !== '/campanas' && path !== '/ajustes' && !path.includes('.')) {
    // Activar modo redirección (ocultar barras de navegación para visitantes externos)
    document.body.classList.add('redirect-mode');
    
    // Detectar y aplicar el tema preferido del dispositivo del usuario (ignora localStorage de la app)
    const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-theme', systemPrefersDark ? 'dark' : 'light');

    const code = path.substring(1); // Remover la primera barra "/"
    const diagnosticLogs = [];
    const addLog = (stage, status, details = {}) => {
      diagnosticLogs.push({
        timestamp: new Date().toISOString(),
        stage,
        status,
        ...details
      });
    };

    addLog('INIT', 'INFO', {
      path,
      code,
      online: navigator.onLine,
      url: window.location.href
    });

    try {
      // 1. Buscar el código en la base de datos local (IndexedDB)
      let link = null;
      let fromCloud = false;

      addLog('LOCAL_DB', 'INFO', { message: 'Consultando almacén IndexedDB local...' });
      try {
        link = await getLink(code);
        if (link) {
          addLog('LOCAL_DB', 'SUCCESS', { message: 'Enlace localizado en IndexedDB local', target: link.original_url });
        } else {
          addLog('LOCAL_DB', 'WARNING', { message: 'Enlace no encontrado en IndexedDB local (esperado en modo incógnito o nuevos dispositivos)' });
        }
      } catch (dbErr) {
        addLog('LOCAL_DB', 'ERROR', { message: 'Excepción al consultar IndexedDB local', error: dbErr?.message || String(dbErr) });
      }

      // 2. Fallback a la nube (Serverless Function /api/redirect)
      if (!link) {
        addLog('CLOUD_API', 'INFO', {
          message: 'Iniciando consulta de contingencia a la API en la nube...',
          endpoint: `/api/redirect?code=${encodeURIComponent(code)}`
        });
        try {
          const startTime = performance.now();
          const cloudRes = await fetch(`/api/redirect?code=${encodeURIComponent(code)}`);
          const durationMs = Math.round(performance.now() - startTime);

          let cloudData = null;
          let rawSnippet = '';
          try {
            const rawText = await cloudRes.text();
            rawSnippet = rawText.substring(0, 200);
            cloudData = JSON.parse(rawText);
          } catch (jsonErr) {
            addLog('CLOUD_API', 'ERROR', {
              message: 'Error al interpretar respuesta JSON del servidor',
              rawSnippet
            });
          }

          if (cloudRes.ok && cloudData && cloudData.original_url) {
            link = cloudData;
            fromCloud = true;
            addLog('CLOUD_API', 'SUCCESS', {
              message: 'Enlace resuelto exitosamente desde la base de datos en la nube',
              httpStatus: cloudRes.status,
              durationMs,
              target: link.original_url,
              redirectType: link.redirect_type || 'auto',
              redirectDelay: link.redirect_delay || 0
            });
          } else {
            addLog('CLOUD_API', 'ERROR', {
              message: 'La base de datos en la nube no contiene este enlace o devolvió un error',
              httpStatus: cloudRes.status,
              statusText: cloudRes.statusText,
              durationMs,
              serverError: cloudData?.error || rawSnippet || 'Sin mensaje de error explícito'
            });
          }
        } catch (fetchErr) {
          addLog('CLOUD_API', 'ERROR', {
            message: 'Fallo de red o excepción al conectar con la API en la nube',
            error: fetchErr?.message || String(fetchErr)
          });
        }
      }

      // 3. Blindaje de enlaces críticos del sistema (contra modo incógnito o contingencias de red)
      if (!link && CRITICAL_BLINDED_LINKS[code]) {
        addLog('BLINDAJE', 'SUCCESS', {
          message: 'Enlace crítico detectado en blindaje de seguridad local. Forzando destino oficial garantizado.',
          officialUrl: CRITICAL_BLINDED_LINKS[code]
        });
        link = {
          code: code,
          original_url: CRITICAL_BLINDED_LINKS[code],
          clicks: 0,
          created_at: Date.now()
        };
        fromCloud = false;
        saveLink(link).catch(() => {});
      } else if (link && CRITICAL_BLINDED_LINKS[code]) {
        if (link.original_url !== CRITICAL_BLINDED_LINKS[code]) {
          addLog('BLINDAJE', 'INFO', {
            message: 'Alineando URL de destino del enlace crítico con la directiva oficial.',
            from: link.original_url,
            to: CRITICAL_BLINDED_LINKS[code]
          });
          link.original_url = CRITICAL_BLINDED_LINKS[code];
        }
      }

      if (link) {
        if (!isValidHttpUrl(link.original_url)) {
          addLog('SECURITY', 'ERROR', {
            message: 'La URL de destino posee un esquema no permitido o inválido.',
            original_url: link.original_url
          });
          render404View(code, diagnosticLogs);
          return;
        }

        // Recuperar configuraciones globales
        const globalMsg = localStorage.getItem('global_redirect_msg') || 'Redirigiendo a tu destino...';
        const globalDelay = parseInt(localStorage.getItem('global_redirect_delay')) || 0;
        const globalType = localStorage.getItem('global_redirect_type') || 'auto';

        // Resolver valores específicos de redirección (Prioridad: Enlace > Global)
        const redirectMsg = (link.redirect_msg !== undefined && link.redirect_msg !== null && link.redirect_msg !== '')
          ? link.redirect_msg 
          : globalMsg;

        const redirectDelay = (link.redirect_delay !== undefined && link.redirect_delay !== null && link.redirect_delay !== '')
          ? parseInt(link.redirect_delay)
          : globalDelay;

        const redirectType = link.redirect_type || globalType;

        // Formatear mensaje con soporte de Markdown simplificado
        const formattedMsg = parseMarkdown(redirectMsg);

        // Mostrar estructura base de la pantalla de redirección
        appView.innerHTML = `
          <div class="redirect-container">
            <div class="redirect-card">
              <!-- Mensaje Markdown -->
              <p style="font-size: 16px; font-weight: 400; color: var(--md-sys-color-on-surface); max-width: 100%; line-height: 1.6; margin: 0; word-break: break-word;">
                ${formattedMsg}
              </p>
              
              <!-- Contenedor del control interactivo -->
              <div id="redirect-control-area" style="width: 100%; display: flex; flex-direction: column; align-items: center; gap: 16px; min-height: 56px;">
                <div class="md-spinner" id="redirect-loader" style="width: 36px; height: 36px;"></div>
              </div>
            </div>
          </div>
        `;

        // Recopilar datos de visita e incrementar clics localmente SOLO si no proviene de la nube
        if (!fromCloud) {
          const visitData = await collectVisitData();
          await incrementClicks(code, visitData);
          
          try {
            const channel = new BroadcastChannel('goo_short_realtime');
            channel.postMessage({ type: 'VISIT_ADDED', code: code, visitData: visitData });
            channel.close();
          } catch (e) {
            console.warn('Error al transmitir en tiempo real:', e);
          }
        }

        const controlArea = appView.querySelector('#redirect-control-area');
        
        if (redirectType === 'auto') {
          // A. REDIRECCIÓN AUTOMÁTICA
          if (redirectDelay > 0) {
            let remaining = redirectDelay;
            const counterText = document.createElement('p');
            counterText.style.fontSize = '13px';
            counterText.style.color = 'var(--md-sys-color-outline)';
            counterText.style.margin = '0';
            counterText.textContent = `Redirigiendo en ${remaining} segundos...`;
            controlArea.appendChild(counterText);
            
            const timer = setInterval(() => {
              remaining--;
              if (remaining <= 0) {
                clearInterval(timer);
              } else {
                counterText.textContent = `Redirigiendo en ${remaining} segundos...`;
              }
            }, 1000);
          }
          
          setTimeout(() => {
            window.location.replace(link.original_url);
          }, redirectDelay * 1000);
          
        } else if (redirectType === 'button') {
          // B. CONFIRMACIÓN POR BOTÓN
          controlArea.innerHTML = `
            <button class="md-btn md-btn-primary redirect-btn-confirm" id="btn-confirm-redirect" disabled>
              Espera...
            </button>
          `;
          const btn = controlArea.querySelector('#btn-confirm-redirect');
          
          if (redirectDelay > 0) {
            let remaining = redirectDelay;
            btn.textContent = `Espera ${remaining}s...`;
            
            const timer = setInterval(() => {
              remaining--;
              if (remaining <= 0) {
                clearInterval(timer);
                btn.disabled = false;
                btn.innerHTML = '<span class="material-symbols-outlined" style="font-size: 20px;">launch</span> Continuar';
              } else {
                btn.textContent = `Espera ${remaining}s...`;
              }
            }, 1000);
          } else {
            btn.disabled = false;
            btn.innerHTML = '<span class="material-symbols-outlined" style="font-size: 20px;">launch</span> Continuar';
          }
          
          btn.addEventListener('click', () => {
            btn.disabled = true;
            btn.innerHTML = `<span class="md-spinner" style="width: 20px; height: 20px; border-width: 2px;"></span> Redirigiendo...`;
            window.location.replace(link.original_url);
          });
          
        } else if (redirectType === 'swipe') {
          // C. CONFIRMACIÓN POR DESLIZAMIENTO (SWIPE)
          controlArea.innerHTML = `
            <div class="swipe-track" id="swipe-track">
              <div class="swipe-handle disabled" id="swipe-handle" style="left: 4px;">
                <span class="material-symbols-outlined">double_arrow</span>
              </div>
              <span class="swipe-text" id="swipe-text">Espera...</span>
            </div>
          `;
          const track = controlArea.querySelector('#swipe-track');
          const handle = controlArea.querySelector('#swipe-handle');
          const text = controlArea.querySelector('#swipe-text');
          
          if (redirectDelay > 0) {
            let remaining = redirectDelay;
            text.textContent = `Espera ${remaining}s...`;
            
            const timer = setInterval(() => {
              remaining--;
              if (remaining <= 0) {
                clearInterval(timer);
                handle.classList.remove('disabled');
                text.textContent = 'Desliza para continuar';
                text.classList.add('glow');
                initSwipeRedirect(track, handle, text, link.original_url);
              } else {
                text.textContent = `Espera ${remaining}s...`;
              }
            }, 1000);
          } else {
            handle.classList.remove('disabled');
            text.textContent = 'Desliza para continuar';
            text.classList.add('glow');
            initSwipeRedirect(track, handle, text, link.original_url);
          }
        }
        return;
      } else {
        // Enlace no encontrado (Error 404)
        addLog('RESOLUTION', 'ERROR', {
          message: 'Resolución fallida. El código no existe en la base de datos de la nube ni en el almacenamiento local.',
          code
        });
        render404View(code, diagnosticLogs);
        return;
      }
    } catch (err) {
      addLog('UNEXPECTED_ERROR', 'ERROR', {
        message: 'Error imprevisto al procesar la redirección en el navegador',
        error: err?.message || String(err),
        stack: err?.stack || ''
      });
      console.error('Error al procesar la redirección:', err);
      render404View(code, diagnosticLogs);
      return;
    }
  }

  // 2. Enrutamiento normal de la SPA (Panel de Administrador)
  document.body.classList.remove('redirect-mode');
  initTheme(); // Restaurar el tema del usuario administrador

  // Estrategia estricta: No permitir uso de la plataforma sin sesión autenticada
  const isAuthenticated = await ensureAdminAuthenticated();

  // Si se ingresa a analíticas, sincronizar en segundo plano para traer las visitas más recientes de la nube
  if (path === '/analiticas' && isAuthenticated) {
    syncWithCloud(true)
      .then(() => {
        window.dispatchEvent(new CustomEvent('cloud-analytics-synced'));
      })
      .catch((e) => console.warn('Sync de analíticas en segundo plano omitido:', e));
  }

  updateNavUI(path);

  if (path === '/' || path === '/index.html') {
    currentViewCleanup = renderGenerationView(appView);
  } else if (path === '/gestion') {
    currentViewCleanup = renderManagementView(appView, navigateTo);
  } else if (path === '/analiticas') {
    currentViewCleanup = renderAnalyticsView(appView);
  } else if (path === '/campanas') {
    currentViewCleanup = renderCampaignsView(appView, navigateTo);
  } else if (path === '/ajustes') {
    currentViewCleanup = renderSettingsView(appView);
  } else {
    render404View();
  }
}

function closeMobileDrawer() {
  const navRail = document.getElementById('navigation-rail');
  const overlay = document.getElementById('drawer-overlay');
  if (navRail && overlay) {
    navRail.classList.remove('open');
    overlay.classList.remove('active');
  }
}

// Función para navegar sin recargar la página
function navigateTo(path) {
  closeMobileDrawer();
  window.history.pushState(null, '', path);
  router();
}

// Actualiza los estados de active en los botones de navegación (Rail)
function updateNavUI(path) {
  const navItems = document.querySelectorAll('.nav-item');
  
  navItems.forEach(item => {
    const itemPath = item.getAttribute('data-path');
    // Normalizar la comparación para considerar "/" e "/index.html" iguales
    const isActive = (itemPath === '/' && (path === '/' || path === '/index.html')) || itemPath === path;
    
    if (isActive) {
      item.classList.add('active');
    } else {
      item.classList.remove('active');
    }
  });
}

// Interceptar clics en los enlaces de navegación locales
function setupNavigationListeners() {
  const navItems = document.querySelectorAll('.nav-item');
  
  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const path = item.getAttribute('data-path');
      navigateTo(path);
    });
  });
}

// Vista de Error 404 integrada con soporte de depuración técnica
function render404View(code = '', diagnosticLogs = []) {
  updateNavUI('/404'); // Desactivar cualquier botón de nav seleccionado
  
  const hasLogs = Array.isArray(diagnosticLogs) && diagnosticLogs.length > 0;
  const formattedLogs = hasLogs ? formatDiagnosticReport(diagnosticLogs) : '';

  appView.innerHTML = `
    <div class="error-view-container">
      <div class="error-code g-blue">404</div>
      <h2 class="error-title">Enlace no encontrado</h2>
      <p class="error-description">
        ${code 
          ? `El enlace corto con el código <strong>/${escapeHTML(code)}</strong> no fue encontrado en la base de datos de la nube ni en el almacenamiento local.` 
          : 'La página que estás buscando no existe o se ha movido.'}
      </p>
      
      <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap; justify-content: center;">
        <button class="md-btn md-btn-primary" id="btn-back-home">
          <span class="material-symbols-outlined">home</span>
          Ir al creador de enlaces
        </button>
        ${hasLogs ? `
          <button class="debug-toggle-btn" id="toggle-debug-logs">
            <span class="material-symbols-outlined" style="font-size: 18px;">bug_report</span>
            Detalles técnicos
          </button>
        ` : ''}
      </div>

      ${hasLogs ? `
        <div class="debug-logs-card" id="debug-logs-card">
          <div class="debug-logs-header">
            <div class="debug-logs-title">
              <span class="material-symbols-outlined" style="font-size: 18px; color: var(--md-sys-color-primary);">terminal</span>
              Diagnóstico del proceso de resolución
            </div>
            <div class="debug-logs-actions">
              <button class="debug-copy-btn" id="copy-debug-logs-btn">
                <span class="material-symbols-outlined" style="font-size: 16px;">content_copy</span>
                Copiar reporte
              </button>
            </div>
          </div>
          <pre class="debug-logs-pre" id="debug-logs-pre">${escapeHTML(formattedLogs)}</pre>
        </div>
      ` : ''}
    </div>
  `;

  appView.querySelector('#btn-back-home').addEventListener('click', () => {
    navigateTo('/');
  });

  if (hasLogs) {
    const toggleBtn = appView.querySelector('#toggle-debug-logs');
    const logsCard = appView.querySelector('#debug-logs-card');
    const copyBtn = appView.querySelector('#copy-debug-logs-btn');

    toggleBtn.addEventListener('click', () => {
      const isShowing = logsCard.classList.toggle('show');
      toggleBtn.classList.toggle('active', isShowing);
      toggleBtn.innerHTML = isShowing
        ? '<span class="material-symbols-outlined" style="font-size: 18px;">expand_less</span> Ocultar detalles técnicos'
        : '<span class="material-symbols-outlined" style="font-size: 18px;">bug_report</span> Detalles técnicos';
    });

    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(formattedLogs);
        copyBtn.innerHTML = '<span class="material-symbols-outlined" style="font-size: 16px;">check</span> ¡Copiado!';
        copyBtn.style.color = 'var(--md-sys-color-success, #137333)';
        setTimeout(() => {
          copyBtn.innerHTML = '<span class="material-symbols-outlined" style="font-size: 16px;">content_copy</span> Copiar reporte';
          copyBtn.style.color = '';
        }, 2000);
      } catch (e) {
        console.warn('No se pudo copiar el log al portapapeles:', e);
      }
    });
  }
}

// Formatea el reporte de diagnóstico para inspección técnica
function formatDiagnosticReport(logs) {
  if (!logs || !logs.length) return 'Sin registros de diagnóstico disponibles.';
  return logs.map((log) => {
    const timeStr = log.timestamp ? log.timestamp.split('T')[1].replace('Z', '') : '';
    const header = `[${timeStr}] [${log.stage}] ${log.status}`;
    const details = Object.entries(log)
      .filter(([k]) => k !== 'timestamp' && k !== 'stage' && k !== 'status')
      .map(([k, v]) => `  • ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
      .join('\n');
    return details ? `${header}\n${details}` : header;
  }).join('\n\n');
}

// Recopila datos de visitas del usuario
async function collectVisitData() {
  const { browser, os } = parseUserAgent();
  
  // Obtener geolocalización IP en paralelo con un timeout de 350ms
  const geoData = await getIPAndLocation();
  
  let referrer = 'Directo';
  if (document.referrer) {
    try {
      const refUrl = new URL(document.referrer);
      referrer = refUrl.hostname || 'Referente Externo';
    } catch (e) {
      referrer = 'Referente Externo';
    }
  }

  return {
    timestamp: Date.now(),
    referrer: referrer,
    os: os,
    browser: browser,
    language: navigator.language || 'Desconocido',
    screen: `${screen.width}x${screen.height}`,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    ...geoData
  };
}

// Analizador de User Agent ligero para extraer SO y Navegador
function parseUserAgent() {
  const ua = navigator.userAgent;
  let browser = 'Desconocido';
  let os = 'Desconocido';

  // Navegador
  if (ua.includes('Firefox')) {
    browser = 'Firefox';
  } else if (ua.includes('SamsungBrowser')) {
    browser = 'Samsung';
  } else if (ua.includes('Opera') || ua.includes('OPR')) {
    browser = 'Opera';
  } else if (ua.includes('Edge') || ua.includes('Edg')) {
    browser = 'Edge';
  } else if (ua.includes('Chrome')) {
    browser = 'Chrome';
  } else if (ua.includes('Safari')) {
    browser = 'Safari';
  }

  // SO
  if (ua.includes('Windows')) {
    os = 'Windows';
  } else if (ua.includes('Macintosh') || ua.includes('Mac OS X')) {
    os = 'macOS';
  } else if (ua.includes('Android')) {
    os = 'Android';
  } else if (ua.includes('iPhone') || ua.includes('iPad') || ua.includes('iPod')) {
    os = 'iOS';
  } else if (ua.includes('Linux')) {
    os = 'Linux';
  }

  return { browser, os };
}

function maskClientIp(ip) {
  if (!ip || typeof ip !== 'string') return 'Desconocida';
  const clean = ip.trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
    const parts = clean.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
  }
  if (clean.includes(':')) {
    const blocks = clean.split(':').filter(Boolean);
    if (blocks.length >= 3) {
      return `${blocks[0]}:${blocks[1]}:${blocks[2]}::`;
    }
    return '::';
  }
  return 'Desconocida';
}

// Obtiene IP y localización aproximada con Promise.race para asegurar velocidad
async function getIPAndLocation() {
  const controller = new AbortController();
  const signal = controller.signal;

  const fetchPromise = fetch('https://freeipapi.com/api/json', { signal })
    .then(res => {
      if (!res.ok) throw new Error('Error en API IP');
      return res.json();
    })
    .then(data => ({
      ip: maskClientIp(data.ipAddress),
      country: data.countryName || 'Desconocido',
      city: data.cityName || 'Desconocido'
    }));

  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => {
      controller.abort(); // Cancelar el fetch en red
      reject(new Error('Timeout de geolocalización'));
    }, 350); // Timeout estricto de 350ms para no retrasar la redirección
  });

  try {
    return await Promise.race([fetchPromise, timeoutPromise]);
  } catch (err) {
    console.warn('Geolocalización omitida o fallida:', err.message);
    return {
      ip: 'Desconocida',
      country: 'Desconocido',
      city: 'Desconocido'
    };
  }
}

function setupMobileDrawerListeners() {
  const menuToggle = document.getElementById('menu-toggle');
  const navRail = document.getElementById('navigation-rail');
  const overlay = document.getElementById('drawer-overlay');

  if (menuToggle && navRail && overlay) {
    // Abrir menú
    menuToggle.addEventListener('click', () => {
      navRail.classList.add('open');
      overlay.classList.add('active');
    });

    // Cerrar menú al presionar overlay
    overlay.addEventListener('click', () => {
      navRail.classList.remove('open');
      overlay.classList.remove('active');
    });
  }
}

// Inicialización de la Aplicación
async function init() {
  initTheme();
  
  try {
    // Inicializar IndexedDB
    await initDB();
    console.log('IndexedDB de Goo.short inicializada correctamente');
  } catch (err) {
    console.error('Error al inicializar la base de datos local:', err);
  }

  setupNavigationListeners();
  setupMobileDrawerListeners();
  
  // Escuchar cuando el usuario navega hacia atrás/adelante en el historial
  window.addEventListener('popstate', router);

  // Registrar el Service Worker de la PWA
  registerServiceWorker();

  // Ejecutar el enrutador para cargar la página actual
  router();
}

// Arrancar la app al cargar el DOM
document.addEventListener('DOMContentLoaded', init);

// Registra el Service Worker y maneja notificaciones de actualización
function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').then((registration) => {
        console.log('Service Worker registrado con éxito en el scope:', registration.scope);
        
        // Comprobar si hay actualizaciones de la app
        registration.addEventListener('updatefound', () => {
          const installingWorker = registration.installing;
          if (installingWorker == null) return;
          
          installingWorker.addEventListener('statechange', () => {
            if (installingWorker.state === 'installed') {
              if (navigator.serviceWorker.controller) {
                // Hay contenido nuevo disponible, notificar al usuario
                showUpdateNotification();
              } else {
                console.log('El contenido se ha precacheado para usarse offline.');
              }
            }
          });
        });
      }).catch((err) => {
        console.error('Error al registrar el Service Worker:', err);
      });
    });
  }
}

// Muestra una notificación flotante cuando hay una versión nueva lista
function showUpdateNotification() {
  import('./components/settingsView.js').then(({ showStatusToast }) => {
    showStatusToast('Nueva versión de la app disponible. Actualizando...', 'success');
    setTimeout(() => {
      window.location.reload();
    }, 2000);
  }).catch(() => {
    console.log('Nueva versión de la app disponible. Actualizando...');
    window.location.reload();
  });
}

// Inicializa y gestiona la lógica táctil/ratón del deslizador Swipe para confirmar
function initSwipeRedirect(track, handle, text, destinationUrl) {
  let isDragging = false;
  let startX = 0;

  function getMaxOffset() {
    return track.offsetWidth - handle.offsetWidth - 8; // Margen de 4px a cada lado
  }

  function onStart(e) {
    if (handle.classList.contains('disabled') || handle.classList.contains('success')) return;
    isDragging = true;
    const clientX = e.pageX || (e.touches && e.touches[0].pageX);
    startX = clientX - handle.offsetLeft;
    handle.style.transition = 'none';
    handle.style.cursor = 'grabbing';
  }

  function onMove(e) {
    if (!isDragging) return;
    const clientX = e.pageX || (e.touches && e.touches[0].pageX);
    let offset = clientX - startX;
    const maxOffset = getMaxOffset();
    
    if (offset < 4) offset = 4;
    if (offset > maxOffset) offset = maxOffset;

    handle.style.left = `${offset}px`;

    // Opacidad decreciente del texto de fondo a medida que se desliza
    const progress = (offset - 4) / (maxOffset - 4);
    text.style.opacity = (1 - progress * 1.5).toString();
  }

  function onEnd() {
    if (!isDragging) return;
    isDragging = false;
    handle.style.cursor = 'grab';
    const maxOffset = getMaxOffset();
    
    if (handle.offsetLeft >= maxOffset - 6) {
      // Exito: deslizamiento completado
      handle.style.left = `${maxOffset}px`;
      handle.classList.add('success');
      track.classList.add('success');
      handle.innerHTML = '<span class="material-symbols-outlined" style="font-size: 20px;">done</span>';
      text.style.opacity = '1';
      text.textContent = '¡Confirmado!';
      
      // Bloquear interacción
      handle.style.cursor = 'default';
      
      setTimeout(() => {
        window.location.replace(destinationUrl);
      }, 400);
    } else {
      // Rebotar al inicio
      handle.style.transition = 'left 0.3s cubic-bezier(0.2, 0, 0, 1)';
      handle.style.left = '4px';
      text.style.transition = 'opacity 0.3s';
      text.style.opacity = '1';
    }
  }

  // Eventos de Escritorio (Ratón)
  handle.addEventListener('mousedown', onStart);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onEnd);

  // Eventos Móviles (Pantalla táctil)
  handle.addEventListener('touchstart', onStart, { passive: true });
  window.addEventListener('touchmove', onMove, { passive: true });
  window.addEventListener('touchend', onEnd, { passive: true });
}
