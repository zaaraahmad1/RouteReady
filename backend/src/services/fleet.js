// "Vans needed": for each working day, how many vans every shift needs for its students,
// and whether there are enough captains. A van does one pickup shift and one drop-off
// shift a day, so a day needs (sum of its pickup shifts' vans) captains for pickups and
// (sum of its drop-off shifts' vans) for drop-offs.
const { addDays, weekdayOf } = require('../utils/time');
const routing = require('./routing');
const { ridersFor } = require('./riders');
const plans = require('./plans');

// Seats in a typical van: the most common capacity among active vans (7 if none yet).
async function typicalCapacity(conn) {
  const [rows] = await conn.query(
    'SELECT capacity, COUNT(*) AS n FROM vans WHERE is_active GROUP BY capacity ORDER BY n DESC, capacity DESC LIMIT 1'
  );
  return rows[0] ? rows[0].capacity : 7;
}

async function dayReport(conn, date, campus, capacity) {
  const shifts = await plans.shiftsOn(conn, date);
  const [dayPlans] = await conn.query('SELECT plan_id FROM plans WHERE plan_date = ?', [date]);
  const ignore = dayPlans.map((p) => p.plan_id); // availability, whatever is planned already

  const rows = [];
  const directions = {};
  for (const shift of shifts) {
    const riders = await ridersFor(conn, date, shift);
    const needed = routing.vansNeeded(riders, shift, campus, capacity);
    rows.push({
      shiftCode: shift.shiftCode,
      direction: shift.direction,
      campusTime: shift.campusTime,
      riders: riders.length,
      noLocation: riders.filter((r) => r.lat === null).length,
      vansNeeded: needed,
    });
    const d = (directions[shift.direction] ||= { vansNeeded: 0, captains: new Set() });
    d.vansNeeded += needed;
    for (const c of await plans.eligibleCaptains(conn, date, shift.shiftCode, ignore)) d.captains.add(c.id);
  }
  const summary = (dir) => {
    const d = directions[dir] || { vansNeeded: 0, captains: new Set() };
    return {
      vansNeeded: d.vansNeeded,
      captainsAvailable: d.captains.size,
      short: Math.max(0, d.vansNeeded - d.captains.size),
    };
  };
  return { date, shifts: rows, pickup: summary('pickup'), dropoff: summary('dropoff') };
}

// The next `days` working days from `from` (weekends skipped).
async function report(conn, from, days) {
  const campus = await plans.getCampus(conn);
  const capacity = await typicalCapacity(conn);
  const out = [];
  for (let date = from; out.length < days; date = addDays(date, 1)) {
    if (weekdayOf(date) > 5) continue;
    out.push(await dayReport(conn, date, campus, capacity));
  }
  const most = Math.max(0, ...out.map((d) => Math.max(d.pickup.vansNeeded, d.dropoff.vansNeeded)));
  const [[{ n: activeVans }]] = await conn.query('SELECT COUNT(*) AS n FROM vans WHERE is_active AND captain_id IS NOT NULL');
  return { typicalCapacity: capacity, mostVansNeeded: most, activeVans, days: out };
}

module.exports = { report };
