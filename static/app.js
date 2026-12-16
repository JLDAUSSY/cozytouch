// Application Client PWA Cozytouch + EDF Tempo + Supabase

let currentConfig = {};
let availableDevices = [];
let historyRowsCache = [];
let historyRadiatorCols = [];
let chartDays = 15;
let activeChartTab = 'gantt';
let tempChartInstance = null;
let currentTempoColor = null;
let planningData = { temps: {}, schedule: {} };
let selectedPlanningDay = (new Date().getDay() + 6) % 7; // 0 = Lundi .. 6 = Dimanche
let activeProfile = 'antigel';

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

function confirmExcludeWhite(cb) {
  const action = cb.checked ? 'exclure aussi les jours Tempo Blancs' : 'autoriser à nouveau la chauffe les jours Tempo Blancs';
  const ok = confirm(
    `Attention, vous allez modifier « Exclure les jours Blancs » pour ${action}.\n\n` +
    `Êtes-vous certain de vouloir faire cette modification ?`
  );
  if (!ok) {
    cb.checked = !cb.checked;
  }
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
  await Promise.all([loadStatus(), loadTempo(), loadHistory(), loadPlanning()]);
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
    const whiteEl = document.getElementById('input-exclude-white');
    if (whiteEl) {
      whiteEl.checked = Boolean(currentConfig.exclude_white_days);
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
    currentTempoColor = data.libelle || null;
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
        if (!name.startsWith('__') && !radiatorCols.includes(name)) radiatorCols.push(name);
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

    historyRowsCache = data.rows || [];
    historyRadiatorCols = radiatorCols;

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
    exclude_white_days: Boolean(document.getElementById('input-exclude-white')?.checked),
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

        const parts = (log.timestamp || '').split(' ');
        const datePart = parts[0] ? parts[0].split('-').slice(1).reverse().join('/') : '';
        const timePart = parts[1] || log.timestamp || '';
        const stampDisplay = datePart ? `${datePart} ${timePart}` : timePart;

        return `
          <div class="p-2 rounded-lg border ${color} flex items-start space-x-2">
            <span class="text-[10px] text-slate-500 whitespace-nowrap">${stampDisplay}</span>
            <span class="leading-tight text-[11px]">${log.message}</span>
          </div>
        `;
      }).join('');
    }
  } catch (e) {
    console.error('Erreur chargement statut:', e);
  }
}

// --- GRAPHIQUES (Frise de chauffe & Courbes de température) ---

function openChartModal() {
  document.getElementById('chart-modal').classList.remove('hidden');
  renderCharts();
}

function closeChartModal() {
  document.getElementById('chart-modal').classList.add('hidden');
}

function switchChartTab(tab) {
  activeChartTab = tab;
  const ganttView = document.getElementById('chart-gantt-view');
  const tempView = document.getElementById('chart-temp-view');
  const tabGantt = document.getElementById('tab-gantt');
  const tabTemp = document.getElementById('tab-temp');

  if (tab === 'gantt') {
    ganttView.classList.remove('hidden');
    tempView.classList.add('hidden');
    tabGantt.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-orange-600 text-white';
    tabTemp.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700';
  } else {
    ganttView.classList.add('hidden');
    tempView.classList.remove('hidden');
    tabTemp.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-brand-600 text-white';
    tabGantt.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700';
  }
  renderCharts();
}

function setChartDays(days) {
  chartDays = days;
  [7, 15, 30].forEach(d => {
    const btn = document.getElementById(`btn-days-${d}`);
    if (btn) {
      btn.className = d === days
        ? 'px-2 py-0.5 rounded bg-brand-600 text-white font-semibold'
        : 'px-2 py-0.5 rounded bg-slate-800 text-slate-300';
    }
  });
  renderCharts();
}

function getRowTemp(row, colName) {
  const legacyMap = {
    '1er Ch à la mée': 'ch_a_la_mee',
    '1er Ch légende hirondelles': 'ch_legende_hirondelles',
    'RdC Ch verger': 'rdc_ch_verger',
    'RdC Cuisine': 'rdc_cuisine',
  };
  const readings = row.readings || {};
  if (readings[colName] !== undefined && readings[colName] !== null) return parseFloat(readings[colName]);
  if (legacyMap[colName] && row[legacyMap[colName]] !== undefined && row[legacyMap[colName]] !== null) {
    return parseFloat(row[legacyMap[colName]]);
  }
  return null;
}

function wasHeaterOn(row, colName) {
  const readings = row.readings || {};
  if (Array.isArray(readings.__heated)) {
    return readings.__heated.includes(colName);
  }
  // Déduction pour les anciens relevés
  const action = (row.action_taken || '').toLowerCase();
  if (!action.includes('allumé') && !action.includes('chauffe')) return false;
  const threshold = parseFloat(currentConfig.temp_threshold ?? 3.0);
  const t = getRowTemp(row, colName);
  return t !== null && t <= threshold;
}

function renderCharts() {
  const cutoff = Date.now() - chartDays * 86400 * 1000;
  const rows = [...historyRowsCache]
    .filter(r => r.recorded_at && new Date(r.recorded_at).getTime() >= cutoff)
    .reverse(); // Chronologique : plus ancien -> plus récent

  if (activeChartTab === 'gantt') {
    renderGanttChart(rows);
  } else {
    renderTempChart(rows);
  }
}

function renderGanttChart(rows) {
  const container = document.getElementById('chart-gantt-view');
  if (!rows.length || !historyRadiatorCols.length) {
    container.innerHTML = `<div class="text-center py-8 text-slate-500 text-xs">Aucune donnée sur les ${chartDays} derniers jours.</div>`;
    return;
  }

  const tempoDot = (t) => {
    if (t === 'Bleu') return '<span class="inline-block w-2 h-2 rounded-full bg-sky-400" title="Tempo Bleu"></span>';
    if (t === 'Blanc') return '<span class="inline-block w-2 h-2 rounded-full bg-slate-100" title="Tempo Blanc"></span>';
    if (t === 'Rouge') return '<span class="inline-block w-2 h-2 rounded-full bg-red-500" title="Tempo Rouge"></span>';
    return '<span class="inline-block w-2 h-2 rounded-full bg-slate-700"></span>';
  };

  const defaultHours = (() => {
    const startH = parseInt(currentConfig.check_hour ?? 23);
    const endH = parseInt(currentConfig.night_end_hour ?? 6);
    return endH > startH ? endH - startH : 24 - startH + endH;
  })();

  const headerCells = rows.map(r => {
    const d = new Date(r.recorded_at);
    const lbl = d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
    return `
      <th class="px-1 py-1.5 text-center font-normal min-w-[38px]">
        <div class="flex flex-col items-center gap-1">
          ${tempoDot(r.tempo_color)}
          <span class="text-[9px] text-slate-400">${lbl}</span>
        </div>
      </th>
    `;
  }).join('');

  const bodyRows = historyRadiatorCols.map(rad => {
    let totalHours = 0;
    const cells = rows.map(r => {
      const heated = wasHeaterOn(r, rad);
      const t = getRowTemp(r, rad);
      const hrs = (r.readings && r.readings.__hours) ? parseFloat(r.readings.__hours) : defaultHours;
      if (heated) totalHours += hrs;

      const dStr = new Date(r.recorded_at).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
      const infoText = `${dStr} • ${rad} : ${t !== null ? t + '°C' : 'N/A'} — ${heated ? '🔥 Allumé (' + hrs + 'h)' : 'Éteint'}`;

      if (heated) {
        return `
          <td class="px-0.5 py-1.5 text-center">
            <button type="button" onclick="showToast('${infoText.replace(/'/g, "\\'")}', 'info')"
                    class="w-full h-6 rounded-md bg-gradient-to-r from-orange-600 to-amber-500 text-white text-[9px] font-bold shadow shadow-orange-600/30 flex items-center justify-center">
              ${hrs}h
            </button>
          </td>
        `;
      }
      return `
        <td class="px-0.5 py-1.5 text-center">
          <button type="button" onclick="showToast('${infoText.replace(/'/g, "\\'")}', 'info')"
                  class="w-full h-6 rounded-md bg-slate-950 border border-slate-800/80 text-[9px] text-slate-600 flex items-center justify-center">
            ${t !== null ? t + '°' : '-'}
          </button>
        </td>
      `;
    }).join('');

    return `
      <tr class="border-t border-slate-800/70">
        <td class="py-1.5 pr-2 sticky left-0 bg-slate-900 z-10 whitespace-nowrap">
          <div class="text-[11px] font-semibold text-slate-200">${rad}</div>
          <div class="text-[9px] ${totalHours > 0 ? 'text-orange-400 font-semibold' : 'text-slate-500'}">Total : ${totalHours}h</div>
        </td>
        ${cells}
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="text-[11px] text-slate-400 flex flex-wrap items-center gap-3">
      <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-orange-500 inline-block"></span> Chauffe commandée</span>
      <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-sky-400 inline-block"></span> Bleu</span>
      <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-slate-100 inline-block"></span> Blanc</span>
      <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-red-500 inline-block"></span> Rouge</span>
    </div>
    <div class="overflow-x-auto">
      <table class="w-full border-collapse">
        <thead>
          <tr>
            <th class="py-1.5 pr-2 text-left text-[10px] text-slate-400 sticky left-0 bg-slate-900 z-10">Radiateur</th>
            ${headerCells}
          </tr>
        </thead>
        <tbody>
          ${bodyRows}
        </tbody>
      </table>
    </div>
  `;
}

function renderTempChart(rows) {
  const canvas = document.getElementById('temp-chart-canvas');
  if (tempChartInstance) {
    tempChartInstance.destroy();
    tempChartInstance = null;
  }
  if (!rows.length || typeof Chart === 'undefined') return;

  const labels = rows.map(r => {
    const d = new Date(r.recorded_at);
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
  });

  const palette = ['#38bdf8', '#fb923c', '#34d399', '#f472b6', '#a78bfa', '#facc15'];
  const datasets = historyRadiatorCols.map((rad, idx) => ({
    label: rad,
    data: rows.map(r => getRowTemp(r, rad)),
    borderColor: palette[idx % palette.length],
    backgroundColor: palette[idx % palette.length],
    tension: 0.25,
    spanGaps: true,
    pointRadius: 3,
  }));

  const threshold = parseFloat(currentConfig.temp_threshold ?? 3.0);
  datasets.push({
    label: `Seuil (${threshold}°C)`,
    data: rows.map(() => threshold),
    borderColor: '#ef4444',
    borderDash: [5, 5],
    pointRadius: 0,
    borderWidth: 1.5,
  });

  tempChartInstance = new Chart(canvas, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: { color: '#cbd5e1', font: { size: 10 } }
        }
      },
      scales: {
        x: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: '#1e293b' } },
        y: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: '#1e293b' } }
      }
    }
  });
}

function loadImageAsync(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function exportChartImage() {
  const cutoff = Date.now() - chartDays * 86400 * 1000;
  const rows = [...historyRowsCache]
    .filter(r => r.recorded_at && new Date(r.recorded_at).getTime() >= cutoff)
    .reverse();

  if (!rows.length) {
    showToast('Aucune donnée à exporter.', 'warning');
    return;
  }

  const logo = await loadImageAsync('/static/icons/jldapps-logo.png');
  const pad = 28;
  const headerH = 74;
  const footerH = 38;

  let bodyW = 900;
  let bodyH = 420;

  if (activeChartTab === 'gantt') {
    const labelColW = 210;
    const cellW = Math.max(46, Math.floor((860 - labelColW) / Math.max(rows.length, 1)));
    bodyW = Math.max(760, labelColW + rows.length * cellW + 20);
    bodyH = 54 + historyRadiatorCols.length * 46 + 20;
  }

  const canvas = document.createElement('canvas');
  const scale = 2;
  const totalW = bodyW + pad * 2;
  const totalH = headerH + bodyH + footerH + pad;
  canvas.width = totalW * scale;
  canvas.height = totalH * scale;

  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  // Fond sombre
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, totalW, totalH);

  // En-tête : Cozytouch Antigel by JLDApps + Logo
  let titleX = pad;
  if (logo) {
    const logoH = 38;
    const logoW = (logo.width / logo.height) * logoH;
    ctx.drawImage(logo, pad, 18, logoW, logoH);
    titleX += logoW + 12;
  }

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('Cozytouch Antigel by JLDApps', titleX, 36);

  const subTitle = activeChartTab === 'gantt'
    ? `Périodes de chauffe — ${chartDays} derniers jours`
    : `Évolution des températures — ${chartDays} derniers jours`;
  ctx.fillStyle = '#94a3b8';
  ctx.font = '12px sans-serif';
  ctx.fillText(subTitle, titleX, 54);

  // Ligne de séparation
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, headerH);
  ctx.lineTo(totalW - pad, headerH);
  ctx.stroke();

  const bodyTop = headerH + 14;

  if (activeChartTab === 'gantt') {
    const labelColW = 210;
    const cellW = Math.max(46, Math.floor((bodyW - labelColW) / Math.max(rows.length, 1)));
    const defaultHours = (() => {
      const startH = parseInt(currentConfig.check_hour ?? 23);
      const endH = parseInt(currentConfig.night_end_hour ?? 6);
      return endH > startH ? endH - startH : 24 - startH + endH;
    })();

    // En-têtes de dates + pastilles Tempo
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText('Radiateur', pad, bodyTop + 26);

    rows.forEach((r, idx) => {
      const x = pad + labelColW + idx * cellW + cellW / 2;
      const t = r.tempo_color;
      ctx.fillStyle = t === 'Bleu' ? '#38bdf8' : t === 'Blanc' ? '#f8fafc' : t === 'Rouge' ? '#ef4444' : '#475569';
      ctx.beginPath();
      ctx.arc(x, bodyTop + 10, 4.5, 0, Math.PI * 2);
      ctx.fill();

      const d = new Date(r.recorded_at);
      const lbl = d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(lbl, x, bodyTop + 28);
    });
    ctx.textAlign = 'left';

    // Lignes par radiateur
    historyRadiatorCols.forEach((rad, rIdx) => {
      const y = bodyTop + 44 + rIdx * 46;
      ctx.strokeStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(pad, y - 4);
      ctx.lineTo(totalW - pad, y - 4);
      ctx.stroke();

      let totalHours = 0;
      rows.forEach((r, cIdx) => {
        const heated = wasHeaterOn(r, rad);
        const temp = getRowTemp(r, rad);
        const hrs = (r.readings && r.readings.__hours) ? parseFloat(r.readings.__hours) : defaultHours;
        if (heated) totalHours += hrs;

        const bx = pad + labelColW + cIdx * cellW + 3;
        const bw = cellW - 6;
        const bh = 26;
        const by = y + 4;

        ctx.fillStyle = heated ? '#ea580c' : '#020617';
        ctx.strokeStyle = heated ? '#f97316' : '#1e293b';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 5);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = heated ? '#ffffff' : '#64748b';
        ctx.font = heated ? 'bold 10px sans-serif' : '10px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(heated ? `${hrs}h` : (temp !== null ? `${temp}°` : '-'), bx + bw / 2, by + 17);
      });

      ctx.textAlign = 'left';
      ctx.fillStyle = '#f1f5f9';
      ctx.font = 'bold 12px sans-serif';
      ctx.fillText(rad, pad, y + 16);
      ctx.fillStyle = totalHours > 0 ? '#fb923c' : '#64748b';
      ctx.font = '10px sans-serif';
      ctx.fillText(`Total : ${totalHours}h`, pad, y + 31);
    });
  } else {
    const tempCanvas = document.getElementById('temp-chart-canvas');
    if (tempCanvas) {
      ctx.drawImage(tempCanvas, pad, bodyTop, bodyW, bodyH - 16);
    }
  }

  // Pied de page en bas à droite : date et heure d'enregistrement
  const now = new Date();
  const stamp = `Enregistré le ${now.toLocaleDateString('fr-FR')} à ${now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  ctx.fillStyle = '#94a3b8';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(stamp, totalW - pad, totalH - 14);
  ctx.textAlign = 'left';

  // Téléchargement dans le dossier Téléchargements
  const fileStamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cozytouch_graphique_${fileStamp}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Graphique téléchargé !', 'success');
  }, 'image/png');
}

// --- PLANNING HORAIRE (0h-24h x Radiateurs) ---

function switchMainTab(tab) {
  const vAntigel = document.getElementById('view-antigel');
  const vPlanning = document.getElementById('view-planning');
  const bAntigel = document.getElementById('main-tab-antigel');
  const bPlanning = document.getElementById('main-tab-planning');

  if (tab === 'planning') {
    vAntigel.classList.add('hidden');
    vPlanning.classList.remove('hidden');
    bPlanning.className = 'py-2 px-3 rounded-xl text-xs font-bold bg-brand-600 text-white shadow transition';
    bAntigel.className = 'py-2 px-3 rounded-xl text-xs font-bold text-slate-300 hover:bg-slate-800 transition';
    renderPlanningGrid();
  } else {
    vPlanning.classList.add('hidden');
    vAntigel.classList.remove('hidden');
    bAntigel.className = 'py-2 px-3 rounded-xl text-xs font-bold bg-brand-600 text-white shadow transition';
    bPlanning.className = 'py-2 px-3 rounded-xl text-xs font-bold text-slate-300 hover:bg-slate-800 transition';
  }
}

async function loadPlanning() {
  try {
    const res = await fetch('/api/planning');
    const data = await res.json();
    activeProfile = data.active_profile || 'antigel';
    planningData = data.planning || { temps: {}, schedule: {} };
    if (!planningData.temps) planningData.temps = {};
    if (!planningData.schedule) planningData.schedule = {};
    updateProfileBanner();
    selectPlanningDay(selectedPlanningDay);
  } catch (e) {
    console.error('Erreur chargement planning:', e);
  }
}

function updateProfileBanner() {
  const statusEl = document.getElementById('planning-profile-status');
  const btnEl = document.getElementById('btn-activate-planning');
  if (!statusEl || !btnEl) return;

  if (activeProfile === 'planning') {
    statusEl.innerHTML = 'Mode actuel : <span class="text-emerald-400 font-bold">📅 Planning actif</span>';
    btnEl.textContent = '❄️ Revenir en Antigel';
    btnEl.onclick = () => activateProfile('antigel');
    btnEl.className = 'px-3 py-1.5 rounded-xl text-xs font-semibold bg-sky-700 hover:bg-sky-600 text-white transition';
  } else {
    statusEl.innerHTML = 'Mode actuel : <span class="text-sky-400 font-bold">❄️ Antigel (Absence)</span>';
    btnEl.textContent = '▶️ Activer le Planning';
    btnEl.onclick = () => activateProfile('planning');
    btnEl.className = 'px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition';
  }
}

async function activateProfile(profile) {
  const label = profile === 'planning' ? '📅 Planning (Présence)' : '❄️ Antigel (Absence)';
  if (!confirm(`Basculer en mode ${label} ?`)) return;
  try {
    const res = await fetch('/api/action/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile })
    });
    if (res.ok) {
      activeProfile = profile;
      updateProfileBanner();
      showToast(`Mode ${label} activé !`, 'success');
      await loadStatus();
    } else {
      showToast('Erreur changement de mode.', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau.', 'error');
  }
}

function selectPlanningDay(dayIdx) {
  selectedPlanningDay = dayIdx;
  const btns = document.querySelectorAll('#planning-day-tabs button');
  btns.forEach(b => {
    const d = parseInt(b.dataset.day);
    b.className = d === dayIdx
      ? 'py-1.5 rounded-lg text-xs font-bold bg-brand-600 text-white'
      : 'py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700';
  });
  renderPlanningGrid();
  updateCopyPasteButtons();
}

function getPlanningTempoStyle(mode) {
  if (!mode || mode === 'off') {
    return 'bg-slate-950 text-slate-600 border border-slate-800/80';
  }
  if (currentTempoColor === 'Bleu') {
    return 'bg-sky-600 text-white font-bold border border-sky-400';
  }
  if (currentTempoColor === 'Blanc') {
    return 'bg-slate-100 text-slate-900 font-bold border border-slate-300';
  }
  if (currentTempoColor === 'Rouge') {
    return 'bg-red-600 text-white font-bold border border-red-400';
  }
  return 'bg-brand-600 text-white font-bold border border-sky-400';
}

function renderPlanningGrid() {
  const thead = document.getElementById('planning-table-head');
  const tbody = document.getElementById('planning-table-body');
  if (!thead || !tbody) return;

  if (!availableDevices.length) {
    thead.innerHTML = '';
    tbody.innerHTML = `<tr><td class="py-6 text-center text-slate-500 text-xs">Aucun radiateur détecté. Connectez-vous dans l'onglet Antigel.</td></tr>`;
    return;
  }

  const dayKey = String(selectedPlanningDay);
  const daySched = planningData.schedule[dayKey] || {};

  thead.innerHTML = `
    <tr class="border-b border-slate-800 text-slate-400">
      <th class="py-2 pr-1.5 font-medium sticky left-0 bg-slate-900 z-10 align-bottom whitespace-nowrap">Heure</th>
      ${availableDevices.map(d => {
        const t = planningData.temps[d.deviceURL] || { eco: 16, normal: 19 };
        const ecoT = t.eco ?? 16;
        const normT = t.normal ?? 19;
        return `
          <th class="align-bottom px-0.5 pb-1">
            <div class="th-vert" title="${d.label}">${d.label}</div>
            <button type="button" onclick="editRadiatorTemps('${d.deviceURL}', '${d.label.replace(/'/g, "\\'")}')"
                    class="mt-1 px-1 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[9px] text-sky-300 border border-slate-700 whitespace-nowrap block mx-auto"
                    title="Modifier Éco / Normal">
              ${ecoT}°/${normT}°
            </button>
          </th>
        `;
      }).join('')}
    </tr>
  `;

  let bodyHtml = '';
  for (let h = 0; h < 24; h++) {
    const hStr = String(h);
    const hLabel = `${String(h).padStart(2, '0')}h–${String((h + 1) % 24).padStart(2, '0')}h`;
    const cells = availableDevices.map(d => {
      const devSched = daySched[d.deviceURL] || {};
      const mode = devSched[hStr] || 'off';
      const txt = mode === 'eco' ? 'E' : mode === 'normal' ? 'N' : '-';
      const cls = getPlanningTempoStyle(mode);
      return `
        <td class="p-0.5 text-center">
          <button type="button" onclick="cyclePlanningCell('${d.deviceURL}', ${h})"
                  class="w-full h-6 rounded ${cls} text-[10px] transition active:scale-95">
            ${txt}
          </button>
        </td>
      `;
    }).join('');

    bodyHtml += `
      <tr>
        <td class="py-0.5 pr-1.5 text-[10px] font-mono text-slate-400 sticky left-0 bg-slate-900 whitespace-nowrap">${hLabel}</td>
        ${cells}
      </tr>
    `;
  }
  tbody.innerHTML = bodyHtml;
}

function cyclePlanningCell(deviceUrl, hour) {
  const dayKey = String(selectedPlanningDay);
  const hStr = String(hour);
  if (!planningData.schedule[dayKey]) planningData.schedule[dayKey] = {};
  if (!planningData.schedule[dayKey][deviceUrl]) planningData.schedule[dayKey][deviceUrl] = {};

  const cur = planningData.schedule[dayKey][deviceUrl][hStr] || 'off';
  const next = cur === 'off' ? 'eco' : cur === 'eco' ? 'normal' : 'off';
  planningData.schedule[dayKey][deviceUrl][hStr] = next;
  renderPlanningGrid();
  updateCopyPasteButtons();
}

function editRadiatorTemps(deviceUrl, label) {
  const cur = planningData.temps[deviceUrl] || { eco: 16, normal: 19 };
  const ecoStr = prompt(`${label}\nTempérature ÉCO (°C, min 7°C) :`, cur.eco ?? 16);
  if (ecoStr === null) return;
  const normStr = prompt(`${label}\nTempérature NORMAL (°C, min 7°C) :`, cur.normal ?? 19);
  if (normStr === null) return;

  const eco = Math.max(7, Math.min(28, parseFloat(ecoStr) || 16));
  const normal = Math.max(7, Math.min(28, parseFloat(normStr) || 19));
  planningData.temps[deviceUrl] = { eco, normal };
  renderPlanningGrid();
  updateCopyPasteButtons();
}

let copiedDayBuffer = null;
let copiedDaySourceIdx = null;
const DAY_SHORT_NAMES = ['Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa', 'Di'];

function updateCopyPasteButtons() {
  const pasteBtn = document.getElementById('btn-paste-day');
  if (!pasteBtn) return;
  if (copiedDayBuffer !== null && copiedDaySourceIdx !== null) {
    const srcName = DAY_SHORT_NAMES[copiedDaySourceIdx];
    const dstName = DAY_SHORT_NAMES[selectedPlanningDay];
    pasteBtn.disabled = false;
    pasteBtn.textContent = `📥 Coller (${srcName} ➔ ${dstName})`;
    pasteBtn.className = 'px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs text-white font-semibold transition';
  } else {
    pasteBtn.disabled = true;
    pasteBtn.textContent = '📥 Coller';
    pasteBtn.className = 'px-2.5 py-1 rounded-lg bg-slate-800/50 text-xs text-slate-500 font-medium border border-slate-800 transition cursor-not-allowed';
  }
}

function copySelectedDay() {
  const srcKey = String(selectedPlanningDay);
  copiedDayBuffer = JSON.parse(JSON.stringify(planningData.schedule[srcKey] || {}));
  copiedDaySourceIdx = selectedPlanningDay;
  updateCopyPasteButtons();
  showToast(`Journée ${DAY_SHORT_NAMES[selectedPlanningDay]} copiée ! Sélectionnez un autre jour puis cliquez Coller.`, 'info');
}

function pasteToSelectedDay() {
  if (copiedDayBuffer === null) return;
  const dstKey = String(selectedPlanningDay);
  planningData.schedule[dstKey] = JSON.parse(JSON.stringify(copiedDayBuffer));
  renderPlanningGrid();
  showToast(`Planning collé sur ${DAY_SHORT_NAMES[selectedPlanningDay]} ! Pensez à enregistrer.`, 'success');
}

async function savePlanning() {
  try {
    const res = await fetch('/api/planning', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        temps: planningData.temps,
        schedule: planningData.schedule,
        apply_now: true
      })
    });
    if (res.ok) {
      showToast('Planning enregistré !', 'success');
    } else {
      showToast('Erreur lors de la sauvegarde du planning.', 'error');
    }
  } catch (e) {
    showToast('Erreur réseau.', 'error');
  }
}
