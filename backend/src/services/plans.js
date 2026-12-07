// Plans in the database: build a draft, read a plan in the contract's shape, and the
// small edits used by the head's screen and by students' ride changes.
const ApiError = require('../utils/ApiError');
const { fromMinutes, toMinutes, hhmm, isoTimestamp, formatDay, weekdayOf, shiftHasPassed } = require('../utils/time');
const routing = require('./routing');
const { ridersFor, getShift } = require('./riders');
const { notify } = require('../utils/record');

// ---------- Reference data ----------

async function getCampus(conn) {
  const [rows] = await conn.query(
    "SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN ('campus_lat', 'campus_lng')"
  );
  const s = Object.fromEntries(rows.map((r) => [r.setting_key, Number(r.setting_value)]));
  if (s.campus_lat === undefined || s.campus_lng === undefined) {
    throw new ApiError(409, 'CONFLICT', 'The campus location is not set yet');
  }
  return { lat: s.campus_lat, lng: s.campus_lng };
}

// Captains who can drive `shiftCode` on `date`: active, documents verified, licence valid
// on that date, an active van of their own, not marked unavailable for the shift, not on
// leave, and not already driving another shift in the same direction that day (a van
// does one pickup shift and one drop-off shift a day). Trips in `ignorePlanIds` do not
// count, so a plan being rebuilt can reuse its own captains.
async function eligibleCaptains(conn, date, shiftCode, ignorePlanIds = []) {
  const ignore = ignorePlanIds.length ? ignorePlanIds : [0];
  const [rows] = await conn.query(
    `SELECT u.user_id, u.full_name, u.phone, u.home_lat, u.home_lng, v.plate_number, v.capacity,
            EXISTS (SELECT 1 FROM user_roles h WHERE h.user_id = u.user_id AND h.role = 'head') AS is_head
     FROM users u
     JOIN user_roles r ON r.user_id = u.user_id AND r.role = 'captain'
     JOIN captain_documents d ON d.captain_id = u.user_id
     JOIN vans v ON v.captain_id = u.user_id AND v.is_active
     WHERE u.is_active
       AND d.verification_status = 'verified'
       AND d.licence_expiry >= ?
       AND NOT EXISTS (SELECT 1 FROM captain_unavailable_shifts x
                       WHERE x.captain_id = u.user_id AND x.shift_code = ?)
       AND NOT EXISTS (SELECT 1 FROM captain_leaves l
                       WHERE l.captain_id = u.user_id AND l.leave_date = ?
                         AND (l.shift_code IS NULL OR l.shift_code = ?))
       AND NOT EXISTS (SELECT 1 FROM trips t
                       JOIN plans p ON p.plan_id = t.plan_id
                       JOIN shifts ps ON ps.shift_code = p.shift_code
                       WHERE t.captain_id = u.user_id AND p.plan_date = ?
                         AND ps.direction = (SELECT direction FROM shifts WHERE shift_code = ?)
                         AND p.plan_id NOT IN (?))
     ORDER BY u.user_id`,
    [date, shiftCode, date, shiftCode, date, shiftCode, ignore]
  );
  return rows.map((r) => ({
    id: r.user_id,
    fullName: r.full_name,
    phone: r.phone,
    plate: r.plate_number,
    capacity: r.capacity,
    lat: r.home_lat,
    lng: r.home_lng,
    isHead: Boolean(r.is_head),
  }));
}

// ---------- Reading ----------

async function lockPlan(conn, planId) {
  const [rows] = await conn.query('SELECT * FROM plans WHERE plan_id = ? FOR UPDATE', [planId]);
  if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Plan not found');
  return rows[0];
}

async function findPlan(conn, date, shiftCode, { lock = false } = {}) {
  const [rows] = await conn.query(
    `SELECT * FROM plans WHERE plan_date = ? AND shift_code = ?${lock ? ' FOR UPDATE' : ''}`,
    [date, shiftCode]
  );
  return rows[0] || null;
}

// Active (not cancelled) stops of a plan, with student and trip info.
async function activeStops(conn, planId) {
  const [rows] = await conn.query(
    `SELECT s.stop_id, s.trip_id, s.stop_order, s.planned_time, s.status, s.student_id,
            u.full_name, u.phone, s.stop_lat, s.stop_lng, s.stop_note, s.is_one_off
     FROM trip_stops s JOIN users u ON u.user_id = s.student_id
     WHERE s.plan_id = ? AND s.status <> 'cancelled'
     ORDER BY s.trip_id, s.stop_order`,
    [planId]
  );
  return rows;
}

// Riders of the plan's shift that have no active stop in it, with the reason.
async function unplacedOf(conn, plan, shift, stops) {
  const placed = new Set(stops.map((s) => s.student_id));
  const riders = await ridersFor(conn, plan.plan_date, shift);
  return riders
    .filter((r) => !placed.has(r.id))
    .map((r) => ({
      student: { id: r.id, fullName: r.fullName, phone: r.phone },
      reason: r.lat === null ? 'no_location' : 'not_enough_seats',
    }));
}

// Full plan object as in docs/API.md section 4.
async function planView(conn, planId) {
  const [[plan]] = await conn.query('SELECT * FROM plans WHERE plan_id = ?', [planId]);
  if (!plan) throw new ApiError(404, 'NOT_FOUND', 'Plan not found');
  const shift = await getShift(conn, plan.shift_code);

  const [trips] = await conn.query(
    `SELECT t.trip_id, t.status, t.start_time, u.user_id, u.full_name, u.phone, v.plate_number, v.capacity
     FROM trips t JOIN users u ON u.user_id = t.captain_id
     LEFT JOIN vans v ON v.captain_id = t.captain_id
     WHERE t.plan_id = ? ORDER BY t.trip_id`,
    [planId]
  );
  const stops = await activeStops(conn, planId);
  const campus = await getCampus(conn);
  const homesOf = (tripId) =>
    stops.filter((s) => s.trip_id === tripId).map((s) => ({ lat: s.stop_lat, lng: s.stop_lng }));

  return {
    planId: plan.plan_id,
    date: plan.plan_date,
    shiftCode: plan.shift_code,
    direction: shift.direction,
    campusTime: shift.campusTime,
    campus,
    status: plan.status,
    generatedAt: isoTimestamp(plan.generated_at),
    publishedAt: isoTimestamp(plan.published_at),
    trips: trips.map((t) => ({
      tripId: t.trip_id,
      status: t.status,
      startTime: hhmm(t.start_time),
      captain: { id: t.user_id, fullName: t.full_name, phone: t.phone },
      van: { plate: t.plate_number, capacity: t.capacity },
      rideLimitMin: routing.rideLimit(homesOf(t.trip_id), campus),
      stops: stops
        .filter((s) => s.trip_id === t.trip_id)
        .map((s, i) => ({
          stopId: s.stop_id,
          order: i + 1,
          plannedTime: hhmm(s.planned_time),
          status: s.status,
          student: {
            id: s.student_id, fullName: s.full_name, phone: s.phone,
            lat: s.stop_lat, lng: s.stop_lng, addressNote: s.stop_note,
          },
          oneOffPlace: Boolean(s.is_one_off),
        })),
    })),
    unplaced: await unplacedOf(conn, plan, shift, stops),
  };
}

// Short summary rows for GET /plans?date=
async function planSummaries(conn, date) {
  const [plans] = await conn.query(
    `SELECT p.*, (SELECT COUNT(*) FROM trips t WHERE t.plan_id = p.plan_id) AS trip_count
     FROM plans p WHERE p.plan_date = ? ORDER BY p.shift_code`,
    [date]
  );
  const out = [];
  for (const p of plans) {
    const shift = await getShift(conn, p.shift_code);
    const stops = await activeStops(conn, p.plan_id);
    out.push({
      planId: p.plan_id,
      date: p.plan_date,
      shiftCode: p.shift_code,
      status: p.status,
      tripCount: p.trip_count,
      riderCount: stops.length,
      unplacedCount: (await unplacedOf(conn, p, shift, stops)).length,
    });
  }
  return out;
}

// ---------- Building ----------

// Empties an existing draft, or creates the plan row. Returns the plan id.
async function startPlan(conn, date, shiftCode) {
  const plan = await findPlan(conn, date, shiftCode, { lock: true });
  if (plan && plan.status === 'published') {
    throw new ApiError(409, 'PLAN_PUBLISHED', 'This plan is already published and cannot be rebuilt');
  }
  if (plan) {
    await conn.query('DELETE FROM trip_stops WHERE plan_id = ?', [plan.plan_id]);
    await conn.query('DELETE FROM trips WHERE plan_id = ?', [plan.plan_id]);
    await conn.query('UPDATE plans SET generated_at = CURRENT_TIMESTAMP WHERE plan_id = ?', [plan.plan_id]);
    return plan.plan_id;
  }
  const [r] = await conn.query('INSERT INTO plans (plan_date, shift_code) VALUES (?, ?)', [date, shiftCode]);
  return r.insertId;
}

// Writes the trips and stops of one plan from planned groups.
async function writeTrips(conn, planId, shift, groups, campus) {
  for (const { captain, riders: group } of groups) {
    const ordered = routing.orderStops(group, shift.direction, campus);
    const home = captain.lat === null ? null : captain;
    const { startMin, times } = routing.computeTimes(ordered, shift.direction, campus, shift.campusTime, home);
    const [t] = await conn.query('INSERT INTO trips (plan_id, captain_id, start_time) VALUES (?, ?, ?)', [
      planId, captain.id, fromMinutes(startMin),
    ]);
    await conn.query(
      `INSERT INTO trip_stops (trip_id, plan_id, student_id, stop_order, planned_time, stop_lat, stop_lng, stop_note, is_one_off)
       VALUES ?`,
      [ordered.map((st, i) => [
        t.insertId, planId, st.id, i + 1, fromMinutes(times[i]), st.lat, st.lng, st.note ?? null, Boolean(st.oneOff),
      ])]
    );
  }
}

// Creates the draft plan for one date+shift, or rebuilds the existing draft from scratch.
// Captains busy on another shift of the same direction that day are not used.
async function generate(conn, date, shift) {
  const planId = await startPlan(conn, date, shift.shiftCode);
  const campus = await getCampus(conn);
  const riders = (await ridersFor(conn, date, shift)).filter((r) => r.lat !== null);
  const captains = await eligibleCaptains(conn, date, shift.shiftCode, [planId]);
  const { groups } = routing.assignToVans(riders, captains, campus, shift);
  await writeTrips(conn, planId, shift, groups, campus);
  return planId;
}

// The shifts running on `date`, in time order: [{ shiftCode, direction, campusTime, weekdays }]
async function shiftsOn(conn, date) {
  const [rows] = await conn.query(
    'SELECT shift_code FROM shift_days WHERE weekday = ? ORDER BY shift_code',
    [weekdayOf(date)]
  );
  const shifts = [];
  for (const r of rows) shifts.push(await getShift(conn, r.shift_code));
  return shifts.sort((a, b) => a.campusTime.localeCompare(b.campusTime));
}

// Everything the whole-day planner needs for one direction of one date. Shifts in
// `rebuild` get new plans; captains on any other plan that day stay where they are.
async function directionDayInput(conn, date, rebuild, rebuildPlanIds, riderOverride = null) {
  const input = [];
  const byId = new Map();
  for (const shift of rebuild) {
    let riders = (await ridersFor(conn, date, shift)).filter((r) => r.lat !== null);
    if (riderOverride) riders = riderOverride(shift, riders);
    const eligible = await eligibleCaptains(conn, date, shift.shiftCode, rebuildPlanIds);
    for (const c of eligible) byId.set(c.id, c);
    input.push({ shift, riders, eligible: new Set(eligible.map((c) => c.id)) });
  }
  return { input, captains: [...byId.values()] };
}

// Builds draft plans for every shift of `date` that has not been published and has not
// happened yet, planning each direction as a whole (one pickup + one drop-off per van).
//   onlyMissing: leave existing drafts alone (used by the automatic daily drafts)
// Returns the ids of the plans written.
async function generateDay(conn, date, { onlyMissing = false } = {}) {
  const campus = await getCampus(conn);
  const written = [];
  for (const direction of ['pickup', 'dropoff']) {
    const rebuild = [];
    const rebuildPlanIds = [];
    for (const shift of (await shiftsOn(conn, date)).filter((x) => x.direction === direction)) {
      if (shiftHasPassed(date, shift.campusTime)) continue;
      const plan = await findPlan(conn, date, shift.shiftCode, { lock: true });
      if (plan && (plan.status === 'published' || onlyMissing)) continue;
      rebuild.push(shift);
      if (plan) rebuildPlanIds.push(plan.plan_id);
    }
    if (!rebuild.length) continue;
    const { input, captains } = await directionDayInput(conn, date, rebuild, rebuildPlanIds);
    const result = routing.planDirectionDay(input, captains, campus);
    for (const shift of rebuild) {
      const planId = await startPlan(conn, date, shift.shiftCode);
      await writeTrips(conn, planId, shift, result[shift.shiftCode].groups, campus);
      written.push(planId);
    }
  }
  return written;
}

// ---------- Editing one trip ----------

async function tripInfo(conn, tripId) {
  const [[t]] = await conn.query(
    `SELECT t.*, p.plan_date, p.shift_code, p.status AS plan_status,
            u.home_lat, u.home_lng, v.capacity, v.plate_number
     FROM trips t JOIN plans p ON p.plan_id = t.plan_id
     JOIN users u ON u.user_id = t.captain_id
     LEFT JOIN vans v ON v.captain_id = t.captain_id
     WHERE t.trip_id = ?`,
    [tripId]
  );
  return t || null;
}

// Re-number the trip's active stops in their current order (or `order`, a list of stop
// ids) and recompute every planned time and the start time. Cancelled stops keep their
// row but move to the end. Returns [{ studentId, before, after }] for changed times.
async function retimeTrip(conn, tripId, order = null) {
  const trip = await tripInfo(conn, tripId);
  const shift = await getShift(conn, trip.shift_code);
  const campus = await getCampus(conn);

  const [rows] = await conn.query(
    `SELECT s.stop_id, s.student_id, s.status, s.planned_time, s.stop_lat AS lat, s.stop_lng AS lng
     FROM trip_stops s
     WHERE s.trip_id = ? ORDER BY s.stop_order`,
    [tripId]
  );
  let active = rows.filter((r) => r.status !== 'cancelled');
  const cancelled = rows.filter((r) => r.status === 'cancelled');
  if (order) active = order.map((id) => active.find((r) => r.stop_id === id));

  const home = trip.home_lat === null ? null : { lat: trip.home_lat, lng: trip.home_lng };
  const { startMin, times } = routing.computeTimes(active, shift.direction, campus, shift.campusTime, home);

  // Two steps, because (trip_id, stop_order) is unique: park every row on a free
  // number first, then write the final numbers.
  await conn.query('UPDATE trip_stops SET stop_order = stop_order + 1000 WHERE trip_id = ?', [tripId]);
  const changes = [];
  for (let i = 0; i < active.length; i++) {
    const time = fromMinutes(times[i]);
    await conn.query('UPDATE trip_stops SET stop_order = ?, planned_time = ? WHERE stop_id = ?', [
      i + 1, time, active[i].stop_id,
    ]);
    if (hhmm(active[i].planned_time) !== time) {
      changes.push({ studentId: active[i].student_id, before: hhmm(active[i].planned_time), after: time });
    }
  }
  for (let i = 0; i < cancelled.length; i++) {
    await conn.query('UPDATE trip_stops SET stop_order = ? WHERE stop_id = ?', [
      active.length + i + 1, cancelled[i].stop_id,
    ]);
  }
  await conn.query('UPDATE trips SET start_time = ? WHERE trip_id = ?', [
    active.length ? fromMinutes(startMin) : shift.campusTime, tripId,
  ]);
  return changes;
}

const seatsUsed = async (conn, tripId) => {
  const [[r]] = await conn.query(
    "SELECT COUNT(*) AS n FROM trip_stops WHERE trip_id = ? AND status <> 'cancelled'",
    [tripId]
  );
  return r.n;
};

// Put a student into a trip at the cheapest position. Reuses a cancelled stop row of
// the same student in the same plan, because a student has at most one row per plan.
//   student: { id, lat, lng, note?, oneOff? } (the point to stop at for this ride)
async function insertIntoTrip(conn, tripId, student) {
  const trip = await tripInfo(conn, tripId);
  const shift = await getShift(conn, trip.shift_code);
  const campus = await getCampus(conn);

  const [rows] = await conn.query(
    `SELECT s.stop_id, s.stop_lat AS lat, s.stop_lng AS lng FROM trip_stops s
     WHERE s.trip_id = ? AND s.status <> 'cancelled' ORDER BY s.stop_order`,
    [tripId]
  );
  const at = routing.bestInsertion(rows, student, shift.direction, campus).index;

  const [[old]] = await conn.query('SELECT stop_id FROM trip_stops WHERE plan_id = ? AND student_id = ?', [
    trip.plan_id, student.id,
  ]);
  let stopId;
  if (old) {
    stopId = old.stop_id;
    await conn.query(
      `UPDATE trip_stops SET trip_id = ?, stop_order = 999, status = 'pending', status_updated_at = NULL,
              stop_lat = ?, stop_lng = ?, stop_note = ?, is_one_off = ?
       WHERE stop_id = ?`,
      [tripId, student.lat, student.lng, student.note ?? null, Boolean(student.oneOff), stopId]
    );
  } else {
    const [r] = await conn.query(
      `INSERT INTO trip_stops (trip_id, plan_id, student_id, stop_order, planned_time, stop_lat, stop_lng, stop_note, is_one_off)
       VALUES (?, ?, ?, 999, '00:00', ?, ?, ?, ?)`,
      [tripId, trip.plan_id, student.id, student.lat, student.lng, student.note ?? null, Boolean(student.oneOff)]
    );
    stopId = r.insertId;
  }
  const order = rows.map((r) => r.stop_id);
  order.splice(at, 0, stopId);
  return retimeTrip(conn, tripId, order);
}

// ---------- A student's ride changed (ride exception) ----------

// Moves a student between the plans of one date after an accepted ride change.
//   fromShift: shift they rode before (or null), toShift: shift they ride now (or null).
//   check:     the answer of changes.checkRide() for toShift (which van, or rebuild)
// Draft plans are edited quietly (the head sees the result). Published plans keep the
// captains and the students whose times move informed through the inbox.
// Returns { plate, time } of the student's new seat when a published plan was changed.
async function applyRideChange(conn, student, date, fromShift, toShift, check = {}) {
  if (fromShift === toShift) return null;
  const day = formatDay(date);

  if (fromShift) {
    const plan = await findPlan(conn, date, fromShift, { lock: true });
    const [[stop]] = plan
      ? await conn.query(
          "SELECT stop_id, trip_id FROM trip_stops WHERE plan_id = ? AND student_id = ? AND status <> 'cancelled'",
          [plan.plan_id, student.id]
        )
      : [[]];
    if (stop) {
      const trip = await tripInfo(conn, stop.trip_id);
      if (plan.status === 'draft') {
        await conn.query('DELETE FROM trip_stops WHERE stop_id = ?', [stop.stop_id]);
        await retimeTrip(conn, stop.trip_id);
      } else {
        // Published: keep the row for the record; other students keep their times.
        await conn.query(
          "UPDATE trip_stops SET status = 'cancelled', status_updated_at = CURRENT_TIMESTAMP WHERE stop_id = ?",
          [stop.stop_id]
        );
        await notify(conn, [trip.captain_id],
          `${student.fullName} no longer rides shift ${fromShift} on ${day}. Skip their stop.`, plan.plan_id);
      }
    }
  }

  if (!toShift) return null;
  const plan = await findPlan(conn, date, toShift, { lock: true });
  if (!plan) return null; // no plan yet: the student is included when it is generated
  const shift = await getShift(conn, toShift);

  if (check.rebuild) {
    await generate(conn, date, shift); // a draft: rebuilt with the student in it
    return null;
  }
  if (!check.seat) return null;

  const changes = await insertIntoTrip(conn, check.seat.tripId, student);
  if (plan.status !== 'published') return null;

  const mine = changes.find((c) => c.studentId === student.id);
  const verb = shift.direction === 'pickup' ? 'pickup' : 'dropoff';
  await notify(conn, [check.seat.info.captain_id],
    `${student.fullName} was added to your shift ${toShift} trip on ${day}.`, plan.plan_id);
  // Others whose time moved by 3 minutes or more are told the new time.
  const moved = changes.filter(
    (c) => c.studentId !== student.id && Math.abs(toMinutes(c.after) - toMinutes(c.before)) >= 3
  );
  for (const c of moved) {
    await notify(conn, [c.studentId],
      `Your ${verb} time for ${day} (shift ${toShift}) changed to ${c.after}.`, plan.plan_id);
  }
  return { plate: check.seat.info.plate_number, time: mine ? mine.after : null };
}

module.exports = {
  getCampus, eligibleCaptains, lockPlan, findPlan, planView, planSummaries,
  generate, generateDay, shiftsOn, directionDayInput, tripInfo, retimeTrip, seatsUsed, insertIntoTrip, applyRideChange,
};
