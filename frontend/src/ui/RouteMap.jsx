import { useEffect, useState } from "react";
import "./routemap.css";

/*
  Route diagram: van routes drawn to scale around the campus, without map tiles,
  so it always fits the stops being shown and works offline.

  routes:     [{ id, label, color, stops: [{ order, name, time, lat, lng, done, area }] }]
  campus:     { lat, lng }
  direction:  "pickup" (stops, then campus) | "dropoff" (campus, then stops)
  selectable: show a chip per van; choosing one zooms to it and shows names and times

  Distances are true to scale (a grid square is a fixed number of km), but lines join
  the stops in order; they don't follow the roads.
*/

const KM_PER_DEG_LAT = 110.57;
const NICE_KM = [0.5, 1, 2, 5, 10, 20];

export default function RouteMap({ routes, campus, direction, height = 360, label = "Route map", selectable = false }) {
  const [box, setBox] = useState(null); // the drawing's element, once it is on the page
  const [width, setWidth] = useState(640);
  const [focus, setFocus] = useState(null); // route id, or null for every van
  const [active, setActive] = useState(null); // stop key under the pointer / keyboard focus

  // Draw at the real pixel size, so text stays readable on a phone.
  // The element is kept in state (not a ref) so this runs again when the drawing first
  // appears, e.g. after "No home locations" is replaced by a route.
  useEffect(() => {
    if (!box) return;
    const measure = () => setWidth(Math.max(280, box.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);

  const shown = focus == null ? routes : routes.filter((r) => r.id === focus);
  const single = shown.length === 1;
  const hasCampus = campus && campus.lat != null && campus.lng != null;
  const located = (s) => s.lat != null && s.lng != null;
  const missing = routes.reduce((n, r) => n + r.stops.filter((s) => !located(s)).length, 0);

  // ---------- Projection: km around the centre of what is shown ----------
  const pts = shown.flatMap((r) => r.stops.filter(located));
  const all = hasCampus ? [...pts, campus] : pts;
  if (!all.length) {
    return (
      <div className="rmap-empty" style={{ height: Math.min(height, 160) }}>
        No home locations to show yet.
      </div>
    );
  }
  const lat0 = all.reduce((s, p) => s + p.lat, 0) / all.length;
  const lng0 = all.reduce((s, p) => s + p.lng, 0) / all.length;
  const kmLng = KM_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180);
  const toKm = (p) => [(p.lng - lng0) * kmLng, -(p.lat - lat0) * KM_PER_DEG_LAT];
  const kms = all.map(toKm);
  const minX = Math.min(...kms.map((k) => k[0]));
  const maxX = Math.max(...kms.map((k) => k[0]));
  const minY = Math.min(...kms.map((k) => k[1]));
  const maxY = Math.max(...kms.map((k) => k[1]));
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);

  // Names are placed beside their stop wherever there is room, so only a little space
  // is kept free at the edges (a bit more on wide screens, for names on the right).
  const side = !single ? 36 : width < 560 ? 44 : Math.min(110, Math.round(width * 0.12)) + 36;
  const pad = { top: 40, bottom: 48, left: side, right: side };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const scale = Math.min(innerW / spanX, innerH / spanY); // px per km
  const offX = pad.left + (innerW - spanX * scale) / 2 - minX * scale;
  const offY = pad.top + (innerH - spanY * scale) / 2 - minY * scale;
  const xy = (p) => {
    const [x, y] = toKm(p);
    return [offX + x * scale, offY + y * scale];
  };

  // Grid and scale bar: the smallest "nice" km step that is at least 56 px wide.
  const step = NICE_KM.find((k) => k * scale >= 56) || NICE_KM[NICE_KM.length - 1];
  const gridX = [];
  for (let k = Math.floor((0 - offX) / scale / step) * step; offX + k * scale <= width; k += step) gridX.push(offX + k * scale);
  const gridY = [];
  for (let k = Math.floor((0 - offY) / scale / step) * step; offY + k * scale <= height; k += step) gridY.push(offY + k * scale);

  const campusXY = hasCampus ? xy(campus) : null;

  // ---------- Label placement: try spots around a point, keep the first that is free ----------
  const taken = []; // rectangles already used: [x, y, w, h]
  const overlaps = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
  const inside = (r) => r[0] >= 2 && r[1] >= 2 && r[0] + r[2] <= width - 2 && r[1] + r[3] <= height - 26;
  const place = (candidates) => {
    const free = candidates.find((r) => inside(r) && !taken.some((t) => overlaps(r, t)));
    if (free) taken.push(free);
    return free || null;
  };
  // Stops and campus are fixed: labels go around them.
  for (const r of shown) for (const st of r.stops.filter(located)) {
    const [x, y] = xy(st);
    taken.push([x - 15, y - 15, 30, 30]);
  }
  if (campusXY) taken.push([campusXY[0] - 38, campusXY[1] - 16, 76, 32]);

  // Names and times beside each stop (one van shown).
  const nameBoxes = {};
  if (single) {
    for (const st of shown[0].stops.filter(located)) {
      const [x, y] = xy(st);
      const w = Math.max(st.name.length * 7.4, (st.time || "").length * 6.6) + 6;
      const h = st.time ? 32 : 18;
      nameBoxes[st.order] =
        place([
          [x + 18, y - h / 2, w, h],
          [x - 18 - w, y - h / 2, w, h],
          [x - w / 2, y - 18 - h, w, h],
          [x - w / 2, y + 18, w, h],
          [x + 16, y - h - 8, w, h],
          [x - 16 - w, y - h - 8, w, h],
          [x + 16, y + 8, w, h],
          [x - 16 - w, y + 8, w, h],
        ]) || [x + 18, y - h / 2, w, h];
      if (!taken.includes(nameBoxes[st.order])) taken.push(nameBoxes[st.order]); // even a crowded spot keeps others off it
    }
  }

  // Neighbourhood names: above (or below) their stops; left out if there is no room.
  const areas = {};
  for (const r of shown) {
    for (const st of r.stops.filter(located)) {
      if (!st.area) continue;
      (areas[st.area] ||= []).push(xy(st));
    }
  }
  const areaLabels = Object.entries(areas)
    .map(([name, list]) => {
      const cx = list.reduce((a, p) => a + p[0], 0) / list.length;
      const top = Math.min(...list.map((p) => p[1]));
      const bottom = Math.max(...list.map((p) => p[1]));
      const w = name.length * 8.6 + 8;
      const spot = place([
        [cx - w / 2, top - 38, w, 16],
        [cx - w / 2, bottom + 20, w, 16],
        [cx - w / 2, top - 56, w, 16],
        [cx + 20, top - 8, w, 16],
        [cx - 20 - w, top - 8, w, 16],
      ]);
      return spot && { name, x: spot[0] + spot[2] / 2, y: spot[1] + 12 };
    })
    .filter(Boolean);

  const activeStop = (() => {
    if (!active) return null;
    for (const r of shown) for (const s of r.stops) if (`${r.id}-${s.order}` === active && located(s)) return { r, s };
    return null;
  })();

  return (
    <figure className="rmap">
      {selectable && routes.length > 1 && (
        <div className="rmap-chips" role="group" aria-label="Show one van">
          <button type="button" className={`rmap-chip${focus == null ? " is-on" : ""}`} aria-pressed={focus == null} onClick={() => setFocus(null)}>
            All vans
          </button>
          {routes.map((r) => (
            <button
              key={r.id}
              type="button"
              className={`rmap-chip${focus === r.id ? " is-on" : ""}`}
              aria-pressed={focus === r.id}
              onClick={() => setFocus(focus === r.id ? null : r.id)}
            >
              <span className="rmap-swatch" style={{ background: r.color }} aria-hidden="true" />
              {r.label}
              <span className="rmap-chip-count">{r.stops.length}</span>
            </button>
          ))}
        </div>
      )}

      <div ref={setBox} className="rmap-box">
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
          {/* Grid */}
          <g className="rmap-grid">
            {gridX.map((x) => <line key={`x${x}`} x1={x} y1={0} x2={x} y2={height} />)}
            {gridY.map((y) => <line key={`y${y}`} x1={0} y1={y} x2={width} y2={y} />)}
          </g>

          {/* Areas */}
          {areaLabels.map((a) => (
            <text key={a.name} className="rmap-area" x={a.x} y={a.y} textAnchor="middle">
              {a.name}
            </text>
          ))}

          {/* Routes */}
          {shown.map((r) => {
            const stops = r.stops.filter(located).map(xy);
            const line = hasCampus ? (direction === "pickup" ? [...stops, campusXY] : [campusXY, ...stops]) : stops;
            const arrows = [];
            for (let i = 0; i + 1 < line.length; i++) {
              const [x1, y1] = line[i];
              const [x2, y2] = line[i + 1];
              if (Math.hypot(x2 - x1, y2 - y1) < 44) continue;
              arrows.push({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, a: (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI });
            }
            return (
              <g key={r.id} className="rmap-route">
                <polyline points={line.map((p) => p.join(",")).join(" ")} stroke="#fff" strokeWidth={single ? 9 : 7} />
                <polyline points={line.map((p) => p.join(",")).join(" ")} stroke={r.color} strokeWidth={single ? 5 : 4} />
                {arrows.map((a, i) => (
                  <path key={i} d="M-6,-5 L6,0 L-6,5 Z" fill={r.color} transform={`translate(${a.x},${a.y}) rotate(${a.a})`} />
                ))}
              </g>
            );
          })}

          {/* Campus */}
          {campusXY && (
            <g className="rmap-campus" transform={`translate(${campusXY[0]},${campusXY[1]})`}>
              <rect x={-36} y={-14} width={72} height={28} rx={14} />
              <text y={5} textAnchor="middle">Campus</text>
            </g>
          )}

          {/* Stops */}
          {shown.map((r) =>
            r.stops.filter(located).map((s) => {
              const [x, y] = xy(s);
              const key = `${r.id}-${s.order}`;
              return (
                <g
                  key={key}
                  className={`rmap-stop${s.done ? " is-done" : ""}`}
                  transform={`translate(${x},${y})`}
                  tabIndex={0}
                  aria-label={`Stop ${s.order}: ${s.name}${s.time ? `, ${s.time}` : ""}${routes.length > 1 ? `, ${r.label}` : ""}`}
                  onMouseEnter={() => setActive(key)}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive(key)}
                  onBlur={() => setActive(null)}
                >
                  <circle r={13} fill={s.done ? "#8a9aa2" : r.color} />
                  <text y={4.5} textAnchor="middle" className="rmap-num">{s.order}</text>
                  {single && nameBoxes[s.order] && (
                    <text x={nameBoxes[s.order][0] - x + 3} y={nameBoxes[s.order][1] - y + 13} className="rmap-name">
                      {s.name}
                      {s.time && (
                        <tspan x={nameBoxes[s.order][0] - x + 3} dy={15} className="rmap-time">
                          {s.time}
                        </tspan>
                      )}
                    </text>
                  )}
                </g>
              );
            })
          )}

          {/* Hover card when names are hidden */}
          {activeStop && !single && <HoverCard r={activeStop.r} s={activeStop.s} at={xy(activeStop.s)} width={width} />}

          {/* Scale bar and north */}
          <g className="rmap-scale" transform={`translate(16,${height - 18})`}>
            <line x1={0} y1={0} x2={step * scale} y2={0} />
            <line x1={0} y1={-5} x2={0} y2={5} />
            <line x1={step * scale} y1={-5} x2={step * scale} y2={5} />
            <text x={step * scale + 8} y={4}>{step} km</text>
          </g>
          <g className="rmap-north" transform={`translate(${width - 22},26)`}>
            <path d="M0,-12 L6,4 L0,0 L-6,4 Z" />
            <text y={18} textAnchor="middle">N</text>
          </g>
        </svg>
      </div>

      <figcaption className="rmap-caption">
        Numbers show the stop order and arrows the direction of travel. Distances are to scale, but lines join the stops in
        order; they don’t follow the roads.
        {!single && " Hover over a stop for the name and time, or pick a van to see them all."}
        {missing > 0 && ` ${missing} ${missing === 1 ? "student has" : "students have"} no home location and ${missing === 1 ? "isn’t" : "aren’t"} shown.`}
      </figcaption>
    </figure>
  );
}

function HoverCard({ r, s, at, width }) {
  const lines = [`${s.order}. ${s.name}`, s.time, r.label].filter(Boolean);
  const w = Math.max(...lines.map((l) => l.length)) * 7 + 20;
  const h = lines.length * 16 + 12;
  const x = Math.min(Math.max(at[0] - w / 2, 4), width - w - 4);
  const y = at[1] - h - 20 < 4 ? at[1] + 20 : at[1] - h - 20;
  return (
    <g className="rmap-card" transform={`translate(${x},${y})`} pointerEvents="none">
      <rect width={w} height={h} rx={8} />
      {lines.map((l, i) => (
        <text key={i} x={10} y={20 + i * 16} className={i === 0 ? "is-title" : ""}>
          {l}
        </text>
      ))}
    </g>
  );
}
