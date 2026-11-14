// Application Client PWA Cozytouch

let currentConfig = {};
let availableDevices = [];

// Enregistrement du Service Worker pour la PWA
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/static/sw.js')
      .then(reg => console.log('Service Worker enregistré:', reg.scope))
      .catch(err => console.error('Erreur Service Worker:', err));
  });
}

function showToast(message, type = 'info') {
  const toast = document.getElementById('toast');
  toast.className = `fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl shadow-2xl text-xs font-semibold flex items-center space-x-2 transition-all duration-300 ${
    type === 'error'
      ? 'bg-red-600 text-white'
      : type === 'success'
      ? 'bg-emerald-600 text-white'
      : 'bg-slate-800 text-slate-100 border border-slate-700'
  }`;
  toast.innerHTML = `<span>${type === 'error' ? '⚠️' : type === 'success' ? '✅' : 'ℹ️'}</span><span>${message}</span>`;
  toast.classList.remove('hidden');

  setTimeout(() => {
    toast.classList.add('hidden');
  }, 4000);
}

// Chargement initial
document.addEventListener('DOMContentLoaded', async () => {
  await loadConfig();
  await loadDevices();
  await loadStatus();

  // Actualisation toutes les 15 secondes
  setInterval(loadStatus, 15000);
});

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    currentConfig = await res.json();

    if (currentConfig.email) {
      document.getElementById('auth-email').value = currentConfig.email;
      if (currentConfig.password_configured) {
        document.getElementById('auth-password').value = '********';
        document.getElementById('auth-status-pill').textContent = 'Configuré';
        document.getElementById('auth-status-pill').className = 'text-xs px-2 py-0.5 rounded-md bg-emerald-950 text-emerald-400 border border-emerald-800';
      }
    }

    // Paramètres
    if (currentConfig.temp_threshold !== undefined) {
      document.getElementById('input-temp-threshold').value = currentConfig.temp_threshold;
      document.getElementById('val-temp-threshold').textContent = currentConfig.temp_threshold + ' °C';
    }

    if (currentConfig.duration_hours !== undefined) {
      document.getElementById('input-duration-hours').value = currentConfig.duration_hours;
      document.getElementById('val-duration-hours').textContent = currentConfig.duration_hours + ' h';
    }

    if (currentConfig.night_start_hour !== undefined) {
      document.getElementById('select-night-hour').value = currentConfig.night_start_hour;
    }

    if (currentConfig.check_interval_days !== undefined) {
      document.getElementById('input-check-interval').value = currentConfig.check_interval_days;
      document.getElementById('val-check-interval').textContent = currentConfig.check_interval_days;
    }

    if (currentConfig.heating_mode_off !== undefined) {
      document.getElementById('select-heating-off').value = currentConfig.heating_mode_off;
    }

    if (currentConfig.check_hour !== undefined) {
      document.getElementById('select-check-hour').value = currentConfig.check_hour;
    }

  } catch (e) {
    console.error('Erreur chargement config:', e);
  }
}

async function loadDevices() {
  try {
    const res = await fetch('/api/devices');
    const data = await res.json();
    if (data.status === 'success' && data.devices) {
      availableDevices = data.devices;
      renderDevices(availableDevices);
    }
  } catch (e) {
    console.warn('Appareils non encore chargés:', e);
  }
}

function renderDevices(devices) {
  const container = document.getElementById('radiators-container');
  if (!devices || devices.length === 0) {
    container.innerHTML = `
      <div class="text-center py-6 text-slate-500 text-xs">
        Aucun radiateur détecté pour le moment.
      </div>
    `;
    return;
  }

  const selectedUrls = new Set(currentConfig.selected_device_urls || []);

  container.innerHTML = devices.map(d => {
    const isSelected = selectedUrls.has(d.deviceURL);
    const tempDisplay = d.currentTemperature !== null && d.currentTemperature !== undefined
      ? `<span class="font-bold text-sky-400">${d.currentTemperature}°C</span>`
      : `<span class="text-slate-500">N/A</span>`;

    const modeDisplay = d.heatingMode || 'Inconnu';

    return `
      <label class="flex items-center justify-between p-3 rounded-xl bg-slate-950 border border-slate-800/80 hover:border-slate-700 transition cursor-pointer select-none">
        <div class="flex items-center space-x-3">
          <input type="checkbox" value="${d.deviceURL}" ${isSelected ? 'checked' : ''}
                 onchange="toggleDeviceSelection('${d.deviceURL}', this.checked)"
                 class="w-4 h-4 rounded text-brand-600 bg-slate-900 border-slate-700 focus:ring-brand-500 focus:ring-1">
          <div>
            <div class="text-xs font-semibold text-slate-200">${d.label}</div>
            <div class="text-[10px] text-slate-500">Mode : ${modeDisplay}</div>
          </div>
        </div>
        <div class="text-right">
          <div class="text-xs">${tempDisplay}</div>
          <div class="text-[10px] text-slate-500">Mesure directe</div>
        </div>
      </label>
    `;
  }).join('');
}

async function toggleDeviceSelection(url, isChecked) {
  let urls = currentConfig.selected_device_urls || [];
  if (isChecked) {
    if (!urls.includes(url)) urls.push(url);
  } else {
    urls = urls.filter(u => u !== url);
  }
  currentConfig.selected_device_urls = urls;

  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selected_device_urls: urls })
  });

  showToast(isChecked ? 'Radiateur ajouté à la surveillance' : 'Radiateur retiré', 'info');
}

async function handleLogin(e) {
  e.preventDefault();
  const email = document.getElementById('auth-email').value;
  const password = document.getElementById('auth-password').value;
  const btn = document.getElementById('btn-login');

  btn.disabled = true;
  btn.innerHTML = `<span class="animate-spin inline-block mr-2">🔄</span> Connexion en cours...`;

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.detail || 'Échec de connexion');
    }

    showToast('Connexion réussie ! Radiateurs détectés.', 'success');
    document.getElementById('auth-status-pill').textContent = 'Connecté';
    document.getElementById('auth-status-pill').className = 'text-xs px-2 py-0.5 rounded-md bg-emerald-950 text-emerald-400 border border-emerald-800';

    availableDevices = data.devices;
    renderDevices(availableDevices);
    await loadConfig();
    await loadStatus();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<span>Se connecter / Détecter mes radiateurs</span>`;
  }
}

async function refreshDevices() {
  showToast('Actualisation des données Cozytouch...', 'info');
  await loadDevices();
}

async function saveSettings() {
  const temp_threshold = parseFloat(document.getElementById('input-temp-threshold').value);
  const duration_hours = parseFloat(document.getElementById('input-duration-hours').value);
  const night_start_hour = parseInt(document.getElementById('select-night-hour').value);
  const check_interval_days = parseInt(document.getElementById('input-check-interval').value);
  const heating_mode_off = document.getElementById('select-heating-off').value;
  const check_hour = parseInt(document.getElementById('select-check-hour').value);

  const payload = {
    temp_threshold,
    duration_hours,
    night_start_hour,
    check_interval_days,
    heating_mode_off,
    check_hour
  };

  try {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      showToast('Paramètres enregistrés avec succès !', 'success');
      await loadConfig();
    } else {
      showToast('Erreur lors de la sauvegarde.', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau.', 'error');
  }
}

async function runManualCheck() {
  showToast('Vérification des températures en cours...', 'info');
  try {
    const res = await fetch('/api/action/check-now', { method: 'POST' });
    if (res.ok) {
      showToast('Vérification terminée ! Voir journal ci-dessous.', 'success');
      await loadDevices();
      await loadStatus();
    }
  } catch (e) {
    showToast('Erreur lors de la vérification.', 'error');
  }
}

async function runTestHeat(minutes = 5) {
  if (!confirm(`Voulez-vous allumer les radiateurs sélectionnés pour un test de ${minutes} minutes ?`)) {
    return;
  }
  try {
    const res = await fetch('/api/action/test-heat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minutes })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
      await loadStatus();
    } else {
      showToast(data.detail || 'Erreur lors du test', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau', 'error');
  }
}

async function forceStopHeating() {
  try {
    const res = await fetch('/api/action/force-stop', { method: 'POST' });
    if (res.ok) {
      showToast('Tous les radiateurs ont été coupés !', 'info');
      await loadStatus();
    }
  } catch (e) {
    showToast('Erreur lors de la coupure forçée.', 'error');
  }
}

async function loadStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();

    // Badge statut dans l'en-tête
    const badge = document.getElementById('header-status-badge');
    const activeHeatBanner = document.getElementById('active-heat-banner');
    const pendingHeatBanner = document.getElementById('pending-heat-banner');

    if (data.active_heating) {
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-orange-500 animate-pulse"></span><span class="text-orange-300">Chauffe en cours</span>`;
      activeHeatBanner.classList.remove('hidden');

      const stopAt = new Date(data.active_heating.stop_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      document.getElementById('active-heat-details').textContent =
        `Radiateurs allumés (${data.active_heating.deviceURLs.length}). Extinction automatique à ${stopAt}.`;
    } else {
      activeHeatBanner.classList.add('hidden');

      if (data.pending_heaters && data.pending_heaters.length > 0) {
        badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400"></span><span class="text-amber-300">${data.pending_heaters.length} en attente</span>`;
        pendingHeatBanner.classList.remove('hidden');
        document.getElementById('pending-title').textContent = `${data.pending_heaters.length} radiateur(s) sous les ${currentConfig.temp_threshold || 4}°C`;
        document.getElementById('pending-heat-details').textContent =
          `Allumage programmé cette nuit à ${currentConfig.night_start_hour || 3}h00 pendant ${currentConfig.duration_hours || 2}h.`;
      } else {
        badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span class="text-emerald-300">Surveillance active</span>`;
        pendingHeatBanner.classList.add('hidden');
      }
    }

    // Affichage des Logs
    const logsContainer = document.getElementById('logs-list');
    if (data.logs && data.logs.length > 0) {
      logsContainer.innerHTML = data.logs.map(log => {
        const color = log.level === 'ALERT'
          ? 'text-orange-400 bg-orange-950/20 border-orange-900/40'
          : log.level === 'ERROR'
          ? 'text-red-400 bg-red-950/20 border-red-900/40'
          : log.level === 'WARNING'
          ? 'text-amber-300 bg-amber-950/10 border-amber-900/30'
          : 'text-slate-300 bg-slate-950 border-slate-900';

        return `
          <div class="p-2 rounded-lg border ${color} flex items-start space-x-2">
            <span class="text-[10px] text-slate-500 whitespace-nowrap">${log.timestamp.split(' ')[1]}</span>
            <span class="leading-tight text-[11px]">${log.message}</span>
          </div>
        `;
      }).join('');
    }

  } catch (e) {
    console.error('Erreur chargement statut:', e);
  }
}
