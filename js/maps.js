import { RITUAL_ORIGIN, estimateFallbackKm } from './geometry.js';

const USAGE_ATTRIBUTION_IDS = ['gmp_git_agentskills_v1'];
const SEARCH_BIAS_RADIUS_METERS = 25000;

let loadedKey = null;
let loadPromise = null;
let placesLib = null;
let routesLib = null;
let sessionToken = null;

function injectGoogleMapsScript(apiKey) {
  return new Promise((resolve, reject) => {
    if (window.google?.maps?.importLibrary && loadedKey === apiKey) {
      resolve();
      return;
    }
    const existing = document.getElementById('gmp-js-sdk');
    if (existing) existing.remove();
    const cbName = '__ritualGmpReady';
    window[cbName] = () => {
      delete window[cbName];
      loadedKey = apiKey;
      resolve();
    };
    const script = document.createElement('script');
    script.id = 'gmp-js-sdk';
    script.async = true;
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&language=it&region=IT&callback=${cbName}`;
    script.onerror = () => reject(new Error('Impossibile caricare Google Maps JS SDK'));
    document.head.appendChild(script);
  });
}

export async function ensureMapsReady(apiKey) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('Chiave Google Maps non configurata');
  }
  const cleanKey = apiKey.trim();
  if (loadedKey !== cleanKey) {
    placesLib = null;
    routesLib = null;
    sessionToken = null;
    loadPromise = injectGoogleMapsScript(cleanKey);
  }
  await loadPromise;
  if (!placesLib) {
    placesLib = await window.google.maps.importLibrary('places');
    sessionToken = new placesLib.AutocompleteSessionToken();
  }
}

export function resetPlacesSession() {
  if (placesLib) {
    sessionToken = new placesLib.AutocompleteSessionToken();
  }
}

export async function searchAddressSuggestions(apiKey, query) {
  await ensureMapsReady(apiKey);
  if (!sessionToken) {
    sessionToken = new placesLib.AutocompleteSessionToken();
  }

  const request = {
    input: query,
    sessionToken,
    includedRegionCodes: ['it'],
    language: 'it',
    region: 'it',
    locationBias: {
      center: RITUAL_ORIGIN,
      radius: SEARCH_BIAS_RADIUS_METERS
    },
    origin: RITUAL_ORIGIN,
    internalUsageAttributionIds: USAGE_ATTRIBUTION_IDS
  };

  const { suggestions } = await placesLib.AutocompleteSuggestion.fetchAutocompleteSuggestions(request);
  return (suggestions || [])
    .map((s) => s.placePrediction)
    .filter(Boolean)
    .map((pred) => ({
      placeId: pred.placeId,
      primaryText: pred.mainText?.text || pred.text?.toString() || '',
      secondaryText: pred.secondaryText?.text || '',
      prediction: pred
    }));
}

export async function resolvePlaceCoordinates(suggestion) {
  const place = suggestion.prediction.toPlace();
  // Essentials SKU fields only (never requesting Pro/Enterprise fields like displayName)
  await place.fetchFields({
    fields: ['id', 'formattedAddress', 'location']
  });
  resetPlacesSession();

  const loc = place.location;
  if (!loc) throw new Error('Coordinate non disponibili per questo indirizzo');
  return {
    placeId: place.id || suggestion.placeId,
    formattedAddress: place.formattedAddress || suggestion.primaryText,
    coordinates: {
      lat: typeof loc.lat === 'function' ? loc.lat() : loc.lat,
      lng: typeof loc.lng === 'function' ? loc.lng() : loc.lng
    }
  };
}

export async function computeDriveDistanceKm(apiKey, from, to) {
  if (apiKey && apiKey.trim()) {
    try {
      await ensureMapsReady(apiKey);
      if (!routesLib) {
        routesLib = await window.google.maps.importLibrary('routes');
      }
      if (routesLib?.Route?.computeRoutes) {
        const { routes } = await routesLib.Route.computeRoutes({
          origin: { lat: from.lat, lng: from.lng },
          destination: { lat: to.lat, lng: to.lng },
          travelMode: 'DRIVING',
          routingPreference: 'TRAFFIC_UNAWARE',
          fields: ['distanceMeters'],
          internalUsageAttributionIds: USAGE_ATTRIBUTION_IDS
        });
        const meters = routes?.[0]?.distanceMeters;
        if (typeof meters === 'number' && meters >= 0) {
          return { km: meters / 1000, isEstimated: false };
        }
      }
    } catch {
      // Fall back seamlessly to offline Haversine x 1.30 if Routes API is unavailable or offline
    }
  }
  return estimateFallbackKm(from, to);
}
