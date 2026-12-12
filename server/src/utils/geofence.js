const EARTH_RADIUS_M = 6371000;

function toRad(deg) {
  return (deg * Math.PI) / 180;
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
export function checkGeofence(room, coords) {
  if (
    !room ||
    room.lat === null ||
    room.lat === undefined ||
    room.lng === null ||
    room.lng === undefined ||
    room.radius_m === null ||
    room.radius_m === undefined
  ) {
    return { allowed: false, reason: 'room_geofence_unconfigured' };
  }

  if (
    !coords ||
    typeof coords.lat !== 'number' ||
    typeof coords.lng !== 'number' ||
    Number.isNaN(coords.lat) ||
    Number.isNaN(coords.lng)
  ) {
    return { allowed: false, reason: 'invalid_coordinates' };
  }

  const distanceM = haversineMeters(room.lat, room.lng, coords.lat, coords.lng);
  const accuracy = typeof coords.accuracy === 'number' && coords.accuracy > 0 ? coords.accuracy : 0;
  const effectiveRadius = room.radius_m + Math.min(accuracy, 25);

  if (distanceM > effectiveRadius) {
    return { allowed: false, reason: 'outside_geofence', distanceM };
  }

  return { allowed: true, distanceM };
}
