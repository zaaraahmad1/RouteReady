// Pure functions (no database) that turn students and captains into van routes.
// Kept separate so the planning rules are easy to read and to test.
const geo = require('./geo');
const settings = require('./settings');
const { toMinutes } = require('../utils/time');

// Order stops for one van. Nearest neighbour starting at campus gives a route that
// leaves campus and fans outward; then "2-opt" removes crossings (it flips any stretch
// of the route that makes it shorter), so a far student is not left for a detour at
// the end. A dropoff drives it as is; a pickup drives it backwards, so the van collects
// the farthest student first and ends at campus.
function orderStops(students, direction, campus) {
  const left = [...students];
  const route = [];
  let here = campus;
  while (left.length) {
    let best = 0;
    for (let i = 1; i < left.length; i++) {
      if (geo.distanceKm(here, left[i]) < geo.distanceKm(here, left[best])) best = i;
    }
    here = left.splice(best, 1)[0];
    route.push(here);
  }
  untangle(campus, route);
  return direction === 'pickup' ? route.reverse() : route;
}

// 2-opt on the open path campus -> route[0] -> ... -> route[n-1]. Campus stays first.
function untangle(campus, route) {
  const d = geo.distanceKm;
  const at = (i) => (i < 0 ? campus : route[i]);
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < route.length - 1; i++) {
      for (let j = i + 1; j < route.length; j++) {
        const before = d(at(i - 1), route[i]) + (j + 1 < route.length ? d(route[j], route[j + 1]) : 0);
        const after = d(at(i - 1), route[j]) + (j + 1 < route.length ? d(route[i], route[j + 1]) : 0);
        if (after < before - 1e-9) {
          route.splice(i, j - i + 1, ...route.slice(i, j + 1).reverse());
          improved = true;
        }
      }
    }
  }
}

// Planned time (minutes after midnight) at each stop, plus the trip start time.
// stops: in driving order, each with lat/lng.  captainHome: {lat,lng} or null.
function computeTimes(stops, direction, campus, campusTime, captainHome) {
  const campusMin = toMinutes(campusTime);
  if (!stops.length) return { startMin: campusMin, times: [] };

  if (direction === 'dropoff') {
    const times = [];
    let t = campusMin;
    let here = campus;
    for (const s of stops) {
      t += geo.travelMin(here, s);
      times.push(Math.round(t));
      t += geo.DWELL_MIN;
      here = s;
    }
    return { startMin: campusMin, times };
  }

  // Pickup: work backwards from the arrival time at campus. Times are rounded down,
  // so a student is never told a time later than the van may come.
  const exact = new Array(stops.length);
  let t = campusMin - geo.ARRIVAL_BUFFER_MIN;
  let next = campus;
  for (let i = stops.length - 1; i >= 0; i--) {
    t -= geo.travelMin(stops[i], next) + geo.DWELL_MIN;
    exact[i] = t;
    next = stops[i];
  }
  const lead = captainHome ? Math.max(geo.MIN_LEAD_MIN, geo.travelMin(captainHome, stops[0])) : geo.NO_HOME_LEAD_MIN;
  return { startMin: Math.floor(exact[0] - lead), times: exact.map(Math.floor) };
}

// Where to put one extra student into an existing route so the detour is smallest.
// Returns { index, cost }: the index the student takes in `stops`, and the extra km.
function bestInsertion(stops, student, direction, campus) {
  const path = direction === 'pickup' ? [...stops, campus] : [campus, ...stops];
  const offset = direction === 'pickup' ? 0 : 1; // path index of stops[0]
  const d = geo.distanceKm;
  let bestIdx = 0;
  let bestCost = Infinity;
  for (let i = 0; i <= stops.length; i++) {
    const p = i + offset; // student would sit at path index p
    const prev = path[p - 1];
    const next = path[p];
    let cost;
    if (prev && next) cost = d(prev, student) + d(student, next) - d(prev, next);
    else cost = d(student, prev || next);
    if (cost < bestCost) {
      bestCost = cost;
      bestIdx = i;
    }
  }
  return { index: bestIdx, cost: bestCost };
}

// Minutes students spend on a trip: pickup from the first pickup to class time, dropoff
// from class time to the last drop-off. Compared with rideLimit(). The captain's
// own drive to the first stop is not counted: no student is in the van yet.
function tripMinutes(stops, shift, campus) {
  const { times } = computeTimes(stops, shift.direction, campus, shift.campusTime, null);
  if (!times.length) return 0;
  const campusMin = toMinutes(shift.campusTime);
  return shift.direction === 'pickup' ? campusMin - times[0] : times[times.length - 1] - campusMin;
}

// Ride limit for a van: longer when any of its students lives in a far area.
// The two limits are set by the head on the Settings page.
function rideLimit(stops, campus) {
  const { max_ride_min: normal, max_ride_far_min: far } = settings.get();
  return stops.some((s) => s.lat != null && geo.travelMin(s, campus) > geo.FAR_AREA_MIN) ? far : normal;
}

// True when the students' ride on this van (in driving order) is longer than allowed.
const overLimit = (stops, shift, campus) => tripMinutes(stops, shift, campus) > rideLimit(stops, campus);

// Split riders between captains.
//   riders:   [{ id, lat, lng }] with locations, any order
//   captains: [{ id, capacity, lat, lng, isHead }] eligible for this shift
//   shift:    { direction, campusTime }
// Returns { groups: [{ captain, riders }], overflow: [riders without a seat] }.
//
// Uses as few vans as the seats need, then adds one more free captain at a time while
// any trip would take longer than its ride limit (rideLimit). If every free captain is already
// used, the long trips stay and the head sees them flagged on the plan.
function assignToVans(riders, captains, campus, shift) {
  // Plain captains before the head, so the head stays free to manage the day; then the
  // bigger van first.
  const pool = [...captains].sort((a, b) => a.isHead - b.isHead || b.capacity - a.capacity || a.id - b.id);
  const chosen = [];
  let seats = 0;
  for (const c of pool) {
    if (seats >= riders.length) break;
    chosen.push(c);
    seats += c.capacity;
  }

  // Not enough seats: the students who registered first keep theirs. Simple and predictable.
  const byId = [...riders].sort((a, b) => a.id - b.id);
  const seated = byId.slice(0, seats);
  const overflow = byId.slice(seats);
  if (!seated.length) return { groups: [], overflow };

  let groups = splitBetween(seated, chosen, campus);
  const tooLong = (gs) => gs.some((g) => overLimit(orderStops(g.riders, shift.direction, campus), shift, campus));
  while (tooLong(groups) && chosen.length < pool.length && chosen.length < seated.length) {
    chosen.push(pool[chosen.length]);
    groups = splitBetween(seated, chosen, campus);
  }
  return { groups, overflow };
}

// Sweep the riders around campus into one group per chosen captain.
function splitBetween(seated, chosen, campus) {
  // Sweep: sort by compass angle around campus, starting just after the widest empty
  // gap, so a cluster of neighbours is never cut in half at the 0°/360° line.
  const withAngle = seated.map((r) => ({ r, a: geo.angleFrom(campus, r) })).sort((x, y) => x.a - y.a);
  let start = 0;
  let widest = -1;
  for (let i = 0; i < withAngle.length; i++) {
    const next = withAngle[(i + 1) % withAngle.length].a + (i + 1 === withAngle.length ? 2 * Math.PI : 0);
    if (next - withAngle[i].a > widest) {
      widest = next - withAngle[i].a;
      start = (i + 1) % withAngle.length;
    }
  }
  const swept = [...withAngle.slice(start), ...withAngle.slice(0, start)].map((x) => x.r);

  // Even group sizes, never over a van's capacity.
  const sizes = chosen.map(() => 0);
  for (let n = 0; n < swept.length; ) {
    for (let v = 0; v < chosen.length && n < swept.length; v++) {
      if (sizes[v] < chosen[v].capacity) {
        sizes[v]++;
        n++;
      }
    }
  }
  sizes.sort((a, b) => b - a);
  const chunks = [];
  let at = 0;
  for (const size of sizes) {
    if (size) chunks.push(swept.slice(at, (at += size)));
  }

  // Give each group to the free captain who lives nearest to it (and has room).
  const centre = (g) => ({
    lat: g.reduce((s, r) => s + r.lat, 0) / g.length,
    lng: g.reduce((s, r) => s + r.lng, 0) / g.length,
  });
  const free = [...chosen];
  return chunks.map((g) => {
    const c = centre(g);
    let best = -1;
    for (let i = 0; i < free.length; i++) {
      if (free[i].capacity < g.length) continue;
      const di = free[i].lat == null ? Infinity : geo.distanceKm(free[i], c);
      const db = best < 0 || free[best].lat == null ? Infinity : geo.distanceKm(free[best], c);
      if (best < 0 || di < db) best = i;
    }
    return { captain: free.splice(best, 1)[0], riders: g };
  });
}

// ---------- A whole day for one direction ----------
//
// A van and its captain do at most ONE pickup shift and ONE drop-off shift a day. So the
// pickup shifts of a day (A, B, C, ...) share the captains between them, and so do the
// drop-off shifts. Planning them together lets each captain go to the shift whose
// students live nearest to them, instead of the first shift taking the best captains.
//
//   shifts:   [{ shift, riders: [{ id, lat, lng }], eligible: Set of captain ids }]
//   captains: [{ id, capacity, lat, lng, isHead }] who may drive any of these shifts
// Returns { [shiftCode]: { groups: [{ captain, riders }], overflow: [riders] } }.
function planDirectionDay(shifts, captains, campus) {
  const used = new Set();
  const canDrive = (s, c) => s.eligible.has(c.id) && !used.has(c.id);
  const centre = (g) => ({
    lat: g.reduce((sum, r) => sum + r.lat, 0) / g.length,
    lng: g.reduce((sum, r) => sum + r.lng, 0) / g.length,
  });
  // How well a captain suits a group: distance from home to the group's centre. The head
  // drives only when nobody else can, and a captain without a home location goes last.
  const cost = (c, g) => (c.isHead ? 10000 : 0) + (c.lat == null ? 1000 : geo.distanceKm(c, g.centre));

  // 1. How many vans each shift needs, and roughly which students share a van.
  const groups = [];
  for (const s of shifts) {
    if (!s.riders.length) continue;
    const pool = captains.filter((c) => s.eligible.has(c.id));
    const { groups: draft } = assignToVans(s.riders, pool, campus, s.shift);
    for (const g of draft) groups.push({ s, size: g.riders.length, centre: centre(g.riders), captain: null });
  }

  // 2. Give every group a captain, nearest first across all shifts.
  const pairs = [];
  for (const g of groups) {
    for (const c of captains) {
      if (g.s.eligible.has(c.id) && c.capacity >= g.size) pairs.push({ g, c, cost: cost(c, g) });
    }
  }
  pairs.sort((a, b) => a.cost - b.cost || a.c.id - b.c.id);
  for (const { g, c } of pairs) {
    if (g.captain || used.has(c.id)) continue;
    g.captain = c;
    used.add(c.id);
  }
  // A group left without a captain may take one from another group that has a free
  // alternative (one step of reshuffling is enough for a van service's size).
  for (const g of groups.filter((x) => !x.captain)) {
    for (const other of groups) {
      if (!other.captain || !g.s.eligible.has(other.captain.id) || other.captain.capacity < g.size) continue;
      const alt = captains.find((c) => canDrive(other.s, c) && c.capacity >= other.size);
      if (!alt) continue;
      g.captain = other.captain;
      other.captain = alt;
      used.add(alt.id);
      break;
    }
  }

  // 3. Final vans per shift: split the shift's students between its captains, then add a
  // spare captain while a trip is over the ride limit and one is free.
  const result = {};
  for (const s of shifts) {
    const chosen = groups.filter((g) => g.s === s && g.captain).map((g) => g.captain);
    const byId = [...s.riders].sort((a, b) => a.id - b.id);
    const seats = chosen.reduce((n, c) => n + c.capacity, 0);
    const seated = byId.slice(0, seats);
    const overflow = byId.slice(seats);
    if (!seated.length) {
      result[s.shift.shiftCode] = { groups: [], overflow };
      continue;
    }
    let split = splitBetween(seated, chosen, campus);
    const longest = () =>
      split.find((g) => overLimit(orderStops(g.riders, s.shift.direction, campus), s.shift, campus));
    for (let long = longest(); long && chosen.length < seated.length; long = longest()) {
      const c = centre(long.riders);
      const spare = captains
        .filter((x) => canDrive(s, x))
        .sort((a, b) => cost(a, { centre: c }) - cost(b, { centre: c }))[0];
      if (!spare) break;
      used.add(spare.id);
      chosen.push(spare);
      split = splitBetween(seated, chosen, campus);
    }
    result[s.shift.shiftCode] = { groups: split, overflow };
  }
  return result;
}

// Vans a shift needs for these students, whoever drives: enough seats, and enough vans
// that no ride is over the limit. `capacity` is a typical van's number of seats.
function vansNeeded(riders, shift, campus, capacity) {
  if (!riders.length) return 0;
  const located = riders.filter((r) => r.lat != null);
  const pool = Array.from({ length: Math.max(located.length, 1) }, (_, i) => ({
    id: i + 1, capacity, lat: null, lng: null, isHead: false,
  }));
  const { groups } = assignToVans(located, pool, campus, shift);
  // Students without a home location still need a seat.
  const seatsShort = Math.max(0, riders.length - groups.length * capacity);
  return groups.length + Math.ceil(seatsShort / capacity);
}

module.exports = {
  orderStops, computeTimes, bestInsertion, assignToVans, tripMinutes, rideLimit, overLimit,
  planDirectionDay, vansNeeded,
};
