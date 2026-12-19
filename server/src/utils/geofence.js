const EARTH_RADIUS_M = 6371000;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function parseEnvNumber(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Evaluate whether a coordinate falls inside the room's geofence.
 * Fails closed when room coordinates/radius are NULL or client coords are missing.
 */
export function checkGeofence(room, coords, options = {}) {
  const maxAccuracyM = options.maxAccuracyM ?? parseEnvNumber('GEOFENCE_MAX_ACCURACY_M', 150);
  const accuracyMarginM =
    options.accuracyMarginM ?? parseEnvNumber('GEOFENCE_ACCURACY_MARGIN_M', 50);

  const rawAccuracy =
    coords && typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy) && coords.accuracy >= 0
      ? coords.accuracy
      : null;
  const accuracyM = rawAccuracy !== null ? Math.round(rawAccuracy) : null;

  if (
    !room ||
    room.lat === null ||
    room.lat === undefined ||
    room.lng === null ||
    room.lng === undefined ||
    room.radius_m === null ||
    room.radius_m === undefined
  ) {
    return {
      allowed: false,
      reason: 'room_geofence_unconfigured',
      distanceM: null,
      radiusM: null,
      accuracyM,
    };
  }

  const radiusM = Math.round(room.radius_m);

  if (
    !coords ||
    typeof coords.lat !== 'number' ||
    typeof coords.lng !== 'number' ||
    !Number.isFinite(coords.lat) ||
    !Number.isFinite(coords.lng)
  ) {
    return {
      allowed: false,
      reason: 'missing_coordinates',
      distanceM: null,
      radiusM,
      accuracyM,
    };
  }

  const rawDistance = haversineMeters(room.lat, room.lng, coords.lat, coords.lng);
  const distanceM = Math.round(rawDistance);

  if (rawAccuracy !== null && rawAccuracy > maxAccuracyM) {
    return {
      allowed: false,
      reason: 'low_accuracy',
      distanceM,
      radiusM,
      accuracyM,
    };
  }

  const effectiveAccuracy = rawAccuracy ?? 0;
  const effectiveRadius = room.radius_m + Math.min(effectiveAccuracy, accuracyMarginM);

  if (rawDistance > effectiveRadius) {
    return {
      allowed: false,
      reason: 'outside_geofence',
      distanceM,
      radiusM,
      accuracyM,
    };
  }

  return {
    allowed: true,
    distanceM,
    radiusM,
    accuracyM,
  };
}
