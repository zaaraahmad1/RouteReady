// Rules the head can change on the Settings page. Stored in app_settings (key -> text);
// any rule not saved yet uses its default here. Kept in memory so the planning code can
// read them without a database call, and reloaded whenever the head saves.

const DEFAULTS = {
  max_ride_min: 75, // longest ride: first pickup to class time, or class time to the last drop-off
  max_ride_far_min: 90, // longest ride when the van has a student from a far area
  pickup_cutoff_hours: 12, // students can change a pickup until this long before the shift
  dropoff_cutoff_hours: 5, // ... and a drop-off until this long before the shift
  one_off_places_per_month: 2, // rides a student may take from/to another place, per calendar month
  auto_draft_time: '12:00', // daily time when drafts for the next working day are built
};

// What each rule may be set to (checked when the head saves).
const LIMITS = {
  max_ride_min: [30, 180],
  max_ride_far_min: [30, 240],
  pickup_cutoff_hours: [1, 48],
  dropoff_cutoff_hours: [1, 24],
  one_off_places_per_month: [0, 10],
};

let current = { ...DEFAULTS };

async function load(conn) {
  const [rows] = await conn.query('SELECT setting_key, setting_value FROM app_settings');
  const next = { ...DEFAULTS };
  for (const { setting_key: key, setting_value: value } of rows) {
    if (!(key in DEFAULTS)) continue;
    next[key] = typeof DEFAULTS[key] === 'number' ? Number(value) : value;
  }
  current = next;
  return current;
}

const get = () => current;

// The contract's camelCase shape.
const view = (s = current) => ({
  maxRideMin: s.max_ride_min,
  maxRideFarMin: s.max_ride_far_min,
  pickupCutoffHours: s.pickup_cutoff_hours,
  dropoffCutoffHours: s.dropoff_cutoff_hours,
  oneOffPlacesPerMonth: s.one_off_places_per_month,
  autoDraftTime: s.auto_draft_time,
});

const KEY_OF = {
  maxRideMin: 'max_ride_min',
  maxRideFarMin: 'max_ride_far_min',
  pickupCutoffHours: 'pickup_cutoff_hours',
  dropoffCutoffHours: 'dropoff_cutoff_hours',
  oneOffPlacesPerMonth: 'one_off_places_per_month',
  autoDraftTime: 'auto_draft_time',
};

async function save(conn, changes, userId) {
  for (const [field, value] of Object.entries(changes)) {
    await conn.query(
      `INSERT INTO app_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
      [KEY_OF[field], String(value), userId]
    );
  }
  return load(conn);
}

module.exports = { DEFAULTS, LIMITS, load, get, view, save };
