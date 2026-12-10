// Application Client PWA Cozytouch + EDF Tempo + Supabase

let currentConfig = {};
let availableDevices = [];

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
  setTimeout(() => toast.classList.add('hidden'), 4000);
}

function toggleInfo(id) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle('hidden');
}

function confirmSliderChange(inputEl, labelId, unit, name, purpose) {
  const prev = inputEl.dataset.prev !== undefined ? inputEl.dataset.prev : inputEl.defaultValue;
  const nextVal = inputEl.value;
  if (String(nextVal) === String(prev)) return;

  const ok = confirm(
    `Attention, vous allez modifier « ${name} » qui sert à ${purpose}.\n\n` +
    `Valeur : ${prev}${unit} ➔ ${nextVal}${unit}\n\n` +
    `Êtes-vous certain de vouloir faire cette modification ?`
  );
  if (ok) {
    inputEl.dataset.prev = nextVal;
    document.getElementById(labelId).textContent = nextVal + unit;
  } else {
    inputEl.value = prev;
    document.getElementById(labelId).textContent = prev + unit;
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  await loadConfig();
  await loadDevices();
  await Promise.all([loadStatus(), loadTempo(), loadHistory()]);
  setInterval(() => {
    loadStatus();
  }, 15000);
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

    if (currentConfig.temp_threshold !== undefined) {
      const el = document.getElementById('input-temp-threshold');
      el.value = currentConfig.temp_threshold;
      el.dataset.prev = currentConfig.temp_threshold;
      document.getElementById('val-temp-threshold').textContent = currentConfig.temp_threshold + ' °C';
    }
    if (currentConfig.extreme_frost_threshold !== undefined) {
      const el = document.getElementById('input-extreme-threshold');
      el.value = currentConfig.extreme_frost_threshold;
      el.dataset.prev = currentConfig.extreme_frost_threshold;
      document.getElementById('val-extreme-threshold').textContent = currentConfig.extreme_frost_threshold + ' °C';
    }
    if (currentConfig.check_interval_days !== undefined) {
      const el = document.getElementById('input-check-interval');
      el.value = currentConfig.check_interval_days;
      el.dataset.prev = currentConfig.check_interval_days;
      document.getElementById('val-check-interval').textContent = currentConfig.check_interval_days + ' jour(s)';
    }
    if (currentConfig.check_hour !== undefined) {
      document.getElementById('select-check-hour').value = currentConfig.check_hour;
    }
    if (currentConfig.night_end_hour !== undefined) {
      document.getElementById('select-night-end').value = currentConfig.night_end_hour;
    }
    if (currentConfig.heating_mode_on !== undefined) {
      document.getElementById('select-heating-on').value = currentConfig.heating_mode_on;
    }
    if (currentConfig.target_temp_on !== undefined) {
      const el = document.getElementById('input-target-temp-on');
      el.value = currentConfig.target_temp_on;
      el.dataset.prev = currentConfig.target_temp_on;
      document.getElementById('val-target-temp-on').textContent = currentConfig.target_temp_on + ' °C';
    }
    if (currentConfig.heating_mode_off !== undefined) {
      document.getElementById('select-heating-off').value = currentConfig.heating_mode_off;
    }
    if (currentConfig.ntfy_topic !== undefined) {
      document.getElementById('input-ntfy-topic').value = currentConfig.ntfy_topic;
    }
    // Pré-remplir l'URL publique si vide
    document.getElementById('input-pwa-url').value = currentConfig.pwa_url || window.location.origin;
  } catch (e) {
    console.error('Erreur chargement config:', e);
  }
}

async function loadTempo() {
  const badge = document.getElementById('tempo-badge');
  try {
    const res = await fetch('/api/tempo');
    const data = await res.json();
    const code = data.codeJour;
    if (code === 1) {
      badge.className = 'px-2.5 py-1 rounded-full text-[11px] font-semibold bg-sky-950 border border-sky-600 text-sky-300';
      badge.textContent = 'Tempo: Bleu';
    } else if (code === 2) {
      badge.className = 'px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 border border-slate-300 text-slate-900';
      badge.textContent = 'Tempo: Blanc';
    } else if (code === 3) {
      badge.className = 'px-2.5 py-1 rounded-full text-[11px] font-semibold bg-red-950 border border-red-500 text-red-300';
      badge.textContent = 'Tempo: Rouge';
    } else {
      badge.className = 'px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800 border border-slate-700 text-slate-400';
      badge.textContent = 'Tempo: N/A';
    }
  } catch (e) {
    badge.textContent = 'Tempo: Err';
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
    container.innerHTML = `<div class="text-center py-4 text-slate-500 text-xs">Aucun radiateur détecté.</div>`;
    return;
  }

  const selectedUrls = new Set(currentConfig.selected_device_urls || []);
  container.innerHTML = devices.map(d => {
    const isSelected = selectedUrls.has(d.deviceURL);
    const isCold = d.currentTemperature !== null && d.currentTemperature !== undefined && parseFloat(d.currentTemperature) <= 4.0;
    const tempDisplay = d.currentTemperature !== null && d.currentTemperature !== undefined
      ? `<span class="font-bold ${isCold ? 'text-red-400' : 'text-sky-400'}">${d.currentTemperature}°C</span>`
      : `<span class="text-slate-500">N/A</span>`;

    return `
      <label class="flex items-center justify-between p-3 rounded-xl bg-slate-950 border border-slate-800/80 hover:border-slate-700 transition cursor-pointer select-none">
        <div class="flex items-center space-x-3">
          <input type="checkbox" value="${d.deviceURL}" ${isSelected ? 'checked' : ''}
                 onchange="toggleDeviceSelection('${d.deviceURL}', this.checked)"
                 class="w-4 h-4 rounded text-brand-600 bg-slate-900 border-slate-700">
          <div>
            <div class="text-xs font-semibold text-slate-200">${d.label}</div>
            <div class="text-[10px] text-slate-500">Mode : ${d.heatingMode || 'Inconnu'}</div>
          </div>
        </div>
        <div class="text-right">
          <div class="text-xs">${tempDisplay}</div>
          <div class="text-[10px] text-slate-500">Mesure</div>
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
  showToast(isChecked ? 'Radiateur surveillé' : 'Radiateur retiré', 'info');
  await loadHistory();
}

async function handleLogin(e) {
  e.preventDefault();
  const email = document.getElementById('auth-email').value;
  const password = document.getElementById('auth-password').value;
  const btn = document.getElementById('btn-login');

  btn.disabled = true;
  btn.textContent = 'Connexion en cours...';

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'Échec de connexion');

    showToast('Connexion réussie !', 'success');
    availableDevices = data.devices;
    await loadConfig();
    renderDevices(availableDevices);
    await loadStatus();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Se connecter / Détecter les radiateurs';
  }
}

async function refreshDevices() {
  showToast('Actualisation des données Cozytouch...', 'info');
  await loadDevices();
}

function scrollHistory(dx) {
  const el = document.getElementById('history-scroll-container');
  if (el) el.scrollBy({ left: dx, behavior: 'smooth' });
}

async function deleteHistoryRow(rowId) {
  if (!confirm('Supprimer cet enregistrement du tableau ?')) return;
  try {
    const res = await fetch(`/api/history/${encodeURIComponent(rowId)}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('Enregistrement supprimé.', 'info');
      await loadHistory();
    } else {
      showToast('Erreur lors de la suppression.', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau.', 'error');
  }
}

async function loadHistory() {
  try {
    const res = await fetch('/api/history');
    const data = await res.json();
    const pill = document.getElementById('supabase-pill');
    if (data.supabase) {
      pill.textContent = 'Supabase';
      pill.className = 'text-[10px] px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-800';
    } else {
      pill.textContent = 'Local (éphémère)';
      pill.className = 'text-[10px] px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800';
    }

    const legacyMap = {
      '1er Ch à la mée': 'ch_a_la_mee',
      '1er Ch légende hirondelles': 'ch_legende_hirondelles',
      'RdC Ch verger': 'rdc_ch_verger',
      'RdC Cuisine': 'rdc_cuisine',
    };

    // Option 2 : N'afficher que les radiateurs surveillés (+ ceux ayant une valeur dans l'historique)
    const selectedSet = new Set(currentConfig.selected_device_urls || []);
    const radiatorCols = [];
    for (const d of availableDevices) {
      if (selectedSet.has(d.deviceURL) && !radiatorCols.includes(d.label)) {
        radiatorCols.push(d.label);
      }
    }
    for (const r of (data.rows || [])) {
      const readings = r.readings || {};
      for (const name of Object.keys(readings)) {
        if (!radiatorCols.includes(name)) radiatorCols.push(name);
      }
      for (const [label, colKey] of Object.entries(legacyMap)) {
        if (r[colKey] !== null && r[colKey] !== undefined && !radiatorCols.includes(label)) {
          radiatorCols.push(label);
        }
      }
    }
    if (radiatorCols.length === 0) {
      radiatorCols.push(...Object.keys(legacyMap));
    }

    const thead = document.getElementById('history-table-head');
    thead.innerHTML = `
      <tr class="border-b border-slate-800 text-slate-400">
        <th class="py-2 pr-1.5 font-medium sticky left-0 bg-slate-900 z-10 align-bottom whitespace-nowrap">Date</th>
        ${radiatorCols.map(c => `<th class="th-diag" title="${c}"><div><span>${c}</span></div></th>`).join('')}
        <th class="py-2 px-1 font-medium align-bottom text-center whitespace-nowrap" title="Couleur EDF Tempo">EDF Tempo</th>
        <th class="py-2 px-1 font-medium align-bottom text-center whitespace-nowrap" title="Action effectuée">Action</th>
        <th class="py-2 pl-1 font-medium align-bottom text-right whitespace-nowrap"></th>
      </tr>
    `;

    const tbody = document.getElementById('history-table-body');
    if (!data.rows || data.rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${radiatorCols.length + 4}" class="py-4 text-center text-slate-500">Aucun relevé enregistré.</td></tr>`;
      return;
    }

    const fmtT = (v) => {
      if (v === null || v === undefined) return '<span class="text-slate-600">-</span>';
      const isCold = parseFloat(v) <= 4.0;
      return `<span class="${isCold ? 'text-red-400 font-bold' : 'text-sky-300'}">${v}°</span>`;
    };
    const fmtDate = (iso) => {
      if (!iso) return '-';
      const d = new Date(iso);
      const day = d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
      const time = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      return `<div class="leading-tight"><div>${day}</div><div class="text-[9px] text-slate-500">${time}</div></div>`;
    };
    const fmtTempo = (t) => {
      if (!t) return '<span class="text-slate-600">-</span>';
      if (t === 'Bleu') return '<span class="px-1.5 py-0.5 rounded bg-sky-950 text-sky-300 border border-sky-700 text-[10px] font-semibold">Bleu</span>';
      if (t === 'Blanc') return '<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-900 text-[10px] font-semibold">Blanc</span>';
      if (t === 'Rouge') return '<span class="px-1.5 py-0.5 rounded bg-red-950 text-red-300 border border-red-700 text-[10px] font-semibold">Rouge</span>';
      return `<span class="text-[10px] text-slate-400">${t}</span>`;
    };
    const fmtAction = (a) => {
      if (!a) return '<span class="text-slate-500 text-[10px]">Rien</span>';
      const low = a.toLowerCase();
      if (low.includes('allumé') || low.includes('chauffe')) {
        return `<span title="${a}" class="text-orange-400 font-semibold text-[10px] whitespace-nowrap cursor-help">🔥 Chauffe</span>`;
      }
      return `<span title="${a}" class="text-slate-400 text-[10px] whitespace-nowrap cursor-help">Rien</span>`;
    };

    tbody.innerHTML = data.rows.map(r => {
      const readings = r.readings || {};
      const rowKey = r.id !== undefined && r.id !== null ? r.id : r.recorded_at;
      const cells = radiatorCols.map(colName => {
        let v = readings[colName];
        if (v === undefined && legacyMap[colName]) {
          v = r[legacyMap[colName]];
        }
        return `<td class="py-2 px-1 font-mono text-center whitespace-nowrap">${fmtT(v)}</td>`;
      }).join('');

      return `
        <tr class="hover:bg-slate-800/40">
          <td class="py-1.5 pr-1.5 whitespace-nowrap text-slate-300 sticky left-0 bg-slate-900">${fmtDate(r.recorded_at)}</td>
          ${cells}
          <td class="py-1.5 px-1 text-center whitespace-nowrap">${fmtTempo(r.tempo_color)}</td>
          <td class="py-1.5 px-1 text-center whitespace-nowrap">${fmtAction(r.action_taken)}</td>
          <td class="py-1.5 pl-1 text-right">
            <button onclick="deleteHistoryRow('${String(rowKey).replace(/'/g, "\\'")}')" title="Supprimer"
                    class="p-1 rounded hover:bg-red-950/60 text-slate-500 hover:text-red-400 transition">
              🗑️
            </button>
          </td>
        </tr>
      `;
    }).join('');
  } catch (e) {
    console.error('Erreur chargement historique:', e);
  }
}

async function saveSettings() {
  const payload = {
    temp_threshold: parseFloat(document.getElementById('input-temp-threshold').value),
    extreme_frost_threshold: parseFloat(document.getElementById('input-extreme-threshold').value),
    check_interval_days: parseInt(document.getElementById('input-check-interval').value),
    check_hour: parseInt(document.getElementById('select-check-hour').value),
    night_end_hour: parseInt(document.getElementById('select-night-end').value),
    heating_mode_on: document.getElementById('select-heating-on').value,
    target_temp_on: parseFloat(document.getElementById('input-target-temp-on').value),
    heating_mode_off: document.getElementById('select-heating-off').value,
    ntfy_topic: document.getElementById('input-ntfy-topic').value.trim(),
    pwa_url: document.getElementById('input-pwa-url').value.trim(),
  };

  try {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      showToast('Paramètres enregistrés !', 'success');
      await loadConfig();
    } else {
      showToast('Erreur lors de la sauvegarde.', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau.', 'error');
  }
}

async function testNtfy() {
  await saveSettings();
  try {
    const res = await fetch('/api/action/test-ntfy', { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
    } else {
      showToast(data.detail || 'Erreur test ntfy', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau', 'error');
  }
}

async function runManualCheck() {
  showToast('Relevé Cozytouch en cours...', 'info');
  try {
    const res = await fetch('/api/action/check-now', { method: 'POST' });
    if (res.ok) {
      showToast('Relevé terminé !', 'success');
      await Promise.all([loadDevices(), loadStatus(), loadHistory()]);
    }
  } catch (e) {
    showToast('Erreur lors du relevé.', 'error');
  }
}

async function forceHeatEco() {
  if (!confirm('Allumer les radiateurs surveillés en mode Éco jusqu\'à l\'heure d\'extinction ?')) return;
  try {
    const res = await fetch('/api/action/force-heat', { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, 'success');
      await loadStatus();
    } else {
      showToast(data.detail || 'Erreur', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau', 'error');
  }
}

async function forceStopHeating() {
  try {
    const res = await fetch('/api/action/force-stop', { method: 'POST' });
    if (res.ok) {
      showToast('Tous les radiateurs ont été éteints !', 'info');
      await loadStatus();
    }
  } catch (e) {
    showToast('Erreur lors de l\'extinction.', 'error');
  }
}

async function setBypass(enabled) {
  const msg = enabled
    ? 'Réactiver la surveillance antigel automatique ?'
    : 'Mettre l\'antigel en pause (Débrayage) pour reprendre la main avec l\'appli Cozytouch ?';
  if (!confirm(msg)) return;
  try {
    const res = await fetch('/api/action/bypass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message, enabled ? 'success' : 'info');
      await loadStatus();
    } else {
      showToast(data.detail || 'Erreur', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau', 'error');
  }
}

async function loadStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();

    const badge = document.getElementById('header-status-badge');
    const activeHeatBanner = document.getElementById('active-heat-banner');
    const bypassActiveBar = document.getElementById('bypass-active-bar');
    const bypassPausedBanner = document.getElementById('bypass-paused-banner');

    const isEnabled = data.enabled !== false;
    if (isEnabled) {
      bypassActiveBar.classList.remove('hidden');
      bypassPausedBanner.classList.add('hidden');
    } else {
      bypassActiveBar.classList.add('hidden');
      bypassPausedBanner.classList.remove('hidden');
    }

    if (!isEnabled) {
      activeHeatBanner.classList.add('hidden');
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400"></span><span class="text-amber-300">En pause</span>`;
    } else if (data.active_heating) {
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-orange-500 animate-pulse"></span><span class="text-orange-300">Chauffe</span>`;
      activeHeatBanner.classList.remove('hidden');
      const stopAt = new Date(data.active_heating.stop_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      document.getElementById('active-heat-details').textContent =
        `${data.active_heating.deviceURLs.length} radiateur(s) allumé(s). Extinction à ${stopAt}.`;
    } else {
      activeHeatBanner.classList.add('hidden');
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span class="text-emerald-300">Actif</span>`;
    }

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
