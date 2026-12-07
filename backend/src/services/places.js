// One-off pickup or drop-off places: for one ride, a student is collected from or taken
// to another address (a friend's or relative's house). Their home stays the same.
// Allowed a few times per calendar month of the ride (Settings page, 2 by default), and
// only if a van can still reach the place within the ride time limit.
const ApiError = require('../utils/ApiError');
const settings = require('./settings');
const changes = require('./changes');
const plans = require('./plans');
const location = require('./location');
const { getShift, rideOf } = require('./riders');
const { formatDay, formatMoment } = require('../utils/time');
const { notify, headIds } = require('../utils/record');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (date) => MONTHS[Number(date.slice(5, 7)) - 1];

// One-off places a student has for rides in the month of `date` (YYYY-MM-DD).
async function usedInMonth(conn, studentId, date, except = null) {
  const [[r]] = await conn.query(
    `SELECT COUNT(*) AS n FROM ride_places
     WHERE student_id = ? AND DATE_FORMAT(ride_date, '%Y-%m') = ?
       AND NOT (ride_date = ? AND direction = ?)`,
    [studentId, date.slice(0, 7), except ? except.date : '1900-01-01', except ? except.direction : '']
  );
  return r.n;
}

// Sets (place) or clears (place = null: back to home) the stop point of one ride.
//   place: { lat, lng, mapsUrl, addressNote }
// Throws ApiError for rule breaks, changes.Rejected when it does not fit a van.
async function setRidePlace(conn, studentId, date, direction, place) {
  const dir = direction === 'pickup' ? 'pickup' : 'drop-off';
  const day = formatDay(date);
  const ride = await rideOf(conn, studentId, date, direction);
  if (!ride.shiftCode) throw new ApiError(400, 'VALIDATION_ERROR', `You have no ${dir} on ${day}`);
  const shift = await getShift(conn, ride.shiftCode);
  const w = changes.windowOf(date, shift);
  if (w.passed) throw new ApiError(409, 'SHIFT_PASSED', `Your ${dir} on ${day} has already happened`);
  if (!w.open) throw new ApiError(409, 'CHANGES_CLOSED', `Changes to your ${dir} on ${day} closed at ${formatMoment(w.deadline)}.`);

  const [[existing]] = await conn.query(
    'SELECT ride_place_id FROM ride_places WHERE student_id = ? AND ride_date = ? AND direction = ?',
    [studentId, date, direction]
  );
  if (place && !existing) {
    const limit = settings.get().one_off_places_per_month;
    if ((await usedInMonth(conn, studentId, date, { date, direction })) >= limit) {
      throw new ApiError(409, 'PLACE_LIMIT',
        `You can use another place for ${limit} rides a month, and you've used them for ${monthName(date)}.`);
    }
  }

  // The point the van would stop at from now on.
  const [[u]] = await conn.query('SELECT full_name, home_lat, home_lng, address_note FROM users WHERE user_id = ?', [studentId]);
  const student = place
    ? { id: studentId, fullName: u.full_name, lat: place.lat, lng: place.lng, note: place.addressNote || null, oneOff: true }
    : { id: studentId, fullName: u.full_name, lat: u.home_lat, lng: u.home_lng, note: u.address_note, oneOff: false };
  if (student.lat == null) throw new ApiError(409, 'CONFLICT', 'Set your home location first');

  // Does it fit?
  const plan = await plans.findPlan(conn, date, ride.shiftCode, { lock: true });
  let moves = [];
  let seatOnly = null;
  if (plan) {
    const [[stop]] = await conn.query(
      "SELECT stop_id, trip_id FROM trip_stops WHERE plan_id = ? AND student_id = ? AND status <> 'cancelled'",
      [plan.plan_id, studentId]
    );
    const to = await changes.seatIn(conn, plan, shift, student);
    if (!to) {
      throw new changes.Rejected(
        `No van on shift ${ride.shiftCode} can reach that place on ${day} within the ride time limit (${settings.get().max_ride_min} minutes).`
      );
    }
    if (stop) {
      moves = [{ seat: { ...stop, plan_id: plan.plan_id, plan_date: date, shift_code: ride.shiftCode, status: plan.status, shift }, to }];
    } else {
      seatOnly = to; // unplaced until now
    }
  } else if (!(await changes.fitsUnplannedDay(conn, date, direction, student, ride.shiftCode))) {
    throw new changes.Rejected(
      `There is no room on shift ${ride.shiftCode} on ${day} to stop at that place within the ride time limit (${settings.get().max_ride_min} minutes).`
    );
  }

  // Save, then move the stop.
  if (place) {
    await conn.query(
      `INSERT INTO ride_places (student_id, ride_date, direction, lat, lng, maps_url, address_note)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE lat = VALUES(lat), lng = VALUES(lng), maps_url = VALUES(maps_url),
         address_note = VALUES(address_note), created_at = CURRENT_TIMESTAMP`,
      [studentId, date, direction, place.lat, place.lng, place.mapsUrl || null, place.addressNote || null]
    );
  } else {
    await conn.query('DELETE FROM ride_places WHERE student_id = ? AND ride_date = ? AND direction = ?', [studentId, date, direction]);
  }
  await location.moveSeats(conn, student, moves, 'one-off');
  if (seatOnly) await plans.insertIntoTrip(conn, seatOnly.tripId, student);

  const where = place ? (place.addressNote ? `“${place.addressNote}”` : 'the place you chose') : 'your home';
  await notify(conn, [studentId], `Your ${dir} on ${day} will be at ${where}.`);
  await notify(conn, await headIds(conn),
    place
      ? `${u.full_name} will be ${direction === 'pickup' ? 'picked up from' : 'dropped at'} another place on ${day} (shift ${ride.shiftCode})${place.addressNote ? `: ${place.addressNote}` : ''}.`
      : `${u.full_name}'s ${dir} on ${day} is back at their home.`);
  return { shiftCode: ride.shiftCode };
}

// { perMonth, used: { "2026-12": 1, "2027-01": 0 } } for this month and the next.
async function quota(conn, studentId, todayDate) {
  const months = [todayDate.slice(0, 7)];
  const [y, m] = todayDate.slice(0, 7).split('-').map(Number);
  months.push(m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`);
  const used = {};
  for (const mo of months) used[mo] = await usedInMonth(conn, studentId, `${mo}-01`);
  return { perMonth: settings.get().one_off_places_per_month, used };
}

module.exports = { setRidePlace, quota };
