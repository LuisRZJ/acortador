const DB_NAME = 'acortador_db';
const DB_VERSION = 2; // Incrementar versión a 2 para agregar objectStore de campañas
const STORE_NAME = 'links';
const CAMPAIGNS_STORE_NAME = 'campaigns';
const DELETED_LINKS_KEY = 'deleted_links_tombstones';
const DELETED_CAMPAIGNS_KEY = 'deleted_campaigns_tombstones';

function updateLocalTimestamp() {
  try {
    localStorage.setItem('local_db_timestamp', Date.now().toString());
  } catch (e) {
    console.warn('No se pudo actualizar la marca de tiempo local:', e);
  }
}

function readTombstones(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeTombstones(storageKey, map) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(map || {}));
  } catch (e) {
    console.warn('No se pudieron guardar los registros de eliminación:', e);
  }
}

function recordTombstone(storageKey, id, timestamp = Date.now()) {
  if (!id) return;
  const map = readTombstones(storageKey);
  map[id] = timestamp;
  writeTombstones(storageKey, map);
}

function clearTombstone(storageKey, id) {
  if (!id) return;
  const map = readTombstones(storageKey);
  if (Object.prototype.hasOwnProperty.call(map, id)) {
    delete map[id];
    writeTombstones(storageKey, map);
  }
}

export function getDeletedLinks() {
  return readTombstones(DELETED_LINKS_KEY);
}

export function getDeletedCampaigns() {
  return readTombstones(DELETED_CAMPAIGNS_KEY);
}

export function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = (event) => {
      console.error('Error al abrir IndexedDB:', event.target.error);
      reject(event.target.error);
    };

    request.onsuccess = (event) => {
      resolve(event.target.result);
    };

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'code' });
      }
      if (!db.objectStoreNames.contains(CAMPAIGNS_STORE_NAME)) {
        db.createObjectStore(CAMPAIGNS_STORE_NAME, { keyPath: 'id' });
      }
    };
  });
}

export function saveLink(link) {
  const linkToSave = {
    ...link,
    updated_at: link.updated_at || Date.now()
  };
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.put(linkToSave);

      request.onsuccess = () => {
        clearTombstone(DELETED_LINKS_KEY, linkToSave.code);
        updateLocalTimestamp();
        resolve(linkToSave);
      };
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

export function getLink(code) {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(code);

      request.onsuccess = () => resolve(request.result);
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

export function getAllLinks() {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => resolve(request.result || []);
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

export function deleteLink(code) {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.delete(code);

      request.onsuccess = () => {
        recordTombstone(DELETED_LINKS_KEY, code);
        updateLocalTimestamp();
        resolve(true);
      };
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

export function incrementClicks(code, visitData) {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const getRequest = store.get(code);

      getRequest.onsuccess = () => {
        const link = getRequest.result;
        if (link) {
          link.clicks = (link.clicks || 0) + 1;
          if (!link.visits) {
            link.visits = [];
          }
          if (visitData) {
            link.visits.push(visitData);
          }
          const putRequest = store.put(link);
          putRequest.onsuccess = () => {
            updateLocalTimestamp();
            resolve(link);
          };
          putRequest.onerror = (e) => reject(e.target.error);
        } else {
          reject(new Error('Enlace no encontrado'));
        }
      };

      getRequest.onerror = (e) => reject(e.target.error);
    });
  });
}

export function clearAllLinks() {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.clear();

      request.onsuccess = () => {
        updateLocalTimestamp();
        resolve(true);
      };
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

// --- Funciones del Almacenamiento de Campañas ---

export function saveCampaign(campaign) {
  const campaignToSave = {
    ...campaign,
    updated_at: campaign.updated_at || Date.now()
  };
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([CAMPAIGNS_STORE_NAME], 'readwrite');
      const store = transaction.objectStore(CAMPAIGNS_STORE_NAME);
      const request = store.put(campaignToSave);

      request.onsuccess = () => {
        clearTombstone(DELETED_CAMPAIGNS_KEY, campaignToSave.id);
        updateLocalTimestamp();
        resolve(campaignToSave);
      };
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

export function deleteCampaign(id) {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([CAMPAIGNS_STORE_NAME], 'readwrite');
      const store = transaction.objectStore(CAMPAIGNS_STORE_NAME);
      const request = store.delete(id);

      request.onsuccess = () => {
        recordTombstone(DELETED_CAMPAIGNS_KEY, id);
        updateLocalTimestamp();
        resolve(true);
      };
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

export function getAllCampaigns() {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([CAMPAIGNS_STORE_NAME], 'readonly');
      const store = transaction.objectStore(CAMPAIGNS_STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => resolve(request.result || []);
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

export function getCampaign(id) {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([CAMPAIGNS_STORE_NAME], 'readonly');
      const store = transaction.objectStore(CAMPAIGNS_STORE_NAME);
      const request = store.get(id);

      request.onsuccess = () => resolve(request.result);
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

export function clearAllCampaigns() {
  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([CAMPAIGNS_STORE_NAME], 'readwrite');
      const store = transaction.objectStore(CAMPAIGNS_STORE_NAME);
      const request = store.clear();

      request.onsuccess = () => {
        updateLocalTimestamp();
        resolve(true);
      };
      request.onerror = (e) => reject(e.target.error);
    });
  });
}

// Aplica el paquete fusionado de la nube directamente a IndexedDB de forma atómica
export function applyMergedData(mergedData) {
  if (!mergedData || typeof mergedData !== 'object') {
    return Promise.resolve(false);
  }

  return initDB().then((db) => {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME, CAMPAIGNS_STORE_NAME], 'readwrite');
      const linkStore = transaction.objectStore(STORE_NAME);
      const campaignStore = transaction.objectStore(CAMPAIGNS_STORE_NAME);

      // Limpiar y repoblar con el conjunto consolidado
      linkStore.clear();
      if (Array.isArray(mergedData.links)) {
        for (const link of mergedData.links) {
          if (link && link.code) {
            linkStore.put(link);
          }
        }
      }

      campaignStore.clear();
      if (Array.isArray(mergedData.campaigns)) {
        for (const camp of mergedData.campaigns) {
          if (camp && camp.id) {
            campaignStore.put(camp);
          }
        }
      }

      transaction.oncomplete = () => {
        if (mergedData.timestamp) {
          try {
            localStorage.setItem('local_db_timestamp', mergedData.timestamp.toString());
          } catch (e) {
            console.warn('No se pudo guardar la marca de tiempo local:', e);
          }
        }

        if (mergedData.settings && typeof mergedData.settings === 'object') {
          try {
            if (mergedData.settings.global_redirect_msg !== undefined) {
              localStorage.setItem('global_redirect_msg', mergedData.settings.global_redirect_msg);
            }
            if (mergedData.settings.global_redirect_delay !== undefined) {
              localStorage.setItem('global_redirect_delay', mergedData.settings.global_redirect_delay.toString());
            }
            if (mergedData.settings.global_redirect_type !== undefined) {
              localStorage.setItem('global_redirect_type', mergedData.settings.global_redirect_type);
            }
          } catch (e) {
            console.warn('No se pudieron aplicar los ajustes globales a localStorage:', e);
          }
        }

        if (mergedData.deletedLinks && typeof mergedData.deletedLinks === 'object') {
          writeTombstones(DELETED_LINKS_KEY, mergedData.deletedLinks);
        }
        if (mergedData.deletedCampaigns && typeof mergedData.deletedCampaigns === 'object') {
          writeTombstones(DELETED_CAMPAIGNS_KEY, mergedData.deletedCampaigns);
        }

        resolve(true);
      };

      transaction.onerror = (e) => reject(e.target.error);
    });
  });
}

