/* Date helpers. The contract uses "YYYY-MM-DD" dates and "HH:MM" times, in local time. */

const pad = (n) => String(n).padStart(2, "0");

export const toISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromISO = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};

export const todayISO = () => toISO(new Date());

export const addDays = (iso, n) => {
  const d = fromISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
};

/** 1 = Monday ... 7 = Sunday, matching the contract's weekday numbers. */
export const weekdayOf = (iso) => ((fromISO(iso).getDay() + 6) % 7) + 1;

export const isWeekend = (iso) => weekdayOf(iso) > 5;

/** The same day if it is Mon to Fri, otherwise the next Monday. */
export const nextWeekday = (iso) => {
  let d = iso;
  while (isWeekend(d)) d = addDays(d, 1);
  return d;
};

export const isPast = (iso) => iso < todayISO();

export const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Mon 23 Nov" */
export const formatDay = (iso) =>
  fromISO(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

/** "Monday 23 November", with the year added when it isn't this year ("Friday 25 June 2027") */
export const formatDayLong = (iso) => {
  const d = fromISO(iso);
  const otherYear = d.getFullYear() !== new Date().getFullYear();
  return d.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(otherYear ? { year: "numeric" } : {}),
  }).replace(",", "");
};

/** "Today", "Tomorrow" or "Mon 23 Nov" */
export const formatRelativeDay = (iso) => {
  if (iso === todayISO()) return "Today";
  if (iso === addDays(todayISO(), 1)) return "Tomorrow";
  return formatDay(iso);
};

export const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
export const fromMinutes = (mins) => `${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)}`;

// ---------- Clock times ----------

/** A date and "HH:MM" as a moment in local time. */
export const atTime = (iso, hhmm) => {
  const d = fromISO(iso);
  const [h, m] = hhmm.split(":").map(Number);
  d.setHours(h, m, 0, 0);
  return d;
};

/** True once a shift's campus time on that date has passed. */
export const shiftPassed = (iso, campusTime, now = new Date()) => atTime(iso, campusTime) <= now;

/** "2026-12-07T20:00" (local, from the API) -> Date */
export const fromStamp = (stamp) => {
  const [date, time] = stamp.split("T");
  return atTime(date, time.slice(0, 5));
};

/** "Today, 20:00", "Tomorrow, 03:00" or "Mon 23 Nov, 20:00" */
export const formatMoment = (d) => `${formatRelativeDay(toISO(d))}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
