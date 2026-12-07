// Shared helpers for the route diagram (RouteMap.jsx).

// Distinct colours for vans on the head's route diagram, dark enough for white numbers.
export const ROUTE_COLORS = ["#1f7e8c", "#c2410c", "#6d28d9", "#15803d", "#b91c1c", "#1d4ed8", "#a16207", "#be185d"];

// "Gulshan Block 13-D, near ..." -> "Gulshan"; "DHA Phase 5" -> "DHA"; "Nazimabad No. 3" -> "Nazimabad"
export function areaOf(note) {
  if (!note) return null;
  const first = note.split(",")[0].trim();
  const area = first.replace(/\s+(block|phase|no\.?|sector|street|lane)\b.*$/i, "").trim();
  return area.length > 2 && area.length <= 26 ? area : null;
}
