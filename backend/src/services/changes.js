// Checks that a student's change (another shift, an extra ride, a new home location)
// fits the plans without any van going over its ride time limit. Nothing is written
// here: the callers save the change only when the answer is { ok: true }.
const routing = require('./routing');
const settings = require('./settings');
const { getShift, ridersFor } = require('./riders');
const plans = require('./plans');
const { changeDeadline, shiftHasPassed, formatDay } = require('../utils/time');

// ---------- Deadlines ----------

// When students can no longer change a ride on this shift: 12 hours before a pickup and
// 5 hours before a drop-off by default (Settings page).
function deadlineOf(date, shift) {
  const s = settings.get();
  const hours = shift.direction === 'pickup' ? s.pickup_cutoff_hours : s.dropoff_cutoff_hours;
  return changeDeadline(date, shift.campusTime, hours);
}

// { deadline, open (changes allowed), passed (the shift has happened) }
function windowOf(date, shift, now = new Date()) {
  const deadline = deadlineOf(date, shift);
  return { deadline, open: now < deadline, passed: shiftHasPassed(date, shift.campusTime, now) };
}

// ---------- Does a student fit? ----------

// Stops of a trip still riding, in driving order, with home points.
async function tripStops(conn, tripId, exceptStudentId = null) {
  const [rows] = await conn.query(
    `SELECT s.stop_id, s.student_id AS id, s.stop_lat AS lat, s.stop_lng AS lng FROM trip_stops s
     WHERE s.trip_id = ? AND s.status <> 'cancelled' ORDER BY s.stop_order`,
    [tripId]
  );
  return rows.filter((r) => r.id !== exceptStudentId);
}

// The van of an existing plan that can take the student with the smallest detour while
// keeping its ride within the limit: { tripId, info } or null.
async function seatIn(conn, plan, shift, student) {
  const campus = await plans.getCampus(conn);
  const [trips] = await conn.query(
    "SELECT trip_id FROM trips WHERE plan_id = ? AND status = 'planned' ORDER BY trip_id",
    [plan.plan_id]
  );
  let best = null;
  for (const { trip_id: tripId } of trips) {
    const info = await plans.tripInfo(conn, tripId);
    const stops = await tripStops(conn, tripId, student.id);
    if (stops.length >= info.capacity) continue;
    const { index, cost } = routing.bestInsertion(stops, student, shift.direction, campus);
    const next = [...stops];
    next.splice(index, 0, student);
    if (routing.overLimit(next, shift, campus)) continue;
    if (!best || cost < best.cost) best = { tripId, info, cost };
  }
  return best;
}

// Counts used to compare a day's plan with and without a change.
function score(result, shiftsByCode, campus) {
  let overflow = 0;
  let long = 0;
  for (const [code, { groups, overflow: left }] of Object.entries(result)) {
    overflow += left.length;
    const shift = shiftsByCode[code];
    for (const g of groups) {
      if (routing.overLimit(routing.orderStops(g.riders, shift.direction, campus), shift, campus)) long++;
    }
  }
  return { overflow, long };
}

// No plan made yet for the shift: plan the not-yet-planned shifts of that direction and
// day twice, without and with the change. The change fits when the student gets a seat
// on a van within its limit, and nobody else loses a seat or gets an over-long ride.
async function fitsUnplannedDay(conn, date, direction, student, toShift) {
  const campus = await plans.getCampus(conn);
  const open = [];
  for (const s of (await plans.shiftsOn(conn, date)).filter((x) => x.direction === direction)) {
    if (shiftHasPassed(date, s.campusTime)) continue;
    if (!(await plans.findPlan(conn, date, s.shiftCode))) open.push(s);
  }
  const byCode = Object.fromEntries(open.map((s) => [s.shiftCode, s]));
  if (!byCode[toShift]) return true; // nothing to compare against

  const without = (shift, riders) => riders.filter((r) => r.id !== student.id);
  const withChange = (shift, riders) => {
    const others = riders.filter((r) => r.id !== student.id);
    return shift.shiftCode === toShift ? [...others, { id: student.id, lat: student.lat, lng: student.lng }] : others;
  };
  const before = await plans.directionDayInput(conn, date, open, [], without);
  const after = await plans.directionDayInput(conn, date, open, [], withChange);
  const base = score(routing.planDirectionDay(before.input, before.captains, campus), byCode, campus);
  const trial = routing.planDirectionDay(after.input, after.captains, campus);
  const changed = score(trial, byCode, campus);

  const mine = trial[toShift].groups.find((g) => g.riders.some((r) => r.id === student.id));
  if (!mine) return false;
  const shift = byCode[toShift];
  if (routing.overLimit(routing.orderStops(mine.riders, shift.direction, campus), shift, campus)) return false;
  return changed.overflow <= base.overflow && changed.long <= base.long;
}

// Can `student` ride shift `toShift` on `date`? { ok, reason, plan, seat }
//   plan published or draft -> a van with a free seat must stay within its limit
//                              (a draft may instead be rebuilt, if that fits everyone)
//   no plan yet             -> a trial plan of the day must still work
async function checkRide(conn, student, date, toShiftCode) {
  const shift = await getShift(conn, toShiftCode);
  const day = formatDay(date);
  const limit = settings.get().max_ride_min;
  const noRoom = `There is no room on shift ${toShiftCode} on ${day} without a van's ride going over the time limit (${limit} minutes).`;
  if (student.lat == null) {
    return { ok: false, reason: 'Set your home location first, so the van knows where to find you.' };
  }

  const plan = await plans.findPlan(conn, date, toShiftCode);
  if (plan) {
    const seat = await seatIn(conn, plan, shift, student);
    if (seat) return { ok: true, plan, seat };
    if (plan.status === 'published') return { ok: false, reason: noRoom };
    // Draft: would rebuilding this shift (with its own captains) fit everyone?
    const campus = await plans.getCampus(conn);
    const riders = (await ridersFor(conn, date, shift)).filter((r) => r.lat !== null && r.id !== student.id);
    riders.push({ id: student.id, lat: student.lat, lng: student.lng });
    const captains = await plans.eligibleCaptains(conn, date, toShiftCode, [plan.plan_id]);
    const { groups, overflow } = routing.assignToVans(riders, captains, campus, shift);
    const fits =
      !overflow.length &&
      groups.every((g) => !routing.overLimit(routing.orderStops(g.riders, shift.direction, campus), shift, campus));
    return fits ? { ok: true, plan, rebuild: true } : { ok: false, reason: noRoom };
  }

  const fits = await fitsUnplannedDay(conn, date, shift.direction, student, toShiftCode);
  return fits ? { ok: true } : { ok: false, reason: noRoom };
}

// Thrown inside a transaction when a request is turned down (nothing is saved); the
// controller tells the person why.
class Rejected extends Error {}

module.exports = { deadlineOf, windowOf, checkRide, seatIn, tripStops, fitsUnplannedDay, Rejected };
