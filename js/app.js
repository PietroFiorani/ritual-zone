import {
  FUEL_TYPES,
  OUT_OF_ZONE_PAYOUT_EUR,
  RITUAL_ORIGIN,
  computeMonthlySummary,
  computeShiftStats,
  evaluateAddress,
  fuelCostForKm,
  parseFoodBookingZones,
  partitionTrips,
  recalculateReorderedStops
} from './geometry.js';
import {
  computeDriveDistanceKm,
  resetPlacesSession,
  resolvePlaceCoordinates,
  searchAddressSuggestions
} from './maps.js';
import {
  loadPersistedState,
  prependHistoryList,
  savePersistedState,
  upsertShiftList
} from './storage.js';

const persisted = loadPersistedState();

const state = {
  screen: 'home', // 'home' | 'shift' | 'quick'
  activeShiftId: null,
  zones: [],
  ...persisted,
  query: '',
  suggestions: [],
  isSearching: false,
  isResolving: false,
  isComputingRoute: false,
  lookupResult: null,
  errorMessage: null,
  historyExpanded: false
};

let debounceTimer = null;

const appEl = document.getElementById('app');
const settingsDialog = document.getElementById('settings-dialog');
const closeShiftDialog = document.getElementById('close-shift-dialog');
const tipDialog = document.getElementById('tip-dialog');
const deleteShiftDialog = document.getElementById('delete-shift-dialog');

// Light-dismiss fallback for browsers without closedby="any"
for (const dlg of [settingsDialog, closeShiftDialog, tipDialog, deleteShiftDialog]) {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
}

function fmtEur(v) {
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(Number(v || 0));
}

function fmtKm(v, est = false) {
  return `${est ? '~' : ''}${Number(v || 0).toFixed(1).replace('.', ',')} km`;
}

function fmtDate(ms) {
  const s = new Intl.DateTimeFormat('it-IT', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ms));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function fmtTime(ms) {
  return new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
}

function fmtMonthYear() {
  const s = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' }).format(new Date());
  return s.toUpperCase();
}

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function parseNum(str) {
  const n = Number(String(str ?? '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function persist() {
  savePersistedState(state);
}

function getActiveShift() {
  return state.shifts.find((s) => s.id === state.activeShiftId) || null;
}

function clearSearchState() {
  clearTimeout(debounceTimer);
  resetPlacesSession();
  state.query = '';
  state.suggestions = [];
  state.isSearching = false;
  state.isResolving = false;
  state.lookupResult = null;
  state.errorMessage = null;
}

function reEvaluateLookup() {
  if (!state.lookupResult) return;
  state.lookupResult = evaluateAddress(
    state.lookupResult.coordinates,
    state.lookupResult.formattedAddress,
    state.zones,
    state.customPayouts
  );
}

// --- Navigation & Shift Actions ---

function openHome() {
  clearSearchState();
  state.screen = 'home';
  state.activeShiftId = null;
  render();
}

function openQuickSearch() {
  clearSearchState();
  state.screen = 'quick';
  state.activeShiftId = null;
  render();
}

function createNewShift() {
  clearSearchState();
  const shift = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    startedAtMs: Date.now(),
    closedAtMs: null,
    stops: [],
    lastLat: null,
    lastLng: null,
    hoursWorked: null,
    hourlyRateEur: state.defaultHourlyRateEur,
    tipsEur: 0,
    fuelType: null,
    fuelPricePerUnitEur: null,
    fuelConsumptionPer100Km: null
  };
  state.shifts = upsertShiftList(state.shifts, shift);
  state.activeShiftId = shift.id;
  state.screen = 'shift';
  persist();
  render();
}

function openShift(shiftId) {
  clearSearchState();
  state.activeShiftId = shiftId;
  state.screen = 'shift';
  render();
}

function deleteShift(shiftId) {
  state.shifts = state.shifts.filter((s) => s.id !== shiftId);
  if (state.activeShiftId === shiftId) {
    state.screen = 'home';
    state.activeShiftId = null;
  }
  persist();
  render();
}

function onQueryInput(newQuery) {
  state.query = newQuery;
  state.errorMessage = null;
  clearTimeout(debounceTimer);

  const trimmed = newQuery.trim();
  if (!trimmed) {
    resetPlacesSession();
    state.suggestions = [];
    state.isSearching = false;
    renderSearchParts();
    return;
  }
  if (trimmed.length < 3 || !state.apiKey.trim()) {
    state.suggestions = [];
    state.isSearching = false;
    renderSearchParts();
    return;
  }

  debounceTimer = setTimeout(async () => {
    state.isSearching = true;
    renderSearchParts();
    try {
      state.suggestions = await searchAddressSuggestions(state.apiKey, trimmed);
      state.errorMessage = null;
    } catch (err) {
      state.suggestions = [];
      state.errorMessage = err?.message || 'Errore ricerca Google Places. Controlla la API key nelle Impostazioni.';
    } finally {
      state.isSearching = false;
      renderSearchParts();
    }
  }, 350);
}

async function onSelectSuggestion(index) {
  const suggestion = state.suggestions[index];
  if (!suggestion) return;
  clearTimeout(debounceTimer);

  const displayQuery = suggestion.secondaryText
    ? `${suggestion.primaryText}, ${suggestion.secondaryText}`
    : suggestion.primaryText;

  state.query = displayQuery;
  state.suggestions = [];
  state.isSearching = false;
  state.isResolving = true;
  state.errorMessage = null;
  render();

  try {
    const resolved = await resolvePlaceCoordinates(suggestion);
    const formatted = resolved.formattedAddress || displayQuery;
    const lookup = evaluateAddress(resolved.coordinates, formatted, state.zones, state.customPayouts);
    state.lookupResult = lookup;
    if (state.screen === 'quick') {
      state.history = prependHistoryList(state.history, {
        address: displayQuery,
        zoneLabel: lookup.matched ? lookup.zone.displayName : 'Fuori zona',
        colorHex: lookup.matched ? lookup.zone.colorHex : null,
        payoutEur: lookup.matched ? lookup.effectivePayoutEur : null,
        timestampMs: Date.now()
      });
      persist();
    }
  } catch (err) {
    state.errorMessage = err?.message || 'Impossibile ottenere le coordinate di questo indirizzo.';
  } finally {
    state.isResolving = false;
    render();
  }
}

async function addCurrentDeliveryToShift() {
  const shift = getActiveShift();
  const result = state.lookupResult;
  if (!shift || !result || state.isComputingRoute) return;

  const stats = computeShiftStats(shift, state.fuelConfig);
  const stopLabel = state.query.trim() || result.formattedAddress;
  state.isComputingRoute = true;
  render();

  try {
    const dist = await computeDriveDistanceKm(state.apiKey, stats.currentOrigin, result.coordinates);
    const now = Date.now();
    const stop = {
      id: now,
      type: 'DELIVERY',
      label: stopLabel,
      zoneLabel: result.matched ? result.zone.displayName : 'Fuori zona',
      colorHex: result.matched ? result.zone.colorHex : null,
      payoutEur: result.matched ? result.effectivePayoutEur : OUT_OF_ZONE_PAYOUT_EUR,
      tipEur: 0,
      legKm: dist.km,
      isEstimatedKm: dist.isEstimated,
      timestampMs: now,
      lat: result.coordinates.lat,
      lng: result.coordinates.lng
    };
    const updated = {
      ...shift,
      stops: [...shift.stops, stop],
      lastLat: result.coordinates.lat,
      lastLng: result.coordinates.lng
    };
    state.shifts = upsertShiftList(state.shifts, updated);
    persist();
    clearSearchState();
  } finally {
    state.isComputingRoute = false;
    render();
  }
}

async function returnToRitual() {
  const shift = getActiveShift();
  if (!shift || state.isComputingRoute) return;
  const stats = computeShiftStats(shift, state.fuelConfig);
  if (!stats.isOutForDelivery) return;

  state.isComputingRoute = true;
  render();

  try {
    const dist = await computeDriveDistanceKm(state.apiKey, stats.currentOrigin, RITUAL_ORIGIN);
    const now = Date.now();
    const stop = {
      id: now,
      type: 'RETURN_TO_RITUAL',
      label: 'Ritorno al Ritual',
      zoneLabel: '',
      colorHex: null,
      payoutEur: 0,
      tipEur: 0,
      legKm: dist.km,
      isEstimatedKm: dist.isEstimated,
      timestampMs: now
    };
    const updated = {
      ...shift,
      stops: [...shift.stops, stop],
      lastLat: null,
      lastLng: null
    };
    state.shifts = upsertShiftList(state.shifts, updated);
    persist();
  } finally {
    state.isComputingRoute = false;
    render();
  }
}

function undoLastStop() {
  const shift = getActiveShift();
  if (!shift || shift.stops.length === 0 || state.isComputingRoute) return;
  const remaining = shift.stops.slice(0, -1);
  const last = remaining[remaining.length - 1];
  const updated = {
    ...shift,
    stops: remaining,
    lastLat: last?.type === 'DELIVERY' ? (last.lat ?? null) : null,
    lastLng: last?.type === 'DELIVERY' ? (last.lng ?? null) : null
  };
  state.shifts = upsertShiftList(state.shifts, updated);
  persist();
  render();
}

async function reorderStops(reorderedStops) {
  const shift = getActiveShift();
  if (!shift || state.isComputingRoute) return;
  const sameOrder =
    reorderedStops.length === shift.stops.length &&
    reorderedStops.every((s, idx) => s.id === shift.stops[idx].id);
  if (sameOrder) return;

  state.isComputingRoute = true;
  render();

  try {
    const updatedStops = await recalculateReorderedStops(
      shift.stops,
      reorderedStops,
      (from, to) => computeDriveDistanceKm(state.apiKey, from, to)
    );
    const last = updatedStops[updatedStops.length - 1];
    const updated = {
      ...shift,
      stops: updatedStops,
      lastLat: last?.type === 'DELIVERY' ? (last.lat ?? null) : null,
      lastLng: last?.type === 'DELIVERY' ? (last.lng ?? null) : null
    };
    state.shifts = upsertShiftList(state.shifts, updated);
    persist();
  } finally {
    state.isComputingRoute = false;
    render();
  }
}

function updateStopTip(stopId, tipEur) {
  const shift = getActiveShift();
  if (!shift) return;
  const updated = {
    ...shift,
    stops: shift.stops.map((s) =>
      s.id === stopId && s.type === 'DELIVERY' ? { ...s, tipEur: Math.max(0, tipEur) } : s
    )
  };
  state.shifts = upsertShiftList(state.shifts, updated);
  persist();
  render();
}

function closeShift(hoursWorked, hourlyRateEur, totalTipsEur, fuelConsumptionPer100Km) {
  const shift = getActiveShift();
  if (!shift) return;
  const stats = computeShiftStats(shift, state.fuelConfig);
  const extraTips = Math.max(0, totalTipsEur - stats.deliveryTipsEur);
  const updated = {
    ...shift,
    closedAtMs: shift.closedAtMs ?? Date.now(),
    hoursWorked,
    hourlyRateEur,
    tipsEur: extraTips,
    fuelType: stats.activeFuel.fuelType,
    fuelPricePerUnitEur: stats.activeFuel.pricePerUnitEur,
    fuelConsumptionPer100Km: Math.max(0, fuelConsumptionPer100Km),
    lastLat: null,
    lastLng: null
  };
  state.shifts = upsertShiftList(state.shifts, updated);
  persist();
  openHome();
}

// --- Dialogs ---

function openDeleteShiftDialog(shift) {
  deleteShiftDialog.innerHTML = `
    <h2 id="delete-shift-title" style="margin:0 0 8px;font-size:19px;">Elimina serata?</h2>
    <p class="text-muted" style="margin:0 0 12px;font-size:14px;">
      Vuoi eliminare definitivamente la serata del ${esc(fmtDate(shift.startedAtMs))}?
    </p>
    <div class="dialog-actions">
      <button type="button" class="btn-ghost" id="del-cancel" autofocus>Annulla</button>
      <button type="button" class="btn-solid" id="del-confirm" style="background:var(--red);color:#fff;">Elimina</button>
    </div>
  `;
  deleteShiftDialog.querySelector('#del-cancel').onclick = () => deleteShiftDialog.close();
  deleteShiftDialog.querySelector('#del-confirm').onclick = () => {
    deleteShiftDialog.close();
    deleteShift(shift.id);
  };
  deleteShiftDialog.showModal();
}

function openStopTipDialog(stop) {
  const initial = stop.tipEur > 0 ? stop.tipEur.toFixed(2).replace('.', ',') : '';
  tipDialog.innerHTML = `
    <h2 id="tip-dialog-title" style="margin:0 0 8px;font-size:19px;">Mancia consegna</h2>
    <p style="margin:0 0 12px;font-size:14px;">${esc(stop.label)}</p>
    <div class="preset-row" style="margin-bottom:12px;">
      ${[0, 1, 2, 5].map((p) => `<button type="button" class="btn-outline" data-preset="${p}">${p === 0 ? '0 €' : `+${p} €`}</button>`).join('')}
    </div>
    <div class="field">
      <label for="tip-input">Importo mancia (€)</label>
      <input id="tip-input" class="field-input" inputmode="decimal" placeholder="0,00" value="${esc(initial)}" autofocus>
    </div>
    <div class="dialog-actions">
      <button type="button" class="btn-ghost" id="tip-cancel">Annulla</button>
      <button type="button" class="btn-solid" id="tip-save">Salva</button>
    </div>
  `;
  const input = tipDialog.querySelector('#tip-input');
  tipDialog.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.onclick = () => {
      const val = Number(btn.dataset.preset);
      input.value = val === 0 ? '' : val.toFixed(2).replace('.', ',');
    };
  });
  tipDialog.querySelector('#tip-cancel').onclick = () => tipDialog.close();
  tipDialog.querySelector('#tip-save').onclick = () => {
    const val = parseNum(input.value) ?? 0;
    tipDialog.close();
    updateStopTip(stop.id, val);
  };
  tipDialog.showModal();
}

function openCloseShiftDialog(shift) {
  const stats = computeShiftStats(shift, state.fuelConfig);
  const fuelMeta = FUEL_TYPES[stats.activeFuel.fuelType] || FUEL_TYPES.BENZINA;
  const initHours = (shift.hoursWorked ?? state.defaultShiftHours).toFixed(1).replace('.', ',');
  const initRate = (shift.hourlyRateEur ?? state.defaultHourlyRateEur).toFixed(2).replace('.', ',');
  const initTips = stats.totalTipsEur > 0 ? stats.totalTipsEur.toFixed(2).replace('.', ',') : '';
  const initCons = stats.activeFuel.consumptionPer100Km.toFixed(1).replace('.', ',');

  closeShiftDialog.innerHTML = `
    <h2 id="close-shift-title" style="margin:0 0 12px;font-size:19px;">Chiudi serata</h2>
    <div class="field-grid" style="margin-bottom:10px;">
      <div class="field">
        <label for="cs-hours">Ore (h)</label>
        <input id="cs-hours" class="field-input" inputmode="decimal" value="${esc(initHours)}" autofocus>
      </div>
      <div class="field">
        <label for="cs-rate">€/ora</label>
        <input id="cs-rate" class="field-input" inputmode="decimal" value="${esc(initRate)}">
      </div>
    </div>
    <div class="field-grid">
      <div class="field">
        <label for="cs-tips">Mance totali (€)</label>
        <input id="cs-tips" class="field-input" inputmode="decimal" placeholder="0,00" value="${esc(initTips)}">
      </div>
      <div class="field">
        <label for="cs-cons">Consumo (${esc(fuelMeta.consumptionUnit)})</label>
        <input id="cs-cons" class="field-input" inputmode="decimal" value="${esc(initCons)}">
      </div>
    </div>
    <div class="divider"></div>
    <div class="breakdown" id="cs-preview"></div>
    <div class="dialog-actions">
      <button type="button" class="btn-ghost" id="cs-cancel">Annulla</button>
      <button type="button" class="btn-solid" id="cs-confirm">Salva e chiudi</button>
    </div>
  `;

  const hoursIn = closeShiftDialog.querySelector('#cs-hours');
  const rateIn = closeShiftDialog.querySelector('#cs-rate');
  const tipsIn = closeShiftDialog.querySelector('#cs-tips');
  const consIn = closeShiftDialog.querySelector('#cs-cons');
  const preview = closeShiftDialog.querySelector('#cs-preview');

  const updatePreview = () => {
    const h = parseNum(hoursIn.value) ?? 0;
    const r = parseNum(rateIn.value) ?? 0;
    const t = parseNum(tipsIn.value) ?? 0;
    const c = parseNum(consIn.value) ?? stats.activeFuel.consumptionPer100Km;
    const hourly = h * r;
    const fuel = fuelCostForKm(stats.totalKm, { ...stats.activeFuel, consumptionPer100Km: c });
    const net = stats.deliveriesPayoutEur + hourly + t - fuel;
    preview.innerHTML = `
      <div class="breakdown-row"><span class="k">Paga oraria</span><span class="v">${fmtEur(hourly)}</span></div>
      <div class="breakdown-row"><span class="k">Rimborso benzina (${stats.deliveryCount})</span><span class="v">${fmtEur(stats.deliveriesPayoutEur)}</span></div>
      <div class="breakdown-row"><span class="k">Mance</span><span class="v">${fmtEur(t)}</span></div>
      <div class="breakdown-row"><span class="k">Carburante (${fmtKm(stats.totalKm)})</span><span class="v text-red">-${fmtEur(fuel)}</span></div>
      <div class="divider" style="margin:4px 0;"></div>
      <div class="breakdown-row"><span class="k" style="font-weight:700;color:var(--text-primary);">NETTO SERATA</span><span class="v text-orange" style="font-size:18px;font-weight:800;">${fmtEur(net)}</span></div>
    `;
  };
  [hoursIn, rateIn, tipsIn, consIn].forEach((el) => el.addEventListener('input', updatePreview));
  updatePreview();

  closeShiftDialog.querySelector('#cs-cancel').onclick = () => closeShiftDialog.close();
  closeShiftDialog.querySelector('#cs-confirm').onclick = () => {
    const h = parseNum(hoursIn.value) ?? 0;
    const r = parseNum(rateIn.value) ?? 0;
    const t = parseNum(tipsIn.value) ?? 0;
    const c = parseNum(consIn.value) ?? stats.activeFuel.consumptionPer100Km;
    closeShiftDialog.close();
    closeShift(h, r, t, c);
  };
  closeShiftDialog.showModal();
}

function openSettingsDialog() {
  let draftFuelType = state.fuelConfig.fuelType;

  const renderSettingsBody = () => {
    const fuelMeta = FUEL_TYPES[draftFuelType] || FUEL_TYPES.BENZINA;
    const hasCustomZones = Object.keys(state.customPayouts).length > 0;
    settingsDialog.innerHTML = `
      <h2 id="settings-title" style="margin:0 0 6px;font-size:20px;">Impostazioni</h2>
      <p class="text-muted" style="margin:0 0 14px;font-size:13px;">
        Tariffe, paga oraria, carburante e Google Maps API Key (salvata solo sul tuo dispositivo).
      </p>

      <div class="field" style="margin-bottom:14px;">
        <label for="st-apikey">Google Maps JavaScript API Key (Places New + Routes)</label>
        <input id="st-apikey" class="field-input" type="password" placeholder="AIza..." value="${esc(state.apiKey)}">
      </div>

      <div class="divider"></div>
      <div style="font-weight:600;margin-bottom:10px;">Tariffe consegne (rimborso benzina)</div>
      <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:12px;">
        ${state.zones.map((z) => {
          const val = (state.customPayouts[z.id] ?? z.defaultFeeEur).toFixed(2).replace('.', ',');
          return `
            <div class="row-between">
              <div style="display:flex;align-items:center;gap:10px;">
                <span class="dot dot-lg" style="background:${esc(z.colorHex)};"></span>
                <div>
                  <div style="font-weight:600;font-size:15px;">${esc(z.displayName)}</div>
                  <div class="text-muted" style="font-size:12px;">FoodBooking: ${fmtEur(z.defaultFeeEur)}</div>
                </div>
              </div>
              <input class="field-input" data-zone-id="${z.id}" inputmode="decimal" style="width:96px;text-align:right;" value="${esc(val)}">
            </div>
          `;
        }).join('')}
      </div>
      ${hasCustomZones ? `<button type="button" class="btn-ghost" id="st-reset-zones" style="padding-left:0;color:var(--orange);">↺ Ripristina tariffe FoodBooking</button>` : ''}

      <div class="divider"></div>
      <div style="font-weight:600;margin-bottom:10px;">Paga oraria serata (default)</div>
      <div class="field-grid" style="margin-bottom:12px;">
        <div class="field">
          <label for="st-hours">Ore standard (h)</label>
          <input id="st-hours" class="field-input" inputmode="decimal" value="${esc(state.defaultShiftHours.toFixed(1).replace('.', ','))}">
        </div>
        <div class="field">
          <label for="st-rate">Paga oraria (€/h)</label>
          <input id="st-rate" class="field-input" inputmode="decimal" value="${esc(state.defaultHourlyRateEur.toFixed(2).replace('.', ','))}">
        </div>
      </div>

      <div class="divider"></div>
      <div style="font-weight:600;margin-bottom:10px;">Carburante (calcolo spesa reale)</div>
      <div class="chip-row" style="margin-bottom:10px;">
        ${Object.values(FUEL_TYPES).map((ft) => `
          <button type="button" class="chip ${ft.id === draftFuelType ? 'selected' : ''}" data-fuel="${ft.id}">${esc(ft.label)}</button>
        `).join('')}
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="st-fuel-price">Prezzo (${esc(fuelMeta.priceUnit)})</label>
          <input id="st-fuel-price" class="field-input" inputmode="decimal" value="${esc(state.fuelConfig.pricePerUnitEur.toFixed(3).replace('.', ','))}">
        </div>
        <div class="field">
          <label for="st-fuel-cons">Consumo (${esc(fuelMeta.consumptionUnit)})</label>
          <input id="st-fuel-cons" class="field-input" inputmode="decimal" value="${esc(state.fuelConfig.consumptionPer100Km.toFixed(1).replace('.', ','))}">
        </div>
      </div>

      <div class="dialog-actions">
        <button type="button" class="btn-ghost" id="st-cancel">Chiudi</button>
        <button type="button" class="btn-solid" id="st-save">Salva</button>
      </div>
    `;

    settingsDialog.querySelectorAll('[data-fuel]').forEach((btn) => {
      btn.onclick = () => {
        // Preserve typed values across fuel chip switch
        const p = parseNum(settingsDialog.querySelector('#st-fuel-price').value);
        const c = parseNum(settingsDialog.querySelector('#st-fuel-cons').value);
        if (p != null) state.fuelConfig.pricePerUnitEur = p;
        if (c != null) state.fuelConfig.consumptionPer100Km = c;
        draftFuelType = btn.dataset.fuel;
        renderSettingsBody();
      };
    });

    const resetBtn = settingsDialog.querySelector('#st-reset-zones');
    if (resetBtn) {
      resetBtn.onclick = () => {
        state.customPayouts = {};
        persist();
        reEvaluateLookup();
        renderSettingsBody();
      };
    }

    settingsDialog.querySelector('#st-cancel').onclick = () => settingsDialog.close();
    settingsDialog.querySelector('#st-save').onclick = () => {
      state.apiKey = settingsDialog.querySelector('#st-apikey').value.trim();

      const nextCustom = {};
      settingsDialog.querySelectorAll('[data-zone-id]').forEach((el) => {
        const zId = Number(el.dataset.zoneId);
        const zone = state.zones.find((z) => z.id === zId);
        const parsed = parseNum(el.value);
        if (zone && parsed != null && Math.abs(parsed - zone.defaultFeeEur) >= 0.001) {
          nextCustom[zId] = parsed;
        }
      });
      state.customPayouts = nextCustom;

      const h = parseNum(settingsDialog.querySelector('#st-hours').value);
      const r = parseNum(settingsDialog.querySelector('#st-rate').value);
      if (h != null && r != null) {
        state.defaultShiftHours = h;
        state.defaultHourlyRateEur = r;
      }

      const fp = parseNum(settingsDialog.querySelector('#st-fuel-price').value);
      const fc = parseNum(settingsDialog.querySelector('#st-fuel-cons').value);
      if (fp != null && fc != null) {
        state.fuelConfig = {
          fuelType: draftFuelType,
          pricePerUnitEur: fp,
          consumptionPer100Km: fc
        };
      }

      persist();
      reEvaluateLookup();
      settingsDialog.close();
      render();
    };
  };

  renderSettingsBody();
  settingsDialog.showModal();
}

// --- Shared HTML builders ---

function missingKeyBannerHtml() {
  if (state.apiKey.trim()) return '';
  return `
    <div class="banner-warn" id="open-key-banner" role="button" tabindex="0">
      <div style="font-size:20px;">⚠️</div>
      <div>
        <div style="font-weight:600;margin-bottom:2px;">Inserisci la Google Maps API Key</div>
        <div class="text-muted" style="font-size:13px;">Tocca qui per aprire le Impostazioni e incollare la chiave (Maps JS + Places API New + Routes API).</div>
      </div>
    </div>
  `;
}

function searchBlockHtml() {
  return `
    <div class="search-wrap">
      <span class="search-icon-left">🔍</span>
      <input
        id="address-input"
        class="search-input"
        type="search"
        autocomplete="off"
        placeholder="Inserisci via e civico (es. Via Emilia Est 40)"
        value="${esc(state.query)}"
        ${!state.apiKey.trim() || state.isComputingRoute ? 'disabled' : ''}
      >
      ${state.query ? `<button type="button" class="search-clear-btn" id="clear-search-btn" aria-label="Cancella indirizzo">✕</button>` : ''}
    </div>
    <div id="search-dynamic-slot">${searchDynamicHtml()}</div>
  `;
}

function searchDynamicHtml() {
  const parts = [];
  if (state.suggestions.length > 0) {
    parts.push(`
      <div class="suggestions-card">
        ${state.suggestions.map((s, idx) => `
          <button type="button" class="suggestion-item" data-sugg-idx="${idx}">
            <span style="color:var(--text-secondary);">📍</span>
            <div style="min-width:0;flex:1;">
              <div class="suggestion-primary">${esc(s.primaryText)}</div>
              ${s.secondaryText ? `<div class="suggestion-secondary">${esc(s.secondaryText)}</div>` : ''}
            </div>
          </button>
        `).join('')}
        <div class="powered-by-google">Powered by Google</div>
      </div>
    `);
  }
  if (state.errorMessage) {
    parts.push(`<div class="banner-err">${esc(state.errorMessage)}</div>`);
  }
  if (state.isResolving) {
    parts.push(`<div class="card" style="text-align:center;color:var(--text-secondary);">Calcolo zona di consegna...</div>`);
  } else if (state.lookupResult) {
    parts.push(resultCardHtml(state.lookupResult, state.screen === 'shift'));
  } else if (state.screen === 'quick' && state.zones.length > 0) {
    parts.push(`
      <div class="card">
        <div style="font-weight:600;color:var(--text-secondary);margin-bottom:12px;">Tariffe attive</div>
        <div style="display:flex;flex-direction:column;gap:12px;">
          ${state.zones.map((z) => {
            const eff = state.customPayouts[z.id] ?? z.defaultFeeEur;
            return `
              <div class="row-between">
                <div style="display:flex;align-items:center;gap:10px;">
                  <span class="dot dot-lg" style="background:${esc(z.colorHex)};"></span>
                  <div>
                    <div style="font-size:15px;">${esc(z.displayName)}</div>
                    <div class="text-muted" style="font-size:12px;">Min. ${fmtEur(z.minimumOrderEur)}</div>
                  </div>
                </div>
                <div style="font-size:20px;font-weight:700;color:${esc(z.colorHex)};">${fmtEur(eff)}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `);
  }
  return parts.join('');
}

function resultCardHtml(res, showAddBtn) {
  if (res.matched) {
    const color = res.zone.colorHex;
    return `
      <div class="card card-accent" style="border-color:${esc(color)}aa;">
        <div class="card-strip" style="background:${esc(color)};"></div>
        <div class="card-inner">
          <div style="text-align:center;">
            <span class="pill" style="background:${esc(color)}28;border:1px solid ${esc(color)}80;color:${esc(color)};">
              <span class="dot" style="background:${esc(color)};"></span>
              ${esc(res.zone.displayName.toUpperCase())}
            </span>
            <div class="label-caps" style="margin-top:16px;">Paga consegna</div>
            <div class="giant-payout">${fmtEur(res.effectivePayoutEur)}</div>
            ${res.isCustomPayout ? `<div style="font-size:12px;color:${esc(color)};margin-top:4px;">Tariffa personalizzata (FoodBooking: ${fmtEur(res.zone.defaultFeeEur)})</div>` : ''}
          </div>
          <div class="divider"></div>
          <div style="font-size:15px;margin-bottom:10px;">📍 ${esc(res.formattedAddress)}</div>
          <div class="breakdown-row">
            <span class="k">Ordine minimo cliente</span>
            <span class="v text-muted">${fmtEur(res.zone.minimumOrderEur)}</span>
          </div>
          ${showAddBtn ? `
            <button type="button" class="btn-add-stop" id="add-delivery-btn" style="background:${esc(color)};" ${state.isComputingRoute ? 'disabled' : ''}>
              ${state.isComputingRoute ? 'Calcolo km...' : '+ Aggiungi alla serata'}
            </button>
          ` : ''}
        </div>
      </div>
    `;
  }

  return `
    <div class="card card-accent" style="border-color:rgba(239,83,80,0.65);">
      <div class="card-strip" style="background:var(--red);"></div>
      <div class="card-inner">
        <div style="text-align:center;">
          <div style="font-size:28px;font-weight:800;color:var(--red);">Fuori zona</div>
          <div class="text-muted" style="font-size:14px;margin-top:4px;">
            L'indirizzo non rientra nelle zone di consegna di Ritual Parma.
          </div>
        </div>
        <div class="divider"></div>
        <div style="font-size:15px;">📍 ${esc(res.formattedAddress)}</div>
        ${showAddBtn ? `
          <button type="button" class="btn-add-stop" id="add-delivery-btn" style="background:var(--red);color:#fff;" ${state.isComputingRoute ? 'disabled' : ''}>
            ${state.isComputingRoute ? 'Calcolo km...' : `+ Aggiungi alla serata (${fmtEur(OUT_OF_ZONE_PAYOUT_EUR)})`}
          </button>
        ` : ''}
      </div>
    </div>
  `;
}

// --- Screen Renderers ---

function renderHome() {
  const monthly = computeMonthlySummary(state.shifts, state.fuelConfig);
  appEl.innerHTML = `
    <header class="topbar">
      <div class="topbar-left">
        <div>
          <h1 class="topbar-title">Ritual Zone</h1>
          <div class="topbar-sub">
            <span class="dot" style="background:var(--green);"></span>
            <span>Ritual Parma • ${state.zones.length} zone</span>
          </div>
        </div>
      </div>
      <div class="topbar-actions">
        <button type="button" class="icon-btn" id="btn-quick-search" aria-label="Cerca al volo" title="Cerca al volo">🔍</button>
        <button type="button" class="icon-btn" id="btn-settings" aria-label="Impostazioni" title="Impostazioni">⚙️</button>
      </div>
    </header>
    <main class="content">
      ${missingKeyBannerHtml()}
      <section class="card">
        <div class="label-caps">${esc(fmtMonthYear())}</div>
        <div class="row-between" style="align-items:flex-end;margin-top:8px;">
          <div>
            <div class="big-money">${fmtEur(monthly.netPayoutEur)}</div>
            <div class="text-muted" style="font-size:14px;">${monthly.shiftCount} serate • ${monthly.deliveryCount} consegne (netto)</div>
          </div>
          <div style="text-align:right;">
            <div class="text-green" style="font-size:20px;font-weight:700;">${fmtKm(monthly.totalKm)}</div>
            <div class="text-red" style="font-size:12px;">carb. -${fmtEur(monthly.totalFuelCostEur)}</div>
          </div>
        </div>
      </section>

      <button type="button" class="btn-primary-big" id="btn-new-shift">＋ Nuova serata</button>

      <div style="font-weight:600;color:var(--text-secondary);margin-top:4px;">
        ${state.shifts.length ? `Le tue serate (${state.shifts.length})` : 'Le tue serate'}
      </div>

      ${state.shifts.length === 0 ? `
        <div class="card text-muted" style="font-size:14px;">
          Nessuna serata registrata ancora. Tocca "+ Nuova serata" per iniziare il turno di oggi.
        </div>
      ` : state.shifts.map((shift) => {
        const s = computeShiftStats(shift, state.fuelConfig);
        const statusColor = s.isClosed ? 'var(--green)' : 'var(--orange)';
        const hoursTxt = shift.hoursWorked != null ? ` • ${shift.hoursWorked.toFixed(1).replace('.', ',')} h` : '';
        const shownPay = s.isClosed ? s.netPayoutEur : s.totalPayoutEur;
        return `
          <div class="shift-card ${s.isClosed ? '' : 'active'}" data-open-shift="${esc(shift.id)}">
            <div style="flex:1;min-width:0;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                <span style="font-weight:600;font-size:16px;">${esc(fmtDate(shift.startedAtMs))}</span>
                <span class="pill" style="background:${s.isClosed ? 'rgba(62,176,155,0.16)' : 'rgba(252,116,58,0.16)'};color:${statusColor};">
                  ${s.isClosed ? 'Chiusa' : 'In corso'}
                </span>
              </div>
              <div class="text-muted" style="font-size:13px;">
                ${s.deliveryCount} consegne • ${fmtKm(s.totalKm)}${hoursTxt}
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:19px;font-weight:700;">${fmtEur(shownPay)}</div>
              ${s.fuelCostEur > 0 ? `<div class="text-red" style="font-size:12px;">-${fmtEur(s.fuelCostEur)}</div>` : ''}
            </div>
            <button type="button" class="icon-btn" data-del-shift="${esc(shift.id)}" aria-label="Elimina serata">🗑️</button>
          </div>
        `;
      }).join('')}
    </main>
  `;

  appEl.querySelector('#btn-quick-search').onclick = openQuickSearch;
  appEl.querySelector('#btn-settings').onclick = openSettingsDialog;
  appEl.querySelector('#btn-new-shift').onclick = createNewShift;
  appEl.querySelector('#open-key-banner')?.addEventListener('click', openSettingsDialog);

  appEl.querySelectorAll('[data-open-shift]').forEach((el) => {
    el.onclick = () => openShift(el.dataset.openShift);
  });
  appEl.querySelectorAll('[data-del-shift]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const target = state.shifts.find((s) => s.id === btn.dataset.delShift);
      if (target) openDeleteShiftDialog(target);
    };
  });
}

function renderShift() {
  const shift = getActiveShift();
  if (!shift) {
    openHome();
    return;
  }
  const stats = computeShiftStats(shift, state.fuelConfig);
  const fuelMeta = FUEL_TYPES[stats.activeFuel.fuelType] || FUEL_TYPES.BENZINA;
  const trips = partitionTrips(shift.stops);
  const displayedTrips = [...trips].reverse();

  appEl.innerHTML = `
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" class="icon-btn" id="btn-back" aria-label="Torna alle serate">←</button>
        <div>
          <h1 class="topbar-title">Serata • ${esc(fmtDate(shift.startedAtMs))}</h1>
          <div class="topbar-sub" style="color:${stats.isOutForDelivery ? 'var(--orange)' : 'var(--green)'};">
            ${stats.isOutForDelivery ? 'Fuori in consegna' : 'Al Ritual'}
          </div>
        </div>
      </div>
      <div class="topbar-actions">
        <button type="button" class="text-action-btn" id="btn-close-shift">
          ✓ ${stats.isClosed ? 'Ore' : 'Chiudi'}
        </button>
      </div>
    </header>

    <main class="content">
      <section class="card">
        <div class="row-between">
          <div>
            <div class="label-caps">${stats.isClosed ? 'Netto serata' : 'Lordo parziale'}</div>
            <div class="big-money">${fmtEur(stats.isClosed ? stats.netPayoutEur : stats.totalPayoutEur)}</div>
          </div>
          <div style="text-align:right;">
            <div class="text-green" style="font-size:20px;font-weight:700;">${fmtKm(stats.totalKm)}</div>
            <div class="text-muted" style="font-size:14px;">${stats.deliveryCount} consegne</div>
          </div>
        </div>
        <div class="divider"></div>
        <div class="breakdown">
          <div class="breakdown-row">
            <span class="k">${shift.hoursWorked != null ? `Paga oraria (${shift.hoursWorked.toFixed(1).replace('.', ',')} h × ${fmtEur(shift.hourlyRateEur)})` : 'Paga oraria (a chiusura)'}</span>
            <span class="v">${shift.hoursWorked != null ? fmtEur(stats.hourlyPayoutEur) : '—'}</span>
          </div>
          <div class="breakdown-row">
            <span class="k">Rimborso benzina (${stats.deliveryCount} consegne)</span>
            <span class="v">${fmtEur(stats.deliveriesPayoutEur)}</span>
          </div>
          ${stats.isClosed || stats.totalTipsEur > 0 ? `
            <div class="breakdown-row">
              <span class="k">Mance</span>
              <span class="v">${fmtEur(stats.totalTipsEur)}</span>
            </div>
          ` : ''}
          <div class="breakdown-row">
            <span class="k">Carburante (${esc(fuelMeta.label)})</span>
            <span class="v text-red">-${fmtEur(stats.fuelCostEur)}</span>
          </div>
          ${stats.isClosed ? `
            <div class="divider" style="margin:4px 0;"></div>
            <div class="breakdown-row">
              <span class="k">Totale lordo</span>
              <span class="v text-muted">${fmtEur(stats.totalPayoutEur)}</span>
            </div>
          ` : ''}
        </div>
      </section>

      ${missingKeyBannerHtml()}
      ${searchBlockHtml()}

      ${stats.isOutForDelivery ? `
        <button type="button" class="btn-return-big" id="btn-return-ritual" ${state.isComputingRoute ? 'disabled' : ''}>
          ${state.isComputingRoute ? 'Calcolo km rientro...' : '🏠 Tornato al Ritual'}
        </button>
      ` : ''}

      <section class="card" id="trips-card">
        <div class="row-between" style="margin-bottom:8px;">
          <div>
            <div style="font-weight:600;font-size:16px;">Itinerario (${trips.length} ${trips.length === 1 ? 'giro' : 'giri'})</div>
            ${shift.stops.length > 0 ? `
              <div class="text-muted" style="font-size:12px;">
                ${state.isComputingRoute ? 'Ricalcolo km...' : trips.some((t) => t.stops.length >= 2) ? 'Tocca una consegna per la mancia • ≡ riordina' : 'Tocca una consegna per segnare la mancia'}
              </div>
            ` : ''}
          </div>
          ${shift.stops.length > 0 ? `
            <button type="button" class="text-action-btn muted" id="btn-undo" ${state.isComputingRoute ? 'disabled' : ''}>↶ Annulla ultima</button>
          ` : ''}
        </div>

        ${shift.stops.length === 0 ? `
          <div class="text-muted" style="font-size:14px;">
            Cerca una via qui sopra e tocca "Aggiungi alla serata" per registrare la prima consegna.
          </div>
        ` : displayedTrips.map((trip, vIdx) => {
          const tripKm = trip.stops.reduce((acc, s) => acc + Number(s.legKm || 0), 0);
          const tripPay = trip.stops.reduce((acc, s) => acc + (s.type === 'DELIVERY' ? Number(s.payoutEur || 0) + Number(s.tipEur || 0) : 0), 0);
          const canReorder = trip.stops.length >= 2 && !state.isComputingRoute;
          return `
            ${vIdx > 0 ? '<div class="divider"></div>' : ''}
            <div class="trip-header">
              <span>GIRO ${trip.tripNumber}</span>
              <span>${fmtKm(tripKm)} • ${fmtEur(tripPay)}</span>
            </div>
            <div class="trip-list" data-trip-start="${trip.start}" data-trip-end="${trip.end}">
              ${trip.stops.map((stop) => {
                const isReturn = stop.type === 'RETURN_TO_RITUAL';
                const dotColor = isReturn ? '#3EB09B' : (stop.colorHex || '#EF5350');
                const sub = isReturn
                  ? `${fmtTime(stop.timestampMs)} • ${fmtKm(stop.legKm, stop.isEstimatedKm)}`
                  : `${stop.zoneLabel} • ${fmtTime(stop.timestampMs)} • ${fmtKm(stop.legKm, stop.isEstimatedKm)}`;
                return `
                  <div class="stop-row ${!isReturn ? 'clickable' : ''}" data-stop-id="${stop.id}">
                    ${canReorder ? `<span class="drag-handle" data-drag-id="${stop.id}" aria-label="Trascina per riordinare">≡</span>` : ''}
                    <span class="dot" style="background:${esc(dotColor)};"></span>
                    <div class="stop-main">
                      <div class="stop-title" style="color:${isReturn ? 'var(--green)' : 'var(--text-primary)'};">${esc(stop.label)}</div>
                      <div class="stop-sub">${esc(sub)}</div>
                    </div>
                    ${!isReturn ? `
                      <div style="text-align:right;">
                        <div style="font-weight:700;font-size:15px;color:${esc(dotColor)};">${fmtEur(stop.payoutEur)}</div>
                        ${stop.tipEur > 0 ? `<div class="text-yellow" style="font-size:11px;font-weight:600;">+${fmtEur(stop.tipEur)} mancia</div>` : ''}
                      </div>
                    ` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          `;
        }).join('')}
      </section>
    </main>
  `;

  appEl.querySelector('#btn-back').onclick = openHome;
  appEl.querySelector('#btn-close-shift').onclick = () => openCloseShiftDialog(shift);
  appEl.querySelector('#btn-return-ritual')?.addEventListener('click', returnToRitual);
  appEl.querySelector('#btn-undo')?.addEventListener('click', undoLastStop);
  appEl.querySelector('#open-key-banner')?.addEventListener('click', openSettingsDialog);

  wireSearchEvents();
  wireTripStopEvents(shift);
}

function renderQuickSearch() {
  appEl.innerHTML = `
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" class="icon-btn" id="btn-back" aria-label="Torna alle serate">←</button>
        <div>
          <h1 class="topbar-title">Cerca al volo</h1>
          <div class="topbar-sub">
            <span class="dot" style="background:var(--green);"></span>
            <span>Ritual Parma</span>
          </div>
        </div>
      </div>
      <div class="topbar-actions">
        <button type="button" class="icon-btn" id="btn-settings" aria-label="Impostazioni">⚙️</button>
      </div>
    </header>
    <main class="content">
      ${missingKeyBannerHtml()}
      ${searchBlockHtml()}

      <section class="card" style="padding:0;overflow:hidden;">
        <button type="button" class="dropdown-btn" id="btn-toggle-history">
          <span>🕒 ${state.history.length ? `Cronologia (${state.history.length})` : 'Cronologia'}</span>
          <span class="text-muted">${state.historyExpanded ? '▲' : '▼'}</span>
        </button>
        ${state.historyExpanded ? `
          <div class="divider" style="margin:0;"></div>
          ${state.history.length === 0 ? `
            <div class="text-muted" style="padding:16px 20px;font-size:14px;">Nessuna consegna cercata ancora.</div>
          ` : `
            <div style="padding:8px 18px;">
              ${state.history.map((h) => {
                const c = h.colorHex || '#EF5350';
                return `
                  <div class="stop-row">
                    <span class="dot" style="background:${esc(c)};"></span>
                    <div class="stop-main">
                      <div class="stop-title">${esc(h.address)}</div>
                      <div class="stop-sub">${esc(h.zoneLabel)} • ${fmtTime(h.timestampMs)}</div>
                    </div>
                    <div style="font-weight:700;color:${esc(c)};">${h.payoutEur != null ? fmtEur(h.payoutEur) : 'Fuori'}</div>
                  </div>
                `;
              }).join('')}
            </div>
            <div class="divider" style="margin:0;"></div>
            <div style="padding:4px 12px;text-align:right;">
              <button type="button" class="btn-ghost" id="btn-clear-history">🗑️ Svuota cronologia</button>
            </div>
          `}
        ` : ''}
      </section>
    </main>
  `;

  appEl.querySelector('#btn-back').onclick = openHome;
  appEl.querySelector('#btn-settings').onclick = openSettingsDialog;
  appEl.querySelector('#open-key-banner')?.addEventListener('click', openSettingsDialog);
  appEl.querySelector('#btn-toggle-history').onclick = () => {
    state.historyExpanded = !state.historyExpanded;
    render();
  };
  appEl.querySelector('#btn-clear-history')?.addEventListener('click', () => {
    state.history = [];
    persist();
    render();
  });

  wireSearchEvents();
}

function wireSearchEvents() {
  const input = appEl.querySelector('#address-input');
  if (input) {
    input.addEventListener('input', (e) => onQueryInput(e.target.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && state.suggestions.length > 0) {
        e.preventDefault();
        onSelectSuggestion(0);
      }
    });
  }
  appEl.querySelector('#clear-search-btn')?.addEventListener('click', () => {
    clearSearchState();
    render();
    appEl.querySelector('#address-input')?.focus();
  });
  wireDynamicSearchButtons();
}

function wireDynamicSearchButtons() {
  appEl.querySelectorAll('[data-sugg-idx]').forEach((btn) => {
    btn.onclick = () => onSelectSuggestion(Number(btn.dataset.suggIdx));
  });
  appEl.querySelector('#add-delivery-btn')?.addEventListener('click', addCurrentDeliveryToShift);
}

function renderSearchParts() {
  const slot = appEl.querySelector('#search-dynamic-slot');
  if (!slot) {
    render();
    return;
  }
  slot.innerHTML = searchDynamicHtml();
  wireDynamicSearchButtons();
}

function wireTripStopEvents(shift) {
  // Tap on delivery row to edit tip
  appEl.querySelectorAll('.stop-row.clickable').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.drag-handle')) return;
      const stopId = Number(row.dataset.stopId);
      const stop = shift.stops.find((s) => s.id === stopId);
      if (stop) openStopTipDialog(stop);
    });
  });

  // Pointer drag-and-drop on ≡ handle within each trip
  appEl.querySelectorAll('.drag-handle').forEach((handle) => {
    handle.addEventListener('pointerdown', (startEvt) => {
      startEvt.preventDefault();
      const stopId = Number(handle.dataset.dragId);
      const tripListEl = handle.closest('.trip-list');
      const tripStart = Number(tripListEl.dataset.tripStart);
      const tripEnd = Number(tripListEl.dataset.tripEnd);
      const rowEl = handle.closest('.stop-row');
      handle.setPointerCapture(startEvt.pointerId);

      let workingStops = [...shift.stops];
      let startY = startEvt.clientY;
      rowEl.classList.add('dragging');

      const onMove = (moveEvt) => {
        const dy = moveEvt.clientY - startY;
        rowEl.style.transform = `translateY(${dy}px)`;
        const curIdx = workingStops.findIndex((s) => s.id === stopId);
        const rowH = rowEl.getBoundingClientRect().height || 52;

        if (dy > rowH * 0.6 && curIdx < tripEnd) {
          const [moved] = workingStops.splice(curIdx, 1);
          workingStops.splice(curIdx + 1, 0, moved);
          const nextSibling = rowEl.nextElementSibling;
          if (nextSibling) tripListEl.insertBefore(nextSibling, rowEl);
          startY += rowH;
          rowEl.style.transform = `translateY(${moveEvt.clientY - startY}px)`;
        } else if (dy < -rowH * 0.6 && curIdx > tripStart) {
          const [moved] = workingStops.splice(curIdx, 1);
          workingStops.splice(curIdx - 1, 0, moved);
          const prevSibling = rowEl.previousElementSibling;
          if (prevSibling) tripListEl.insertBefore(rowEl, prevSibling);
          startY -= rowH;
          rowEl.style.transform = `translateY(${moveEvt.clientY - startY}px)`;
        }
      };

      const finish = () => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', finish);
        handle.removeEventListener('pointercancel', finish);
        rowEl.classList.remove('dragging');
        rowEl.style.transform = '';
        reorderStops(workingStops);
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', finish);
      handle.addEventListener('pointercancel', finish);
    });
  });
}

function render() {
  if (state.screen === 'home') renderHome();
  else if (state.screen === 'shift') renderShift();
  else renderQuickSearch();
}

// --- Bootstrap ---

async function init() {
  try {
    const resp = await fetch('./zones.json');
    const json = await resp.json();
    state.zones = parseFoodBookingZones(json);
  } catch {
    state.zones = [];
  }
  render();

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
