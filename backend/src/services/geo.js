// Distances and travel times. No maps API: straight-line distance times a road factor
// is accurate enough to order stops and give students a planned time to be ready.

const ROAD_FACTOR = 1.35; // roads are longer than a straight line
const SPEED_KMH = 25; // average city van speed, including traffic
const DWELL_MIN = 4; // minutes spent at each stop
const ARRIVAL_BUFFER_MIN = 10; // pickup vans aim to arrive this early at campus
const NO_HOME_LEAD_MIN = 10; // trip start before the first stop when the captain has no home location
const MIN_LEAD_MIN = 5; // a trip always starts at least this long before its first stop
const MAX_TRIP_MIN = 75; // longest ride: first pickup to class time, or class time to the last drop-off
const MAX_TRIP_FAR_MIN = 90; // longest ride when the van has a student from a far area
const FAR_AREA_MIN = 30; // a home is in a far area if driving straight to campus takes longer than this

function distanceKm(a, b) {
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const travelMin = (a, b) => ((distanceKm(a, b) * ROAD_FACTOR) / SPEED_KMH) * 60;

// Compass angle of a point seen from the campus, 0..2π.
function angleFrom(center, p) {
  const a = Math.atan2(p.lat - center.lat, (p.lng - center.lng) * Math.cos((center.lat * Math.PI) / 180));
  return a < 0 ? a + 2 * Math.PI : a;
}

module.exports = {
  distanceKm, travelMin, angleFrom, DWELL_MIN, ARRIVAL_BUFFER_MIN, NO_HOME_LEAD_MIN, MIN_LEAD_MIN, MAX_TRIP_MIN,
  MAX_TRIP_FAR_MIN, FAR_AREA_MIN,
};
