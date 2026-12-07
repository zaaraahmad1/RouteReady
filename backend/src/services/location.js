// Moving someone's home location. Only the first location (at first login) is set by the
// person; after that a change is a request the head approves (location_requests).
// Approving a student's request moves their planned stops to the new point, but only if
// every van they are already on can still fit them within its ride limit.
const settings = require('./settings');
const changes = require('./changes');
const plans = require('./plans');
const { getShift } = require('./riders');
const { today, shiftHasPassed, formatDay, toMinutes } = require('../utils/time');
const { notify } = require('../utils/record');

// Upcoming plans (not yet happened) where the student has a seat at their home point
// (rides with a one-off place keep that place).
async function upcomingSeats(conn, studentId) {
  const [rows] = await conn.query(
    `SELECT s.stop_id, s.trip_id, p.plan_id, p.plan_date, p.shift_code, p.status
     FROM trip_stops s JOIN plans p ON p.plan_id = s.plan_id
     WHERE s.student_id = ? AND s.status <> 'cancelled' AND NOT s.is_one_off AND p.plan_date >= ?
     ORDER BY p.plan_date, p.shift_code`,
    [studentId, today()]
  );
  const out = [];
  for (const r of rows) {
    const shift = await getShift(conn, r.shift_code);
    if (!shiftHasPassed(r.plan_date, shift.campusTime)) out.push({ ...r, shift });
  }
  return out;
}

// Can every upcoming seat take the student at `point`? { ok, reason, moves }
//   student: { id, lat, lng, note, oneOff }
async function check(conn, student, seats) {
  const moves = [];
  for (const seat of seats) {
    const plan = { plan_id: seat.plan_id, status: seat.status };
    const to = await changes.seatIn(conn, plan, seat.shift, student);
    if (!to) {
      const limit = settings.get().max_ride_min;
      return {
        ok: false,
        reason: `From that place, no van on shift ${seat.shift_code} on ${formatDay(seat.plan_date)} can fit the student within the ride time limit (${limit} minutes).`,
      };
    }
    moves.push({ seat, to });
  }
  return { ok: true, moves };
}

// Moves planned stops to the student's new point. Published plans tell the captains and
// the students whose times change; the student is told their new time.
//   why: "home" or "one-off" (for the messages)
async function moveSeats(conn, student, moves, why) {
  for (const { seat, to } of moves) {
    const day = formatDay(seat.plan_date);
    await conn.query('DELETE FROM trip_stops WHERE stop_id = ?', [seat.stop_id]);
    await plans.retimeTrip(conn, seat.trip_id);
    const timeChanges = await plans.insertIntoTrip(conn, to.tripId, student);
    if (seat.status !== 'published') continue;
    const mine = timeChanges.find((c) => c.studentId === student.id);
    const verb = seat.shift.direction === 'pickup' ? 'pickup' : 'drop-off';
    await notify(conn, [student.id],
      `Your ${verb} on ${day} (shift ${seat.shift_code}): van ${to.info.plate_number}, ${mine ? mine.after : ''}.`,
      seat.plan_id);
    const [[oldTrip]] = await conn.query('SELECT captain_id FROM trips WHERE trip_id = ?', [seat.trip_id]);
    const where = why === 'home' ? 'has a new home location' : `has a different ${verb} place that day`;
    await notify(conn, [oldTrip.captain_id, to.info.captain_id],
      `${student.fullName} ${where}. Your shift ${seat.shift_code} stops on ${day} were updated.`, seat.plan_id);
    for (const c of timeChanges) {
      if (c.studentId === student.id || Math.abs(toMinutes(c.after) - toMinutes(c.before)) < 3) continue;
      await notify(conn, [c.studentId],
        `Your ${verb} time for ${day} (shift ${seat.shift_code}) changed to ${c.after}.`, seat.plan_id);
    }
  }
}

module.exports = { upcomingSeats, check, moveSeats };
