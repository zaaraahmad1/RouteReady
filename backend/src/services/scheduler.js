// Jobs that run by themselves while the server is up (checked once a minute):
//   - at the "auto draft time" (Settings page), build draft plans for the next working
//     day, for every shift that has no plan yet, and tell the head
//   - 2 hours before ride changes close for a shift, remind the head if its plan is
//     still a draft (students and captains only see published plans)
// Each job is recorded in audit_log, so a restart never repeats it.
const pool = require('../db');
const settings = require('./settings');
const plans = require('./plans');
const changes = require('./changes');
const { getShift } = require('./riders');
const { today, addDays, weekdayOf, formatDay, formatMoment, shiftHasPassed, localStamp } = require('../utils/time');
const { notify, audit, headIds } = require('../utils/record');

const REMINDER_HOURS = 2;

async function done(conn, action, entityId) {
  const [[r]] = await conn.query('SELECT 1 AS x FROM audit_log WHERE action = ? AND entity_id = ? LIMIT 1', [
    action, String(entityId),
  ]);
  return Boolean(r);
}

function nextWorkingDay(date) {
  let d = addDays(date, 1);
  while (weekdayOf(d) > 5) d = addDays(d, 1);
  return d;
}

async function autoDrafts(now) {
  const time = localStamp(now).slice(11);
  if (time < settings.get().auto_draft_time) return;
  const target = nextWorkingDay(today());
  await pool.transaction(async (conn) => {
    if (await done(conn, 'plan.auto_drafts', target)) return;
    const heads = await headIds(conn);
    if (!heads.length) return;
    const written = await plans.generateDay(conn, target, { onlyMissing: true });
    await audit(conn, heads[0], 'plan.auto_drafts', 'plan', target, { plans: written });
    if (written.length) {
      await notify(conn, heads,
        `Draft plans for ${formatDay(target)} are ready. Check them and publish each shift before ride changes close.`);
    }
  });
}

async function publishReminders(now) {
  const [drafts] = await pool.query(
    "SELECT plan_id, plan_date, shift_code FROM plans WHERE status = 'draft' AND plan_date BETWEEN ? AND ?",
    [today(), addDays(today(), 3)]
  );
  for (const p of drafts) {
    const shift = await getShift(pool, p.shift_code);
    if (shiftHasPassed(p.plan_date, shift.campusTime, now)) continue;
    const deadline = changes.deadlineOf(p.plan_date, shift);
    if (now < new Date(deadline.getTime() - REMINDER_HOURS * 3600000)) continue;
    await pool.transaction(async (conn) => {
      if (await done(conn, 'plan.publish_reminder', p.plan_id)) return;
      const heads = await headIds(conn);
      if (!heads.length) return;
      await notify(conn, heads,
        `Shift ${p.shift_code} on ${formatDay(p.plan_date)} is still a draft. Ride changes close ${formatMoment(deadline)}: publish it so students and captains get their times.`,
        p.plan_id);
      await audit(conn, heads[0], 'plan.publish_reminder', 'plan', p.plan_id);
    });
  }
}

async function tick() {
  const now = new Date();
  for (const job of [autoDrafts, publishReminders]) {
    try {
      await job(now);
    } catch (err) {
      console.error(`Scheduled job ${job.name} failed:`, err.message);
    }
  }
}

function start() {
  tick();
  return setInterval(tick, 60 * 1000);
}

module.exports = { start, tick, nextWorkingDay };
