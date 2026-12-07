/* Link builders, using the formats from docs/ONBOARDING.md */
export const callLink = (phone) => `tel:${phone}`;
export const whatsappLink = (phone) => `https://wa.me/${phone.replace(/\D/g, "")}`;
export const navigateLink = (lat, lng) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

/*
  The whole trip as one Google Maps route, starting from where the phone is now.
  points: the stops still to visit, in order, as { lat, lng }.
  Pickup: every stop, then campus. Dropoff: every stop, ending at the last one
  (the captain is already at campus). Google Maps takes at most 9 stops in between,
  so a longer trip is cut short there; returns null when there is nowhere to go.
*/
export function routeLink(points, campus, direction) {
  const all = direction === "pickup" ? [...points, campus] : points;
  const legs = all.filter((p) => p && p.lat != null && p.lng != null);
  if (!legs.length) return null;
  const at = (p) => `${p.lat},${p.lng}`;
  const destination = legs[legs.length - 1];
  const waypoints = legs.slice(0, -1).slice(-9);
  return (
    `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${at(destination)}` +
    (waypoints.length ? `&waypoints=${encodeURIComponent(waypoints.map(at).join("|"))}` : "")
  );
}
