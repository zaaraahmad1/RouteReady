// "Needs attention": everything waiting for the head, in one list, most urgent first.
const plans = require('./plans');
const changes = require('./changes');
const fleet = require('./fleet');
const { getShift } = require('./riders');
const { today, addDays, formatDay, formatMoment, shiftHasPassed } = require('../utils/time');

async function list(conn) {
  const now = new Date();
  const items = [];
  const from = today();

  // Drafts whose change deadline is within a day (or past): the head must publish.
  const [drafts] = await conn.query(
    "SELECT plan_id, plan_date, shift_code, status FROM plans WHERE plan_date BETWEEN ? AND ? ORDER BY plan_date, shift_code",
    [from, addDays(from, 3)]
  );
  const toPublish = {}; // date -> [{ code, deadline }]
  for (const p of drafts) {
    const shift = await getShift(conn, p.shift_code);
    if (shiftHasPassed(p.plan_date, shift.campusTime, now)) continue;
    const link = { path: '/head', date: p.plan_date, shift: p.shift_code };
    if (p.status === 'draft') {
      const deadline = changes.deadlineOf(p.plan_date, shift);
      if (deadline - now < 24 * 3600000) (toPublish[p.plan_date] ||= []).push({ code: p.shift_code, deadline });
    }
    const view = await plans.planView(conn, p.plan_id);
    const unplaced = view.unplaced.length;
    if (unplaced && p.plan_date <= addDays(from, 1)) {
      items.push({
        kind: 'unplaced',
        tone: 'warning',
        text: `${unplaced} ${unplaced === 1 ? 'student has' : 'students have'} no van on shift ${p.shift_code}, ${formatDay(p.plan_date)}.`,
        link,
      });
    }
  }

  // One line per day: the drafts to publish, and the first deadline.
  for (const [date, list] of Object.entries(toPublish)) {
    list.sort((a, b) => a.deadline - b.deadline);
    const first = list[0];
    const late = list.filter((x) => x.deadline <= now);
    const codes = list.map((x) => x.code).join(', ');
    items.push({
      kind: 'publish',
      tone: late.length ? 'danger' : 'warning',
      text: late.length
        ? `${formatDay(date)}: ride changes have closed for shift ${late.map((x) => x.code).join(', ')}, still a draft. Publish now.`
        : `${formatDay(date)}: ${list.length === 1 ? `shift ${codes} is` : `shifts ${codes} are`} still in draft. Publish before ${formatMoment(first.deadline)}${list.length > 1 ? ' (the first deadline)' : ''}.`,
      link: { path: '/head', date, shift: (late[0] || first).code },
    });
  }

  const [[{ n: requests }]] = await conn.query("SELECT COUNT(*) AS n FROM location_requests WHERE status = 'pending'");
  if (requests) {
    items.push({ kind: 'location_requests', tone: 'info', text: `${requests} home location ${requests === 1 ? 'request is' : 'requests are'} waiting for you.`, link: { path: '/head/people' } });
  }

  const [[{ n: docs }]] = await conn.query("SELECT COUNT(*) AS n FROM captain_documents WHERE verification_status = 'pending'");
  if (docs) {
    items.push({ kind: 'documents', tone: 'info', text: `${docs} captain${docs === 1 ? "'s documents need" : "s' documents need"} checking.`, link: { path: '/head/documents' } });
  }

  const [licences] = await conn.query(
    `SELECT u.full_name, d.licence_expiry FROM captain_documents d JOIN users u ON u.user_id = d.captain_id
     JOIN vans v ON v.captain_id = u.user_id AND v.is_active
     WHERE u.is_active AND d.verification_status = 'verified' AND d.licence_expiry <= ? ORDER BY d.licence_expiry`,
    [addDays(from, 14)]
  );
  for (const l of licences) {
    const expired = l.licence_expiry < from;
    items.push({
      kind: 'licence',
      tone: expired ? 'danger' : 'warning',
      text: expired
        ? `${l.full_name}'s licence has expired, so they get no trips.`
        : `${l.full_name}'s licence expires on ${formatDay(l.licence_expiry)}.`,
      link: { path: '/head/people' },
    });
  }

  const [noShows] = await conn.query(
    `SELECT u.full_name, COUNT(*) AS n FROM trip_stops s JOIN plans p ON p.plan_id = s.plan_id
     JOIN users u ON u.user_id = s.student_id
     WHERE s.status = 'no_show' AND DATE_FORMAT(p.plan_date, '%Y-%m') = ?
     GROUP BY u.user_id, u.full_name HAVING n >= 3`,
    [from.slice(0, 7)]
  );
  for (const r of noShows) {
    items.push({ kind: 'no_shows', tone: 'warning', text: `${r.full_name} has missed the van ${r.n} times this month.`, link: { path: '/head/people' } });
  }

  const report = await fleet.report(conn, from, 5);
  const short = report.days.filter((d) => d.pickup.short || d.dropoff.short);
  if (short.length) {
    items.push({
      kind: 'vans_short',
      tone: 'danger',
      text: `Not enough captains on ${short.map((d) => formatDay(d.date)).join(', ')}.`,
      link: { path: '/head/vans' },
    });
  }

  const order = { danger: 0, warning: 1, info: 2 };
  return items.sort((a, b) => order[a.tone] - order[b.tone]);
}

module.exports = { list };
