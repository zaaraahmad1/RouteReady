const { z } = require('zod');
const pool = require('../db');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const parse = require('../utils/validate');
const { today, isValidDate, hhmm, formatDay } = require('../utils/time');
const { notify, headIds } = require('../utils/record');
const { getCampus } = require('../services/plans');

// GET /me/trips?date=  The captain's trips in published plans for one day.
exports.getTrips = asyncHandler(async (req, res) => {
  const { date } = parse(
    z.object({ date: z.string().refine(isValidDate, 'date must be a date YYYY-MM-DD').optional() }),
    req.query
  );
  const day = date || today();

  const [trips] = await pool.query(
    `SELECT t.trip_id, t.plan_id, t.status, t.start_time, t.delay_min, p.plan_date, p.shift_code,
            s.direction, s.campus_time, v.plate_number
     FROM trips t JOIN plans p ON p.plan_id = t.plan_id
     JOIN shifts s ON s.shift_code = p.shift_code
     LEFT JOIN vans v ON v.captain_id = t.captain_id
     WHERE t.captain_id = ? AND p.plan_date = ? AND p.status = 'published'
     ORDER BY t.start_time`,
    [req.user.id, day]
  );
  if (!trips.length) return res.json([]);
  const campus = await getCampus(pool);

  const [stops] = await pool.query(
    `SELECT st.stop_id, st.trip_id, st.planned_time, st.status,
            u.user_id, u.full_name, u.phone, st.stop_lat, st.stop_lng, st.stop_note, st.is_one_off
     FROM trip_stops st JOIN users u ON u.user_id = st.student_id
     WHERE st.trip_id IN (?)
     ORDER BY st.trip_id, st.stop_order`,
    [trips.map((t) => t.trip_id)]
  );

  res.json(
    trips.map((t) => ({
      tripId: t.trip_id,
      planId: t.plan_id,
      date: t.plan_date,
      shiftCode: t.shift_code,
      direction: t.direction,
      status: t.status,
      startTime: hhmm(t.start_time),
      campusTime: hhmm(t.campus_time),
      delayMin: t.delay_min, // "running late" minutes the captain reported, 0 if on time
      campus,
      van: { plate: t.plate_number },
      // Students who cancelled after the plan was published: shown so the captain
      // knows to skip them, but they are not stops any more.
      cancelledStops: stops
        .filter((s) => s.trip_id === t.trip_id && s.status === 'cancelled')
        .map((s) => ({ plannedTime: hhmm(s.planned_time), student: { id: s.user_id, fullName: s.full_name } })),
      stops: stops
        .filter((s) => s.trip_id === t.trip_id && s.status !== 'cancelled')
        .map((s, i) => ({
          stopId: s.stop_id,
          order: i + 1,
          plannedTime: hhmm(s.planned_time),
          status: s.status,
          student: {
            id: s.user_id,
            fullName: s.full_name,
            phone: s.phone,
            lat: s.stop_lat,
            lng: s.stop_lng,
            addressNote: s.stop_note,
          },
          // true when the student asked to be collected or dropped elsewhere this time
          oneOffPlace: Boolean(s.is_one_off),
        })),
    }))
  );
});

// A trip of this captain in a published plan, or 404 (also for other captains' trips,
// so ids of other people's trips cannot be probed).
async function ownTrip(tripId, captainId) {
  const [[t]] = await pool.query(
    `SELECT t.* FROM trips t JOIN plans p ON p.plan_id = t.plan_id
     WHERE t.trip_id = ? AND t.captain_id = ? AND p.status = 'published'`,
    [tripId, captainId]
  );
  if (!t) throw new ApiError(404, 'NOT_FOUND', 'Trip not found');
  return t;
}

exports.setStopStatus = asyncHandler(async (req, res) => {
  const { stopId } = parse(z.object({ stopId: z.coerce.number().int().positive() }), req.params);
  const { status } = parse(z.object({ status: z.enum(['picked_up', 'no_show', 'pending']) }), req.body);

  const [[stop]] = await pool.query('SELECT * FROM trip_stops WHERE stop_id = ?', [stopId]);
  if (!stop) throw new ApiError(404, 'NOT_FOUND', 'Stop not found');
  const trip = await ownTrip(stop.trip_id, req.user.id);
  if (stop.status === 'cancelled') throw new ApiError(409, 'CONFLICT', 'This student cancelled the ride');
  if (trip.status === 'completed') throw new ApiError(409, 'CONFLICT', 'This trip is already completed');

  await pool.query('UPDATE trip_stops SET status = ?, status_updated_at = CURRENT_TIMESTAMP WHERE stop_id = ?', [
    status, stopId,
  ]);

  // The third no-show of a month is flagged to the head (once, on the third).
  if (status === 'no_show' && stop.status !== 'no_show') {
    const [[{ month }]] = await pool.query("SELECT DATE_FORMAT(plan_date, '%Y-%m') AS month FROM plans WHERE plan_id = ?", [stop.plan_id]);
    const [[{ n }]] = await pool.query(
      `SELECT COUNT(*) AS n FROM trip_stops s JOIN plans p ON p.plan_id = s.plan_id
       WHERE s.student_id = ? AND s.status = 'no_show' AND DATE_FORMAT(p.plan_date, '%Y-%m') = ?`,
      [stop.student_id, month]
    );
    if (n === 3) {
      const [[u]] = await pool.query('SELECT full_name FROM users WHERE user_id = ?', [stop.student_id]);
      await notify(pool, await headIds(pool), `${u.full_name} has missed the van 3 times this month.`);
    }
  }
  res.json({ stopId, status });
});

// "Running late": the captain reports a delay; every student still waiting on the trip
// is told (0 = back on time).
exports.setTripDelay = asyncHandler(async (req, res) => {
  const { tripId } = parse(z.object({ tripId: z.coerce.number().int().positive() }), req.params);
  const { minutes } = parse(z.object({ minutes: z.number().int().min(0).max(120) }), req.body);
  const trip = await ownTrip(tripId, req.user.id);
  if (trip.status === 'completed') throw new ApiError(409, 'CONFLICT', 'This trip is already completed');

  await pool.query('UPDATE trips SET delay_min = ? WHERE trip_id = ?', [minutes, tripId]);
  const [waiting] = await pool.query("SELECT student_id FROM trip_stops WHERE trip_id = ? AND status = 'pending'", [tripId]);
  const [[p]] = await pool.query('SELECT shift_code, plan_date FROM plans WHERE plan_id = ?', [trip.plan_id]);
  const text = minutes
    ? `Your van (shift ${p.shift_code}, ${formatDay(p.plan_date)}) is running about ${minutes} minutes late.`
    : `Your van (shift ${p.shift_code}, ${formatDay(p.plan_date)}) is back on time.`;
  await notify(pool, waiting.map((w) => w.student_id), text, trip.plan_id);
  res.json({ tripId, delayMin: minutes, told: waiting.length });
});

// planned -> in_progress -> completed
const NEXT = { in_progress: ['planned'], completed: ['planned', 'in_progress'] };

exports.setTripStatus = asyncHandler(async (req, res) => {
  const { tripId } = parse(z.object({ tripId: z.coerce.number().int().positive() }), req.params);
  const { status } = parse(z.object({ status: z.enum(['in_progress', 'completed']) }), req.body);

  const trip = await ownTrip(tripId, req.user.id);
  if (trip.status !== status) {
    if (!NEXT[status].includes(trip.status)) {
      throw new ApiError(409, 'CONFLICT', `A ${trip.status.replace('_', ' ')} trip cannot become ${status.replace('_', ' ')}`);
    }
    await pool.query('UPDATE trips SET status = ? WHERE trip_id = ?', [status, tripId]);
  }
  res.json({ tripId, status });
});
