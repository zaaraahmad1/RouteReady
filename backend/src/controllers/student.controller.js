const { z } = require('zod');
const pool = require('../db');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const parse = require('../utils/validate');
const { today, isValidDate, addDays, daysBetween, weekdayOf, hhmm, formatDay, formatMoment, localStamp } = require('../utils/time');
const { notify, audit, headIds } = require('../utils/record');
const { termFor, getShift, runsOn, rideOf, pointFor } = require('../services/riders');
const plans = require('../services/plans');
const changes = require('../services/changes');
const places = require('../services/places');

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

// ---------- Weekly schedule ----------

// The term the schedule screen edits: the one running today, else the next one.
async function currentTerm(conn) {
  const now = today();
  const running = await termFor(conn, now);
  if (running) return running;
  const [[next]] = await conn.query(
    'SELECT term_id, name FROM terms WHERE start_date > ? ORDER BY start_date LIMIT 1',
    [now]
  );
  if (!next) throw new ApiError(404, 'NOT_FOUND', 'No term is set up yet. Ask the head.');
  return next;
}

async function scheduleBody(conn, term, studentId) {
  const [rows] = await conn.query(
    `SELECT weekday, pickup_shift_code, dropoff_shift_code FROM student_schedule
     WHERE term_id = ? AND student_id = ? ORDER BY weekday`,
    [term.term_id, studentId]
  );
  return {
    termId: term.term_id,
    termName: term.name,
    days: rows.map((r) => ({
      weekday: r.weekday,
      pickupShiftCode: r.pickup_shift_code,
      dropoffShiftCode: r.dropoff_shift_code,
    })),
  };
}

exports.getSchedule = asyncHandler(async (req, res) => {
  const term = await currentTerm(pool);
  res.json(await scheduleBody(pool, term, req.user.id));
});

const code = z.string().trim().toUpperCase().nullish().transform((v) => v || null);
const scheduleSchema = z.object({
  days: z
    .array(z.object({ weekday: z.number().int().min(1).max(5), pickupShiftCode: code, dropoffShiftCode: code }))
    .max(5),
});

exports.saveSchedule = asyncHandler(async (req, res) => {
  const { days } = parse(scheduleSchema, req.body);

  const [shiftRows] = await pool.query('SELECT shift_code FROM shifts');
  const shifts = {};
  for (const { shift_code: c } of shiftRows) shifts[c] = await getShift(pool, c);

  const seen = new Set();
  for (const d of days) {
    const name = DAY_NAMES[d.weekday];
    if (seen.has(d.weekday)) throw new ApiError(400, 'VALIDATION_ERROR', `${name} is listed twice`);
    seen.add(d.weekday);
    if (!d.pickupShiftCode && !d.dropoffShiftCode) {
      throw new ApiError(400, 'VALIDATION_ERROR', `${name} needs at least one shift`);
    }
    for (const [c, direction] of [[d.pickupShiftCode, 'pickup'], [d.dropoffShiftCode, 'dropoff']]) {
      if (!c) continue;
      const s = shifts[c];
      if (!s || s.direction !== direction) {
        throw new ApiError(400, 'VALIDATION_ERROR', `Shift ${c} is not a ${direction} shift`);
      }
      if (!s.weekdays.includes(d.weekday)) {
        throw new ApiError(400, 'SHIFT_NOT_RUNNING', `Shift ${c} does not run on ${name}`);
      }
    }
  }

  // Replace the whole week in one transaction. Plans already made are not touched:
  // the change applies to plans generated from now on.
  const body = await pool.transaction(async (conn) => {
    const term = await currentTerm(conn);
    await conn.query('DELETE FROM student_schedule WHERE term_id = ? AND student_id = ?', [term.term_id, req.user.id]);
    if (days.length) {
      await conn.query(
        `INSERT INTO student_schedule (term_id, student_id, weekday, pickup_shift_code, dropoff_shift_code, updated_by)
         VALUES ?`,
        [days.map((d) => [term.term_id, req.user.id, d.weekday, d.pickupShiftCode, d.dropoffShiftCode, req.user.id])]
      );
    }
    await audit(conn, req.user.id, 'schedule.saved', 'user', req.user.id, { days });
    return scheduleBody(conn, term, req.user.id);
  });
  res.json(body);
});

// ---------- Rides ----------

const rangeSchema = z.object({
  from: z.string().refine(isValidDate, 'from must be a date YYYY-MM-DD'),
  to: z.string().refine(isValidDate, 'to must be a date YYYY-MM-DD'),
});

exports.getRides = asyncHandler(async (req, res) => {
  const { from, to } = parse(rangeSchema, req.query);
  const span = daysBetween(from, to);
  if (span < 0) throw new ApiError(400, 'VALIDATION_ERROR', 'from must not be after to');
  if (span > 13) throw new ApiError(400, 'VALIDATION_ERROR', 'The range can be 14 days at most');
  const me = req.user.id;

  const [shiftRows] = await pool.query('SELECT shift_code, direction, campus_time FROM shifts');
  const campusTime = Object.fromEntries(shiftRows.map((s) => [s.shift_code, hhmm(s.campus_time)]));
  const shiftOf = Object.fromEntries(
    shiftRows.map((s) => [s.shift_code, { shiftCode: s.shift_code, direction: s.direction, campusTime: hhmm(s.campus_time) }])
  );
  const now = new Date();

  const [terms] = await pool.query('SELECT term_id, start_date, end_date FROM terms WHERE start_date <= ? AND end_date >= ?', [to, from]);
  const [schedule] = await pool.query('SELECT * FROM student_schedule WHERE student_id = ?', [me]);
  const [exceptions] = await pool.query(
    "SELECT * FROM ride_exceptions WHERE student_id = ? AND ride_date BETWEEN ? AND ? AND status = 'applied'",
    [me, from, to]
  );
  const [published] = await pool.query(
    "SELECT plan_id, plan_date, shift_code FROM plans WHERE plan_date BETWEEN ? AND ? AND status = 'published'",
    [from, to]
  );
  const [placeRows] = await pool.query(
    'SELECT * FROM ride_places WHERE student_id = ? AND ride_date BETWEEN ? AND ?',
    [me, from, to]
  );
  const [myStops] = await pool.query(
    `SELECT s.plan_id, s.stop_order, s.planned_time, s.status, s.trip_id, t.status AS trip_status, t.delay_min,
            c.user_id AS captain_id, c.full_name AS captain_name, c.phone AS captain_phone, v.plate_number
     FROM trip_stops s JOIN trips t ON t.trip_id = s.trip_id
     JOIN plans p ON p.plan_id = s.plan_id
     JOIN users c ON c.user_id = t.captain_id
     LEFT JOIN vans v ON v.captain_id = t.captain_id
     WHERE s.student_id = ? AND s.status <> 'cancelled' AND p.status = 'published' AND p.plan_date BETWEEN ? AND ?`,
    [me, from, to]
  );
  // Stop order shown to the student counts only stops that still ride; stopsBefore is how
  // many stops before theirs the van has still to make (live progress).
  const orderOf = {};
  const beforeOf = {};
  for (const s of myStops) {
    const [[r]] = await pool.query(
      `SELECT SUM(status <> 'cancelled') AS n, SUM(status = 'pending' AND stop_order < ?) AS waiting
       FROM trip_stops WHERE trip_id = ? AND stop_order <= ?`,
      [s.stop_order, s.trip_id, s.stop_order]
    );
    orderOf[s.plan_id] = Number(r.n);
    beforeOf[s.plan_id] = Number(r.waiting);
  }

  const rides = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const weekday = weekdayOf(date);
    if (weekday > 5) continue;
    const term = terms.find((t) => t.start_date <= date && t.end_date >= date);
    const day = term && schedule.find((s) => s.term_id === term.term_id && s.weekday === weekday);

    for (const direction of ['pickup', 'dropoff']) {
      const base = day ? day[direction === 'pickup' ? 'pickup_shift_code' : 'dropoff_shift_code'] : null;
      const ex = exceptions.find((e) => e.ride_date === date && e.direction === direction);
      const cancelled = ex && ex.exception_type === 'cancel';
      const shiftCode = ex && !cancelled ? ex.new_shift_code : base;
      if (!shiftCode) continue; // no ride that day in that direction

      let state = 'scheduled';
      let assignment = null;
      if (cancelled) {
        state = 'cancelled';
      } else {
        const plan = published.find((p) => p.plan_date === date && p.shift_code === shiftCode);
        const stop = plan && myStops.find((s) => s.plan_id === plan.plan_id);
        if (stop) {
          state = 'assigned';
          assignment = {
            captain: { id: stop.captain_id, fullName: stop.captain_name, phone: stop.captain_phone },
            van: { plate: stop.plate_number },
            stopOrder: orderOf[stop.plan_id],
            plannedTime: hhmm(stop.planned_time),
            stopStatus: stop.status,
            tripStatus: stop.trip_status, // planned | in_progress | completed
            stopsBefore: beforeOf[stop.plan_id], // stops the van still makes before this one
            delayMin: stop.delay_min, // "running late" from the captain, 0 if on time
          };
        } else if (plan) {
          state = 'unplaced';
        }
      }

      // Changes close some hours before the shift; after that only a late cancel.
      const w = changes.windowOf(date, shiftOf[shiftCode], now);
      rides.push({
        date,
        direction,
        shiftCode,
        campusTime: campusTime[shiftCode],
        changeDeadline: localStamp(w.deadline),
        changesOpen: w.open,
        passed: w.passed,
        state,
        // A one-off pickup / drop-off place for this ride, or null (home).
        place: (() => {
          const p = placeRows.find((x) => x.ride_date === date && x.direction === direction);
          return p ? { lat: p.lat, lng: p.lng, mapsUrl: p.maps_url, addressNote: p.address_note } : null;
        })(),
        exception: ex
          ? { exceptionId: ex.exception_id, type: ex.exception_type, newShiftCode: ex.new_shift_code, status: ex.status }
          : null,
        assignment,
      });
    }
  }
  res.json(rides);
});

// ---------- Ride changes ----------

const exceptionSchema = z.object({
  rideDate: z.string().refine(isValidDate, 'rideDate must be a date YYYY-MM-DD'),
  direction: z.enum(['pickup', 'dropoff']),
  exceptionType: z.enum(['cancel', 'change_shift', 'add']),
  newShiftCode: z.string().trim().toUpperCase().nullish(),
});

// A ride change is checked before it is saved:
//   - changes close 12 h before a pickup and 5 h before a drop-off (Settings page);
//     after that a student can only cancel ("late cancel": the captain is told to skip
//     the stop, nothing is re-planned)
//   - another shift or an extra ride must fit: no van may go over its ride time limit.
//     If it does not fit, the change is rejected and the student is told why.
// Accepted changes are told to the student and the head, and to the captain once the
// plan is published.
const { Rejected } = changes;

exports.createRideException = asyncHandler(async (req, res) => {
  const body = parse(exceptionSchema, req.body);
  const { rideDate, direction, exceptionType } = body;
  const newShiftCode = body.newShiftCode || null;
  const day = formatDay(rideDate);
  const dir = direction === 'pickup' ? 'pickup' : 'drop-off'; // for messages

  if (rideDate < today()) throw new ApiError(400, 'DATE_IN_PAST', 'That date has already passed');
  if (weekdayOf(rideDate) > 5) throw new ApiError(400, 'SHIFT_NOT_RUNNING', 'There are no rides at the weekend');
  if (exceptionType === 'cancel' && newShiftCode) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'A cancellation must not have newShiftCode');
  }
  let toShift = null;
  if (exceptionType !== 'cancel') {
    if (!newShiftCode) throw new ApiError(400, 'VALIDATION_ERROR', 'newShiftCode is required');
    toShift = await getShift(pool, newShiftCode);
    if (!toShift || toShift.direction !== direction) {
      throw new ApiError(400, 'VALIDATION_ERROR', `Shift ${newShiftCode} is not a ${direction} shift`);
    }
    if (!runsOn(toShift, rideDate)) {
      throw new ApiError(400, 'SHIFT_NOT_RUNNING', `Shift ${newShiftCode} does not run on ${day}`);
    }
    const w = changes.windowOf(rideDate, toShift);
    if (!w.open) {
      throw new ApiError(409, 'CHANGES_CLOSED',
        `Changes to shift ${newShiftCode} on ${day} closed at ${formatMoment(w.deadline)}.`);
    }
  }

  const student = {
    id: req.user.id,
    fullName: req.user.row.full_name,
    lat: req.user.row.home_lat === null ? null : Number(req.user.row.home_lat),
    lng: req.user.row.home_lng === null ? null : Number(req.user.row.home_lng),
  };

  let outcome;
  try {
    outcome = await pool.transaction(async (conn) => {
      // Where the van would stop: a one-off place set for this ride, or home.
      Object.assign(student, await pointFor(conn, student.id, rideDate, direction));
      const before = await rideOf(conn, student.id, rideDate, direction);
      // cancel needs a ride to cancel. change_shift needs a ride on the timetable that
      // day (it also re-books a cancelled ride: "Book this ride again" in the app).
      const hasRide = exceptionType === 'cancel' ? before.shiftCode : before.baseShift || before.exception;
      if (exceptionType !== 'add' && !hasRide) {
        throw new ApiError(400, 'VALIDATION_ERROR', `You have no ${dir} on ${day} to change`);
      }

      let late = false;
      if (before.shiftCode) {
        const current = await getShift(conn, before.shiftCode);
        const w = changes.windowOf(rideDate, current);
        if (w.passed) throw new ApiError(409, 'SHIFT_PASSED', `Your ${dir} on ${day} has already happened`);
        if (!w.open) {
          if (exceptionType !== 'cancel') {
            throw new ApiError(409, 'CHANGES_CLOSED',
              `Changes to your ${dir} on ${day} closed at ${formatMoment(w.deadline)}. If you can't make it, you can still cancel it.`);
          }
          late = true;
        }
        // Too late once the van for the current ride has set off.
        const [[started]] = await conn.query(
          `SELECT t.status FROM trip_stops s JOIN trips t ON t.trip_id = s.trip_id JOIN plans p ON p.plan_id = s.plan_id
           WHERE s.student_id = ? AND p.plan_date = ? AND p.shift_code = ? AND s.status <> 'cancelled'
             AND t.status <> 'planned'`,
          [student.id, rideDate, before.shiftCode]
        );
        if (started) throw new ApiError(409, 'CONFLICT', 'Your van has already set off for this ride');
      }

      // Does the new ride fit without any van going over its limit?
      let check = {};
      if (toShift && toShift.shiftCode !== before.shiftCode) {
        check = await changes.checkRide(conn, student, rideDate, toShift.shiftCode);
        if (!check.ok) throw new Rejected(check.reason);
      }

      // A new request for the same date and direction replaces the old one.
      await conn.query(
        `INSERT INTO ride_exceptions (student_id, ride_date, direction, exception_type, new_shift_code, status)
         VALUES (?, ?, ?, ?, ?, 'applied')
         ON DUPLICATE KEY UPDATE exception_type = VALUES(exception_type), new_shift_code = VALUES(new_shift_code),
           status = 'applied', created_at = CURRENT_TIMESTAMP, decided_by = NULL`,
        [student.id, rideDate, direction, exceptionType, newShiftCode]
      );
      const [[row]] = await conn.query(
        'SELECT * FROM ride_exceptions WHERE student_id = ? AND ride_date = ? AND direction = ?',
        [student.id, rideDate, direction]
      );

      const seat = await plans.applyRideChange(
        conn, student, rideDate, before.shiftCode, toShift ? toShift.shiftCode : null, check
      );

      const where = seat ? ` Van ${seat.plate}${seat.time ? `, ${seat.time}` : ''}.` : '';
      const studentText = {
        cancel: late
          ? `Your late cancellation of the ${dir} on ${day} was sent to your captain.`
          : `Your cancellation of the ${dir} on ${day} was applied.`,
        change_shift: `Your ${dir} on ${day} was moved to shift ${newShiftCode}.${where}`,
        add: `Your extra ${dir} on ${day} (shift ${newShiftCode}) was added.${where}`,
      }[exceptionType];
      const headText = {
        cancel: `${student.fullName} cancelled their ${dir} on ${day} (shift ${before.shiftCode})${late ? ' at short notice' : ''}.`,
        change_shift: `${student.fullName} moved their ${dir} on ${day} ${before.shiftCode ? `from shift ${before.shiftCode} ` : ''}to shift ${newShiftCode}.`,
        add: `${student.fullName} added a ${dir} on ${day} (shift ${newShiftCode}).`,
      }[exceptionType];
      await notify(conn, [student.id], studentText);
      await notify(conn, await headIds(conn), headText);
      await audit(conn, student.id, 'ride_exception.saved', 'ride_exception', row.exception_id, {
        rideDate, direction, exceptionType, newShiftCode, late,
      });
      return row;
    });
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    // Not saved. Tell the student in the inbox too, so they have a record of it.
    const text = `Your request for shift ${newShiftCode} on ${day} (${dir}) was not accepted. ${err.message}`;
    await notify(pool, [student.id], text);
    await audit(pool, student.id, 'ride_exception.rejected', 'ride_exception', null, {
      rideDate, direction, exceptionType, newShiftCode, reason: err.message,
    });
    throw new ApiError(409, 'CHANGE_NOT_POSSIBLE', err.message);
  }

  res.status(201).json({
    exception: {
      exceptionId: outcome.exception_id,
      rideDate: outcome.ride_date,
      direction: outcome.direction,
      exceptionType: outcome.exception_type,
      newShiftCode: outcome.new_shift_code,
      status: outcome.status,
    },
  });
});

// ---------- One-off pickup / drop-off place ----------

const placeSchema = z.object({
  rideDate: z.string().refine(isValidDate, 'rideDate must be a date YYYY-MM-DD'),
  direction: z.enum(['pickup', 'dropoff']),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  mapsUrl: z.string().trim().max(500).url().nullish(),
  addressNote: z.string().trim().min(3, 'Add a note so the captain can find the place').max(255),
});
const placeKey = z.object({
  rideDate: z.string().refine(isValidDate, 'rideDate must be a date YYYY-MM-DD'),
  direction: z.enum(['pickup', 'dropoff']),
});

// Runs a place change; a change that does not fit is not saved, and the student is told.
async function placeChange(req, res, place) {
  const { rideDate, direction } = place ? parse(placeSchema, req.body) : parse(placeKey, req.query);
  const value = place ? parse(placeSchema, req.body) : null;
  try {
    const out = await pool.transaction((conn) => places.setRidePlace(conn, req.user.id, rideDate, direction, value));
    await audit(pool, req.user.id, place ? 'ride_place.set' : 'ride_place.cleared', 'ride_place', null, { rideDate, direction });
    res.json({ ok: true, shiftCode: out.shiftCode });
  } catch (err) {
    if (!(err instanceof Rejected)) throw err;
    await notify(pool, [req.user.id], `Your request for another ${direction === 'pickup' ? 'pickup' : 'drop-off'} place on ${formatDay(rideDate)} was not accepted. ${err.message}`);
    throw new ApiError(409, 'CHANGE_NOT_POSSIBLE', err.message);
  }
}

exports.setRidePlace = asyncHandler((req, res) => placeChange(req, res, true));
exports.clearRidePlace = asyncHandler((req, res) => placeChange(req, res, false));
