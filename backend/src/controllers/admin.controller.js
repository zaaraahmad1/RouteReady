// Head-only management: users, vans, captain documents and leaves (docs/API.md section 7).
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const pool = require('../db');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const parse = require('../utils/validate');
const { decrypt } = require('../utils/crypto');
const { today, isValidDate, daysBetween, formatDay, isoTimestamp } = require('../utils/time');
const { notify, audit } = require('../utils/record');
const location = require('../services/location');
const settings = require('../services/settings');
const fleet = require('../services/fleet');
const attentionList = require('../services/attention');

const ROLES = ['student', 'captain', 'head'];
const id = z.coerce.number().int().positive();
const phoneField = z.string().trim().regex(/^\+92\d{10}$/, 'Phone must look like +923001234567');
const passwordField = z.string().min(8, 'Must be at least 8 characters').max(72, 'Must be at most 72 characters');
const rolesField = z.array(z.enum(ROLES)).min(1, 'Give at least one role').transform((r) => [...new Set(r)]);
const emailField = z.string().trim().email().max(150).nullish().transform((v) => v || null);

// MySQL duplicate key -> 409 with a readable message.
function duplicate(err, message) {
  if (err.code === 'ER_DUP_ENTRY') throw new ApiError(409, 'CONFLICT', message);
  throw err;
}

// ---------- Users ----------

// Users in the shape of docs/API.md "adminUsers". ids: limit to these users.
async function loadUsers(conn, { ids = null, role = null, q = null, active = null } = {}) {
  const where = [];
  const args = [];
  if (ids) { where.push('u.user_id IN (?)'); args.push(ids); }
  if (role) { where.push('EXISTS (SELECT 1 FROM user_roles x WHERE x.user_id = u.user_id AND x.role = ?)'); args.push(role); }
  if (q) { where.push('(u.full_name LIKE ? OR u.phone LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  if (active !== null) { where.push('u.is_active = ?'); args.push(active); }

  const [rows] = await conn.query(
    `SELECT u.user_id, u.full_name, u.phone, u.email, u.is_active, u.must_change_password,
            u.home_lat, d.verification_status,
            EXISTS (SELECT 1 FROM location_requests q WHERE q.user_id = u.user_id AND q.status = 'pending') AS pending_request,
            (SELECT COUNT(*) FROM trip_stops ns JOIN plans np ON np.plan_id = ns.plan_id
              WHERE ns.student_id = u.user_id AND ns.status = 'no_show'
                AND DATE_FORMAT(np.plan_date, '%Y-%m') = ?) AS no_shows, d.licence_expiry, v.van_id, v.plate_number,
            (SELECT GROUP_CONCAT(r.role ORDER BY r.role) FROM user_roles r WHERE r.user_id = u.user_id) AS roles,
            (SELECT GROUP_CONCAT(s.shift_code ORDER BY s.shift_code) FROM captain_unavailable_shifts s
              WHERE s.captain_id = u.user_id) AS unavailable
     FROM users u
     LEFT JOIN captain_documents d ON d.captain_id = u.user_id
     LEFT JOIN vans v ON v.captain_id = u.user_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY u.full_name, u.user_id`,
    [today().slice(0, 7), ...args]
  );
  const now = today();
  return rows.map((u) => {
    const roles = u.roles ? u.roles.split(',') : [];
    return {
      id: u.user_id,
      fullName: u.full_name,
      phone: u.phone,
      email: u.email,
      roles,
      isActive: Boolean(u.is_active),
      mustChangePassword: Boolean(u.must_change_password),
      locationSet: u.home_lat !== null,
      // Waiting for the head: a home location change request.
      locationRequestPending: Boolean(u.pending_request),
      // Students: times marked as no-show this month (3 or more is flagged).
      noShowsThisMonth: roles.includes('student') ? Number(u.no_shows) : 0,
      captain: roles.includes('captain')
        ? {
            verificationStatus: u.verification_status,
            licenceExpiry: u.licence_expiry,
            licenceExpiresInDays: u.licence_expiry ? daysBetween(now, u.licence_expiry) : null,
            van: u.van_id ? { vanId: u.van_id, plate: u.plate_number } : null,
            unavailableShifts: u.unavailable ? u.unavailable.split(',') : [],
          }
        : null,
    };
  });
}

async function oneUser(conn, userId) {
  const [u] = await loadUsers(conn, { ids: [userId] });
  if (!u) throw new ApiError(404, 'NOT_FOUND', 'User not found');
  return u;
}

async function setUnavailable(conn, userId, codes) {
  const [known] = await conn.query('SELECT shift_code FROM shifts');
  const valid = new Set(known.map((s) => s.shift_code));
  const bad = codes.find((c) => !valid.has(c));
  if (bad) throw new ApiError(400, 'VALIDATION_ERROR', `Unknown shift ${bad}`);
  await conn.query('DELETE FROM captain_unavailable_shifts WHERE captain_id = ?', [userId]);
  if (codes.length) {
    await conn.query('INSERT INTO captain_unavailable_shifts (captain_id, shift_code) VALUES ?', [
      [...new Set(codes)].map((c) => [userId, c]),
    ]);
  }
}

exports.listUsers = asyncHandler(async (req, res) => {
  const f = parse(
    z.object({
      role: z.enum(ROLES).optional(),
      q: z.string().trim().max(50).optional(),
      active: z.enum(['true', 'false']).optional(),
    }),
    req.query
  );
  res.json(await loadUsers(pool, {
    role: f.role || null,
    q: f.q || null,
    active: f.active === undefined ? null : f.active === 'true',
  }));
});

exports.createUser = asyncHandler(async (req, res) => {
  const body = parse(
    z.object({
      fullName: z.string().trim().min(2, 'Name is too short').max(100),
      phone: phoneField,
      email: emailField,
      roles: rolesField,
      tempPassword: passwordField,
    }),
    req.body
  );
  const hash = await bcrypt.hash(body.tempPassword, 10);

  const user = await pool.transaction(async (conn) => {
    const [r] = await conn
      .query(
        'INSERT INTO users (full_name, phone, email, password_hash, must_change_password) VALUES (?, ?, ?, ?, TRUE)',
        [body.fullName, body.phone, body.email, hash]
      )
      .catch((e) => duplicate(e, 'A user with this phone or email already exists'));
    await conn.query('INSERT INTO user_roles (user_id, role) VALUES ?', [body.roles.map((role) => [r.insertId, role])]);
    await audit(conn, req.user.id, 'user.created', 'user', r.insertId, { roles: body.roles });
    return oneUser(conn, r.insertId);
  });
  res.status(201).json(user);
});

exports.updateUser = asyncHandler(async (req, res) => {
  const userId = parse(z.object({ id }), req.params).id;
  const body = parse(
    z.object({
      fullName: z.string().trim().min(2).max(100).optional(),
      email: emailField.optional(),
      roles: rolesField.optional(),
      isActive: z.boolean().optional(),
      unavailableShifts: z.array(z.string().trim().toUpperCase()).max(10).optional(),
    }),
    req.body
  );
  const self = userId === req.user.id;
  if (self && body.isActive === false) {
    throw new ApiError(409, 'CONFLICT', 'You cannot deactivate your own account');
  }
  if (self && body.roles && !body.roles.includes('head')) {
    throw new ApiError(409, 'CONFLICT', 'You cannot remove your own head role');
  }

  const user = await pool.transaction(async (conn) => {
    const before = await oneUser(conn, userId);
    const sets = [];
    const args = [];
    if (body.fullName !== undefined) { sets.push('full_name = ?'); args.push(body.fullName); }
    if (body.email !== undefined) { sets.push('email = ?'); args.push(body.email); }
    if (body.isActive !== undefined) { sets.push('is_active = ?'); args.push(body.isActive); }
    if (sets.length) {
      await conn
        .query(`UPDATE users SET ${sets.join(', ')} WHERE user_id = ?`, [...args, userId])
        .catch((e) => duplicate(e, 'Another user already has this email'));
    }
    if (body.roles) {
      await conn.query('DELETE FROM user_roles WHERE user_id = ?', [userId]);
      await conn.query('INSERT INTO user_roles (user_id, role) VALUES ?', [body.roles.map((r) => [userId, r])]);
    }
    if (body.unavailableShifts) {
      const roles = body.roles || before.roles;
      if (!roles.includes('captain')) throw new ApiError(400, 'VALIDATION_ERROR', 'Only captains have unavailable shifts');
      await setUnavailable(conn, userId, body.unavailableShifts);
    }
    await audit(conn, req.user.id, 'user.updated', 'user', userId, body);
    return oneUser(conn, userId);
  });
  res.json(user);
});

exports.resetPassword = asyncHandler(async (req, res) => {
  const userId = parse(z.object({ id }), req.params).id;
  const { tempPassword } = parse(z.object({ tempPassword: passwordField }), req.body);
  const hash = await bcrypt.hash(tempPassword, 10);
  await pool.transaction(async (conn) => {
    const [r] = await conn.query(
      'UPDATE users SET password_hash = ?, must_change_password = TRUE WHERE user_id = ?',
      [hash, userId]
    );
    if (!r.affectedRows) throw new ApiError(404, 'NOT_FOUND', 'User not found');
    await audit(conn, req.user.id, 'user.password_reset', 'user', userId);
  });
  res.json({ ok: true });
});

// ---------- Home location change requests ----------

async function loadRequests(conn, status) {
  const [rows] = await conn.query(
    `SELECT q.*, u.full_name, u.phone, u.home_lat, u.home_lng, u.address_note AS home_note,
            (SELECT GROUP_CONCAT(r.role ORDER BY r.role) FROM user_roles r WHERE r.user_id = u.user_id) AS roles
     FROM location_requests q JOIN users u ON u.user_id = q.user_id
     WHERE q.status = ? ORDER BY q.created_at`,
    [status]
  );
  return rows.map((q) => ({
    requestId: q.request_id,
    status: q.status,
    user: { id: q.user_id, fullName: q.full_name, phone: q.phone, roles: q.roles ? q.roles.split(',') : [] },
    current: { lat: q.home_lat, lng: q.home_lng, addressNote: q.home_note },
    requested: { lat: q.lat, lng: q.lng, mapsUrl: q.maps_url, addressNote: q.address_note },
    reason: q.reason,
    createdAt: isoTimestamp(q.created_at),
    declineReason: q.decline_reason,
  }));
}

exports.listLocationRequests = asyncHandler(async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['pending', 'approved', 'declined']).default('pending') }), req.query);
  res.json(await loadRequests(pool, status));
});

const requestParam = z.object({ requestId: id });

async function pendingRequest(conn, requestId) {
  const [[q]] = await conn.query('SELECT * FROM location_requests WHERE request_id = ? FOR UPDATE', [requestId]);
  if (!q) throw new ApiError(404, 'NOT_FOUND', 'Request not found');
  if (q.status !== 'pending') throw new ApiError(409, 'CONFLICT', 'This request has already been decided');
  return q;
}

// Approving applies the new point at once. A student's planned stops move to it, but only
// if every van they are on can still fit them; otherwise 409 and nothing changes.
exports.approveLocationRequest = asyncHandler(async (req, res) => {
  const { requestId } = parse(requestParam, req.params);
  await pool.transaction(async (conn) => {
    const q = await pendingRequest(conn, requestId);
    const [[u]] = await conn.query('SELECT full_name FROM users WHERE user_id = ?', [q.user_id]);
    const student = { id: q.user_id, fullName: u.full_name, lat: q.lat, lng: q.lng, note: q.address_note, oneOff: false };
    const result = await location.check(conn, student, await location.upcomingSeats(conn, q.user_id));
    if (!result.ok) throw new ApiError(409, 'CHANGE_NOT_POSSIBLE', `${result.reason} Decline it, or approve it after those days.`);
    await conn.query(
      `UPDATE users SET home_lat = ?, home_lng = ?, maps_url = ?, address_note = ?, location_updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ?`,
      [q.lat, q.lng, q.maps_url, q.address_note, q.user_id]
    );
    await location.moveSeats(conn, student, result.moves, 'home');
    await conn.query(
      "UPDATE location_requests SET status = 'approved', decided_by = ?, decided_at = CURRENT_TIMESTAMP WHERE request_id = ?",
      [req.user.id, requestId]
    );
    await notify(conn, [q.user_id], 'Your new home location was approved and is now used for your rides.');
    await audit(conn, req.user.id, 'location_request.approved', 'location_request', requestId, { moves: result.moves.length });
  });
  res.json({ ok: true });
});

exports.declineLocationRequest = asyncHandler(async (req, res) => {
  const { requestId } = parse(requestParam, req.params);
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(255) }), req.body);
  await pool.transaction(async (conn) => {
    const q = await pendingRequest(conn, requestId);
    await conn.query(
      "UPDATE location_requests SET status = 'declined', decided_by = ?, decided_at = CURRENT_TIMESTAMP, decline_reason = ? WHERE request_id = ?",
      [req.user.id, reason, requestId]
    );
    await notify(conn, [q.user_id], `Your home location change was not approved: ${reason}`);
    await audit(conn, req.user.id, 'location_request.declined', 'location_request', requestId, { reason });
  });
  res.json({ ok: true });
});

// ---------- Needs attention ----------

exports.attention = asyncHandler(async (req, res) => {
  res.json(await attentionList.list(pool));
});

// ---------- Settings ----------

exports.getSettings = asyncHandler(async (req, res) => {
  res.json(settings.view());
});

exports.saveSettings = asyncHandler(async (req, res) => {
  const range = (key) => z.number().int().min(settings.LIMITS[key][0]).max(settings.LIMITS[key][1]);
  const body = parse(
    z.object({
      maxRideMin: range('max_ride_min').optional(),
      maxRideFarMin: range('max_ride_far_min').optional(),
      pickupCutoffHours: range('pickup_cutoff_hours').optional(),
      dropoffCutoffHours: range('dropoff_cutoff_hours').optional(),
      oneOffPlacesPerMonth: range('one_off_places_per_month').optional(),
      autoDraftTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 12:00').optional(),
    }),
    req.body
  );
  const next = { ...settings.view(), ...body };
  if (next.maxRideFarMin < next.maxRideMin) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'The far-area limit cannot be shorter than the normal limit');
  }
  await pool.transaction(async (conn) => {
    await settings.save(conn, body, req.user.id);
    await audit(conn, req.user.id, 'settings.saved', 'settings', null, body);
  });
  res.json(settings.view());
});

// ---------- Vans needed ----------

exports.vansNeeded = asyncHandler(async (req, res) => {
  const { from, days } = parse(
    z.object({
      from: z.string().refine(isValidDate, 'from must be a date YYYY-MM-DD').optional(),
      days: z.coerce.number().int().min(1).max(10).default(5),
    }),
    req.query
  );
  res.json(await fleet.report(pool, from || today(), days));
});

// ---------- Vans ----------

async function loadVans(conn, vanId = null) {
  const [rows] = await conn.query(
    `SELECT v.*, u.full_name FROM vans v LEFT JOIN users u ON u.user_id = v.captain_id
     ${vanId ? 'WHERE v.van_id = ?' : ''} ORDER BY v.plate_number`,
    vanId ? [vanId] : []
  );
  return rows.map((v) => ({
    vanId: v.van_id,
    plate: v.plate_number,
    capacity: v.capacity,
    ownership: v.ownership,
    isActive: Boolean(v.is_active),
    captain: v.captain_id ? { id: v.captain_id, fullName: v.full_name } : null,
  }));
}

async function checkCaptain(conn, captainId) {
  const [[r]] = await conn.query("SELECT 1 AS ok FROM user_roles WHERE user_id = ? AND role = 'captain'", [captainId]);
  if (!r) throw new ApiError(400, 'VALIDATION_ERROR', 'That user is not a captain');
}

const VAN_TAKEN = 'That plate already exists, or that captain already has a van';

exports.listVans = asyncHandler(async (req, res) => {
  res.json(await loadVans(pool));
});

exports.createVan = asyncHandler(async (req, res) => {
  const body = parse(
    z.object({
      plate: z.string().trim().toUpperCase().min(2).max(20),
      capacity: z.number().int().min(1).max(30),
      ownership: z.enum(['captain_owned', 'head_provided']),
      captainId: z.number().int().positive().nullish(),
    }),
    req.body
  );
  const van = await pool.transaction(async (conn) => {
    if (body.captainId) await checkCaptain(conn, body.captainId);
    const [r] = await conn
      .query('INSERT INTO vans (plate_number, capacity, ownership, captain_id) VALUES (?, ?, ?, ?)', [
        body.plate, body.capacity, body.ownership, body.captainId || null,
      ])
      .catch((e) => duplicate(e, VAN_TAKEN));
    await audit(conn, req.user.id, 'van.created', 'van', r.insertId, body);
    return (await loadVans(conn, r.insertId))[0];
  });
  res.status(201).json(van);
});

exports.updateVan = asyncHandler(async (req, res) => {
  const { vanId } = parse(z.object({ vanId: id }), req.params);
  const body = parse(
    z.object({
      capacity: z.number().int().min(1).max(30).optional(),
      ownership: z.enum(['captain_owned', 'head_provided']).optional(),
      captainId: z.number().int().positive().nullable().optional(),
      isActive: z.boolean().optional(),
    }),
    req.body
  );
  const van = await pool.transaction(async (conn) => {
    if (!(await loadVans(conn, vanId)).length) throw new ApiError(404, 'NOT_FOUND', 'Van not found');
    if (body.captainId) await checkCaptain(conn, body.captainId);
    const map = { capacity: 'capacity', ownership: 'ownership', captainId: 'captain_id', isActive: 'is_active' };
    const keys = Object.keys(map).filter((k) => body[k] !== undefined);
    if (keys.length) {
      await conn
        .query(`UPDATE vans SET ${keys.map((k) => `${map[k]} = ?`).join(', ')} WHERE van_id = ?`, [
          ...keys.map((k) => body[k]), vanId,
        ])
        .catch((e) => duplicate(e, VAN_TAKEN));
    }
    await audit(conn, req.user.id, 'van.updated', 'van', vanId, body);
    return (await loadVans(conn, vanId))[0];
  });
  res.json(van);
});

// ---------- Captain documents ----------

exports.listDocuments = asyncHandler(async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['pending', 'verified', 'rejected']).optional() }), req.query);
  const [rows] = await pool.query(
    `SELECT d.*, u.full_name, u.phone FROM captain_documents d JOIN users u ON u.user_id = d.captain_id
     ${status ? 'WHERE d.verification_status = ?' : ''} ORDER BY d.updated_at DESC`,
    status ? [status] : []
  );
  const now = today();
  res.json(
    rows.map((d) => ({
      captain: { id: d.captain_id, fullName: d.full_name, phone: d.phone },
      cnic: decrypt(d.cnic_encrypted),
      licenceNo: decrypt(d.licence_no_encrypted),
      licenceExpiry: d.licence_expiry,
      licenceExpiresInDays: daysBetween(now, d.licence_expiry),
      verificationStatus: d.verification_status,
      rejectionReason: d.rejection_reason,
      updatedAt: d.updated_at ? d.updated_at.replace(' ', 'T') + 'Z' : null,
    }))
  );
});

async function decide(req, status, reason) {
  const { captainId } = parse(z.object({ captainId: id }), req.params);
  await pool.transaction(async (conn) => {
    const [r] = await conn.query(
      `UPDATE captain_documents SET verification_status = ?, verified_by = ?, verified_at = CURRENT_TIMESTAMP,
              rejection_reason = ? WHERE captain_id = ?`,
      [status, req.user.id, reason, captainId]
    );
    if (!r.affectedRows) throw new ApiError(404, 'NOT_FOUND', 'This captain has no documents');
    await notify(conn, [captainId], status === 'verified'
      ? 'Your documents were verified. You can now be planned for trips.'
      : `Your documents were rejected: ${reason}. Please correct them and save again.`);
    await audit(conn, req.user.id, `captain_documents.${status}`, 'user', captainId, reason ? { reason } : null);
  });
  return { verificationStatus: status };
}

exports.verifyDocuments = asyncHandler(async (req, res) => {
  res.json(await decide(req, 'verified', null));
});

exports.rejectDocuments = asyncHandler(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Give a reason').max(255) }), req.body);
  res.json(await decide(req, 'rejected', reason));
});

// ---------- Leaves ----------

async function loadLeaves(conn, { from, to, leaveId = null }) {
  const [rows] = await conn.query(
    `SELECT l.*, u.full_name FROM captain_leaves l JOIN users u ON u.user_id = l.captain_id
     WHERE ${leaveId ? 'l.leave_id = ?' : 'l.leave_date BETWEEN ? AND ?'}
     ORDER BY l.leave_date, u.full_name`,
    leaveId ? [leaveId] : [from, to]
  );
  return rows.map((l) => ({
    leaveId: l.leave_id,
    captain: { id: l.captain_id, fullName: l.full_name },
    date: l.leave_date,
    shiftCode: l.shift_code,
    reason: l.reason,
  }));
}

const dateField = z.string().refine(isValidDate, 'Use a date YYYY-MM-DD');

exports.listLeaves = asyncHandler(async (req, res) => {
  const q = parse(z.object({ from: dateField.optional(), to: dateField.optional() }), req.query);
  res.json(await loadLeaves(pool, { from: q.from || today(), to: q.to || '9999-12-31' }));
});

exports.createLeave = asyncHandler(async (req, res) => {
  const body = parse(
    z.object({
      captainId: z.number().int().positive(),
      date: dateField,
      shiftCode: z.string().trim().toUpperCase().nullish().transform((v) => v || null),
      reason: z.string().trim().max(255).nullish().transform((v) => v || null),
    }),
    req.body
  );
  if (body.date < today()) throw new ApiError(400, 'DATE_IN_PAST', 'That date has already passed');

  const result = await pool.transaction(async (conn) => {
    await checkCaptain(conn, body.captainId);
    if (body.shiftCode) {
      const [[s]] = await conn.query('SELECT 1 AS ok FROM shifts WHERE shift_code = ?', [body.shiftCode]);
      if (!s) throw new ApiError(400, 'VALIDATION_ERROR', `Unknown shift ${body.shiftCode}`);
    }
    const [r] = await conn.query(
      'INSERT INTO captain_leaves (captain_id, leave_date, shift_code, reason, created_by) VALUES (?, ?, ?, ?, ?)',
      [body.captainId, body.date, body.shiftCode, body.reason, req.user.id]
    );
    // Plans that day where this captain already drives: the head has to act on them.
    const [plans] = await conn.query(
      `SELECT p.plan_id, p.shift_code, p.status FROM plans p JOIN trips t ON t.plan_id = p.plan_id
       WHERE p.plan_date = ? AND t.captain_id = ? ${body.shiftCode ? 'AND p.shift_code = ?' : ''}
       ORDER BY p.shift_code`,
      body.shiftCode ? [body.date, body.captainId, body.shiftCode] : [body.date, body.captainId]
    );
    await notify(conn, [body.captainId],
      `Leave recorded for ${formatDay(body.date)}${body.shiftCode ? ` (shift ${body.shiftCode})` : ''}.`);
    await audit(conn, req.user.id, 'leave.created', 'leave', r.insertId, body);
    return {
      leave: (await loadLeaves(conn, { leaveId: r.insertId }))[0],
      affectedPlans: plans.map((p) => ({ planId: p.plan_id, shiftCode: p.shift_code, status: p.status })),
    };
  });
  res.status(201).json(result);
});

exports.deleteLeave = asyncHandler(async (req, res) => {
  const { leaveId } = parse(z.object({ leaveId: id }), req.params);
  await pool.transaction(async (conn) => {
    const [r] = await conn.query('DELETE FROM captain_leaves WHERE leave_id = ?', [leaveId]);
    if (!r.affectedRows) throw new ApiError(404, 'NOT_FOUND', 'Leave not found');
    await audit(conn, req.user.id, 'leave.deleted', 'leave', leaveId);
  });
  res.json({ ok: true });
});
