export const RITUAL_ORIGIN = Object.freeze({ lat: 44.808512, lng: 10.331495 });
export const OUT_OF_ZONE_PAYOUT_EUR = 5.0;

const BOUNDARY_EPSILON = 1e-9;
const EARTH_RADIUS_METERS = 6371000.0;
const URBAN_ROAD_FACTOR = 1.30;

export const FUEL_TYPES = Object.freeze({
  BENZINA: { id: 'BENZINA', label: 'Benzina', unit: 'L', priceUnit: '€/L', consumptionUnit: 'L/100km' },
  DIESEL: { id: 'DIESEL', label: 'Diesel', unit: 'L', priceUnit: '€/L', consumptionUnit: 'L/100km' },
  GPL: { id: 'GPL', label: 'GPL', unit: 'L', priceUnit: '€/L', consumptionUnit: 'L/100km' },
  METANO: { id: 'METANO', label: 'Metano', unit: 'kg', priceUnit: '€/kg', consumptionUnit: 'kg/100km' }
});

export const DEFAULT_FUEL_CONFIG = Object.freeze({
  fuelType: 'BENZINA',
  pricePerUnitEur: 1.80,
  consumptionPer100Km: 6.5
});

export function getZoneDisplayName(zone) {
  const hex = (zone.colorHex || '').toLowerCase();
  if (hex === '#fc743a') return 'Zona Arancione';
  if (hex === '#3eb09b') return 'Zona Verde';
  if (hex === '#f2ac1f') return 'Zona Gialla';
  return zone.name || `Zona ${zone.id}`;
}

export function parseFoodBookingZones(payload) {
  const restaurant = payload?.restaurant;
  if (!restaurant || !Array.isArray(restaurant.delivery_zones)) return [];
  return restaurant.delivery_zones
    .filter((z) => z.active && String(z.usage || '').toLowerCase() === 'delivery')
    .map((z) => {
      if (!z.shape_json) return null;
      let shapeObj;
      try {
        shapeObj = JSON.parse(z.shape_json);
      } catch {
        return null;
      }
      const type = String(z.type || 'polygon').toLowerCase();
      let shape = null;
      if (type === 'polygon' && Array.isArray(shapeObj.path) && shapeObj.path.length >= 3) {
        shape = { type: 'polygon', vertices: shapeObj.path.map((p) => ({ lat: p.lat, lng: p.lng })) };
      } else if (type === 'circle' && shapeObj.center && shapeObj.radius > 0) {
        shape = { type: 'circle', center: shapeObj.center, radiusMeters: shapeObj.radius };
      }
      if (!shape) return null;
      const zone = {
        id: Number(z.id),
        name: z.name || '',
        colorHex: z.color || '#fc743a',
        defaultFeeEur: Number(z.delivery_fee || 0),
        minimumOrderEur: Number(z.minimum_order || 0),
        shape,
        updatedAt: z.updated_at || null
      };
      return { ...zone, displayName: getZoneDisplayName(zone) };
    })
    .filter(Boolean)
    .sort((a, b) => a.defaultFeeEur - b.defaultFeeEur || a.id - b.id);
}

export function haversineDistanceMeters(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_METERS * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

export function estimateFallbackKm(from, to) {
  const straightKm = haversineDistanceMeters(from, to) / 1000;
  return { km: straightKm * URBAN_ROAD_FACTOR, isEstimated: true };
}

function isPointOnSegment(p, a, b) {
  const withinLat = p.lat >= Math.min(a.lat, b.lat) - BOUNDARY_EPSILON && p.lat <= Math.max(a.lat, b.lat) + BOUNDARY_EPSILON;
  const withinLng = p.lng >= Math.min(a.lng, b.lng) - BOUNDARY_EPSILON && p.lng <= Math.max(a.lng, b.lng) + BOUNDARY_EPSILON;
  if (!withinLat || !withinLng) return false;
  const cross = (p.lat - a.lat) * (b.lng - a.lng) - (p.lng - a.lng) * (b.lat - a.lat);
  const segLen = Math.hypot(b.lat - a.lat, b.lng - a.lng);
  if (segLen < BOUNDARY_EPSILON) {
    return Math.abs(p.lat - a.lat) <= BOUNDARY_EPSILON && Math.abs(p.lng - a.lng) <= BOUNDARY_EPSILON;
  }
  return Math.abs(cross) / segLen <= BOUNDARY_EPSILON;
}

export function isPointInPolygon(point, vertices) {
  if (!vertices || vertices.length < 3) return false;
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const v of vertices) {
    if (v.lat < minLat) minLat = v.lat;
    if (v.lat > maxLat) maxLat = v.lat;
    if (v.lng < minLng) minLng = v.lng;
    if (v.lng > maxLng) maxLng = v.lng;
  }
  if (
    point.lat < minLat - BOUNDARY_EPSILON ||
    point.lat > maxLat + BOUNDARY_EPSILON ||
    point.lng < minLng - BOUNDARY_EPSILON ||
    point.lng > maxLng + BOUNDARY_EPSILON
  ) {
    return false;
  }
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const vi = vertices[i];
    const vj = vertices[j];
    if (isPointOnSegment(point, vi, vj)) return true;
    const crossesLat = (vi.lat > point.lat) !== (vj.lat > point.lat);
    if (crossesLat) {
      const intersectLng = ((vj.lng - vi.lng) * (point.lat - vi.lat)) / (vj.lat - vi.lat) + vi.lng;
      if (point.lng < intersectLng) inside = !inside;
    }
  }
  return inside;
}

function shapeAreaScore(shape) {
  if (shape.type === 'circle') {
    const r = shape.radiusMeters / 111320;
    return Math.PI * r * r;
  }
  const verts = shape.vertices;
  let sum = 0;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    sum += (verts[j].lng + verts[i].lng) * (verts[j].lat - verts[i].lat);
  }
  return Math.abs(sum) * 0.5;
}

export function findMatchingZone(point, zones) {
  const matched = zones.filter((z) =>
    z.shape.type === 'polygon'
      ? isPointInPolygon(point, z.shape.vertices)
      : haversineDistanceMeters(point, z.shape.center) <= z.shape.radiusMeters
  );
  if (matched.length === 0) return null;
  matched.sort((a, b) => a.defaultFeeEur - b.defaultFeeEur || shapeAreaScore(a.shape) - shapeAreaScore(b.shape) || a.id - b.id);
  return matched[0];
}

export function evaluateAddress(point, formattedAddress, zones, customPayouts = {}) {
  const zone = findMatchingZone(point, zones);
  if (!zone) {
    return { matched: false, formattedAddress, coordinates: point };
  }
  const custom = customPayouts[zone.id];
  const hasCustom = typeof custom === 'number' && !Number.isNaN(custom);
  return {
    matched: true,
    zone,
    effectivePayoutEur: hasCustom ? custom : zone.defaultFeeEur,
    isCustomPayout: hasCustom,
    formattedAddress,
    coordinates: point
  };
}

export function fuelCostForKm(km, fuelConfig) {
  if (!fuelConfig || km <= 0 || fuelConfig.pricePerUnitEur <= 0 || fuelConfig.consumptionPer100Km <= 0) return 0;
  return (km / 100) * fuelConfig.consumptionPer100Km * fuelConfig.pricePerUnitEur;
}

export function getEffectiveFuelConfig(shift, fallbackFuelConfig = DEFAULT_FUEL_CONFIG) {
  if (shift.fuelType && shift.fuelPricePerUnitEur != null && shift.fuelConsumptionPer100Km != null) {
    return {
      fuelType: shift.fuelType,
      pricePerUnitEur: shift.fuelPricePerUnitEur,
      consumptionPer100Km: shift.fuelConsumptionPer100Km
    };
  }
  return fallbackFuelConfig;
}

export function computeShiftStats(shift, fallbackFuelConfig = DEFAULT_FUEL_CONFIG) {
  const stops = shift.stops || [];
  let deliveryCount = 0;
  let deliveriesPayoutEur = 0;
  let deliveryTipsEur = 0;
  let totalKm = 0;
  for (const s of stops) {
    totalKm += Number(s.legKm || 0);
    if (s.type === 'DELIVERY') {
      deliveryCount += 1;
      deliveriesPayoutEur += Number(s.payoutEur || 0);
      deliveryTipsEur += Number(s.tipEur || 0);
    }
  }
  const extraTipsEur = Number(shift.tipsEur || 0);
  const totalTipsEur = deliveryTipsEur + extraTipsEur;
  const hourlyPayoutEur = Number(shift.hoursWorked || 0) * Number(shift.hourlyRateEur ?? 8.0);
  const totalPayoutEur = deliveriesPayoutEur + hourlyPayoutEur + totalTipsEur;
  const activeFuel = getEffectiveFuelConfig(shift, fallbackFuelConfig);
  const fuelCostEur = fuelCostForKm(totalKm, activeFuel);
  const netPayoutEur = totalPayoutEur - fuelCostEur;
  const isClosed = shift.closedAtMs != null;
  const isOutForDelivery = stops.length > 0 && stops[stops.length - 1].type === 'DELIVERY';
  const currentOrigin =
    isOutForDelivery && shift.lastLat != null && shift.lastLng != null
      ? { lat: shift.lastLat, lng: shift.lastLng }
      : RITUAL_ORIGIN;

  return {
    deliveryCount,
    deliveriesPayoutEur,
    deliveryTipsEur,
    totalTipsEur,
    hourlyPayoutEur,
    totalPayoutEur,
    totalKm,
    activeFuel,
    fuelCostEur,
    netPayoutEur,
    isClosed,
    isOutForDelivery,
    currentOrigin
  };
}

export function partitionTrips(stops) {
  const result = [];
  let start = 0;
  let tripNumber = 1;
  for (let i = 0; i < stops.length; i++) {
    if (stops[i].type === 'RETURN_TO_RITUAL') {
      result.push({ tripNumber, start, end: i, stops: stops.slice(start, i + 1) });
      start = i + 1;
      tripNumber += 1;
    }
  }
  if (start < stops.length) {
    result.push({ tripNumber, start, end: stops.length - 1, stops: stops.slice(start) });
  }
  return result;
}

export function computeMonthlySummary(shifts, fallbackFuelConfig = DEFAULT_FUEL_CONFIG, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const y = now.getFullYear();
  const m = now.getMonth();
  let shiftCount = 0, deliveryCount = 0, totalKm = 0, totalPayoutEur = 0, totalFuelCostEur = 0;
  for (const shift of shifts) {
    const d = new Date(shift.startedAtMs);
    if (d.getFullYear() === y && d.getMonth() === m) {
      const stats = computeShiftStats(shift, fallbackFuelConfig);
      shiftCount += 1;
      deliveryCount += stats.deliveryCount;
      totalKm += stats.totalKm;
      totalPayoutEur += stats.totalPayoutEur;
      totalFuelCostEur += stats.fuelCostEur;
    }
  }
  return {
    shiftCount,
    deliveryCount,
    totalKm,
    totalPayoutEur,
    totalFuelCostEur,
    netPayoutEur: totalPayoutEur - totalFuelCostEur
  };
}

function stopPoint(stop) {
  if (stop.type === 'RETURN_TO_RITUAL') return RITUAL_ORIGIN;
  if (stop.lat != null && stop.lng != null) return { lat: stop.lat, lng: stop.lng };
  return null;
}

function samePoint(a, b) {
  return a && b && a.lat === b.lat && a.lng === b.lng;
}

export async function recalculateReorderedStops(oldStops, newStops, computeDistance) {
  const oldLegs = new Map();
  let origin = RITUAL_ORIGIN;
  for (const s of oldStops) {
    const dest = stopPoint(s);
    if (dest) {
      oldLegs.set(s.id, [origin, dest]);
      origin = dest;
    } else {
      origin = RITUAL_ORIGIN;
    }
  }

  const updated = [];
  origin = RITUAL_ORIGIN;
  for (const s of newStops) {
    const dest = stopPoint(s);
    if (!dest) {
      updated.push(s);
      origin = RITUAL_ORIGIN;
      continue;
    }
    const prev = oldLegs.get(s.id);
    const unchanged = prev && samePoint(prev[0], origin) && samePoint(prev[1], dest);
    if (unchanged) {
      updated.push(s);
    } else if (samePoint(origin, dest)) {
      updated.push({ ...s, legKm: 0, isEstimatedKm: false });
    } else {
      const dist = await computeDistance(origin, dest);
      updated.push({ ...s, legKm: dist.km, isEstimatedKm: dist.isEstimated });
    }
    origin = dest;
  }
  return updated;
}
