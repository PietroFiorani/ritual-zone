import { DEFAULT_FUEL_CONFIG } from './geometry.js';

const STORAGE_KEY = 'ritual_zone_state_v1';
const MAX_HISTORY_ENTRIES = 30;

const DEFAULT_PERSISTED = {
  apiKey: '',
  customPayouts: {},
  defaultShiftHours: 3.5,
  defaultHourlyRateEur: 8.0,
  fuelConfig: { ...DEFAULT_FUEL_CONFIG },
  history: [],
  shifts: []
};

export function loadPersistedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_PERSISTED);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULT_PERSISTED),
      ...parsed,
      fuelConfig: { ...DEFAULT_FUEL_CONFIG, ...(parsed.fuelConfig || {}) },
      customPayouts: parsed.customPayouts || {},
      history: Array.isArray(parsed.history) ? parsed.history : [],
      shifts: Array.isArray(parsed.shifts) ? parsed.shifts : []
    };
  } catch {
    return structuredClone(DEFAULT_PERSISTED);
  }
}

export function savePersistedState(state) {
  // shortcut: persisted in localStorage JSON; migrate to IndexedDB if shift archive grows past ~100 shifts
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    apiKey: state.apiKey || '',
    customPayouts: state.customPayouts || {},
    defaultShiftHours: state.defaultShiftHours,
    defaultHourlyRateEur: state.defaultHourlyRateEur,
    fuelConfig: state.fuelConfig,
    history: (state.history || []).slice(0, MAX_HISTORY_ENTRIES),
    shifts: state.shifts || []
  }));
}

export function upsertShiftList(shifts, shift) {
  return [shift, ...shifts.filter((s) => s.id !== shift.id)].sort((a, b) => b.startedAtMs - a.startedAtMs);
}

export function prependHistoryList(history, entry) {
  return [entry, ...history].slice(0, MAX_HISTORY_ENTRIES);
}
