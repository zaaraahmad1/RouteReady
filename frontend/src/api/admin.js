import { USE_MOCK, delay, request } from "./core";
import mock from "../mock/mock-data.json";

/*
  Head admin calls (docs/API.md section 7): users, vans, captain documents, leaves.
  For B's head screens. Fake mode keeps copies of the mock lists in memory, so
  adding and editing visibly works until the page reloads.
*/

const fake = {
  users: structuredClone(mock.adminUsers),
  vans: structuredClone(mock.adminVans),
  docs: structuredClone(mock.adminDocuments),
  leaves: structuredClone(mock.adminLeaves),
};
let nextId = 1000;
const fail = (message) => Promise.reject(new Error(message));
const json = (method, body) => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const query = (params) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ""));
  return q.toString() ? `?${q}` : "";
};

// ---------- Users ----------

/** GET /api/admin/users?role=&q=&active= -> [user] (see mock.adminUsers) */
export const getUsers = ({ role, q, active } = {}) => {
  if (USE_MOCK) {
    const text = (q || "").toLowerCase();
    return delay(
      fake.users.filter(
        (u) =>
          (!role || u.roles.includes(role)) &&
          (active === undefined || u.isActive === active) &&
          (!text || u.fullName.toLowerCase().includes(text) || u.phone.includes(text))
      )
    );
  }
  return request(`/api/admin/users${query({ role, q, active })}`);
};

/** POST /api/admin/users { fullName, phone, email, roles, tempPassword } -> user. 409 if the phone exists. */
export const createUser = ({ fullName, phone, email = null, roles, tempPassword }) => {
  if (USE_MOCK) {
    if (fake.users.some((u) => u.phone === phone)) return fail("A user with this phone or email already exists");
    const user = {
      id: nextId++, fullName, phone, email, roles, isActive: true, mustChangePassword: true, locationSet: false,
      captain: roles.includes("captain")
        ? { verificationStatus: null, licenceExpiry: null, licenceExpiresInDays: null, van: null, unavailableShifts: [] }
        : null,
    };
    fake.users.push(user);
    return delay(structuredClone(user));
  }
  return request("/api/admin/users", json("POST", { fullName, phone, email, roles, tempPassword }));
};

/** PATCH /api/admin/users/:id  { fullName?, email?, roles?, isActive?, unavailableShifts? } -> user */
export const updateUser = (id, changes) => {
  if (USE_MOCK) {
    const u = fake.users.find((x) => x.id === id);
    if (!u) return fail("User not found");
    const { unavailableShifts, ...rest } = changes;
    Object.assign(u, rest);
    if (unavailableShifts && u.captain) u.captain.unavailableShifts = [...unavailableShifts].sort();
    return delay(structuredClone(u));
  }
  return request(`/api/admin/users/${id}`, json("PATCH", changes));
};

/** POST /api/admin/users/:id/reset-password { tempPassword } -> { ok: true } */
export const resetPassword = (id, tempPassword) =>
  USE_MOCK ? delay({ ok: true }) : request(`/api/admin/users/${id}/reset-password`, json("POST", { tempPassword }));

// ---------- Vans ----------

/** GET /api/admin/vans -> [{ vanId, plate, capacity, ownership, isActive, captain }] */
export const getVans = () => (USE_MOCK ? delay(structuredClone(fake.vans)) : request("/api/admin/vans"));

/** POST /api/admin/vans { plate, capacity, ownership, captainId } -> van */
export const createVan = ({ plate, capacity, ownership, captainId = null }) => {
  if (USE_MOCK) {
    const captain = captainId ? fake.users.find((u) => u.id === captainId) : null;
    const van = {
      vanId: nextId++, plate: plate.toUpperCase(), capacity, ownership, isActive: true,
      captain: captain ? { id: captain.id, fullName: captain.fullName } : null,
    };
    fake.vans.push(van);
    return delay(structuredClone(van));
  }
  return request("/api/admin/vans", json("POST", { plate, capacity, ownership, captainId }));
};

/** PATCH /api/admin/vans/:vanId { capacity?, ownership?, captainId? (null = none), isActive? } -> van */
export const updateVan = (vanId, changes) => {
  if (USE_MOCK) {
    const v = fake.vans.find((x) => x.vanId === vanId);
    if (!v) return fail("Van not found");
    const { captainId, ...rest } = changes;
    Object.assign(v, rest);
    if (captainId !== undefined) {
      const c = fake.users.find((u) => u.id === captainId);
      v.captain = c ? { id: c.id, fullName: c.fullName } : null;
    }
    return delay(structuredClone(v));
  }
  return request(`/api/admin/vans/${vanId}`, json("PATCH", changes));
};

// ---------- Captain documents ----------

/** GET /api/admin/captain-documents?status= -> [{ captain, cnic, licenceNo, licenceExpiry, ... }] */
export const getCaptainDocuments = (status) =>
  USE_MOCK
    ? delay(fake.docs.filter((d) => !status || d.verificationStatus === status))
    : request(`/api/admin/captain-documents${query({ status })}`);

function fakeDecide(captainId, verificationStatus, reason = null) {
  const d = fake.docs.find((x) => x.captain.id === captainId);
  if (!d) return fail("This captain has no documents");
  Object.assign(d, { verificationStatus, rejectionReason: reason });
  return delay({ verificationStatus });
}

/** POST /api/admin/captain-documents/:captainId/verify -> { verificationStatus: "verified" } */
export const verifyDocuments = (captainId) =>
  USE_MOCK
    ? fakeDecide(captainId, "verified")
    : request(`/api/admin/captain-documents/${captainId}/verify`, json("POST"));

/** POST /api/admin/captain-documents/:captainId/reject { reason } -> { verificationStatus: "rejected" } */
export const rejectDocuments = (captainId, reason) =>
  USE_MOCK
    ? fakeDecide(captainId, "rejected", reason)
    : request(`/api/admin/captain-documents/${captainId}/reject`, json("POST", { reason }));

// ---------- Leaves ----------

/** GET /api/admin/leaves?from=&to= -> [{ leaveId, captain, date, shiftCode, reason }] */
export const getLeaves = ({ from, to } = {}) =>
  USE_MOCK ? delay(structuredClone(fake.leaves)) : request(`/api/admin/leaves${query({ from, to })}`);

/**
 * POST /api/admin/leaves { captainId, date, shiftCode (null = whole day), reason }
 * -> { leave, affectedPlans: [{ planId, shiftCode, status }] }
 */
export const createLeave = ({ captainId, date, shiftCode = null, reason = null }) => {
  if (USE_MOCK) {
    const c = fake.users.find((u) => u.id === captainId);
    const leave = { leaveId: nextId++, captain: { id: captainId, fullName: c?.fullName ?? "Captain" }, date, shiftCode, reason };
    fake.leaves.push(leave);
    return delay({ leave, affectedPlans: [] });
  }
  return request("/api/admin/leaves", json("POST", { captainId, date, shiftCode, reason }));
};

/** DELETE /api/admin/leaves/:leaveId -> { ok: true } */
export const deleteLeave = (leaveId) => {
  if (USE_MOCK) {
    fake.leaves = fake.leaves.filter((l) => l.leaveId !== leaveId);
    return delay({ ok: true });
  }
  return request(`/api/admin/leaves/${leaveId}`, json("DELETE"));
};

// ---------- Home location requests ----------

const fakeRequests = [
  {
    requestId: 1, status: "pending",
    user: { id: 9, fullName: "Student 03", phone: "+923110000003", roles: ["student"] },
    current: { lat: 31.461, lng: 74.309, addressNote: "Blue gate" },
    requested: { lat: 31.47, lng: 74.32, mapsUrl: null, addressNote: "White house, corner plot" },
    reason: "We moved house", createdAt: new Date().toISOString(), declineReason: null,
  },
];

/** GET /api/admin/location-requests?status=pending -> [{ requestId, status, user, current, requested, reason, createdAt }] */
export const getLocationRequests = (status = "pending") =>
  USE_MOCK
    ? delay(structuredClone(fakeRequests.filter((r) => r.status === status)))
    : request(`/api/admin/location-requests${query({ status })}`);

/** POST /api/admin/location-requests/:id/approve -> { ok }. Moves the home point and their planned stops. 409 if a van can't fit it. */
export const approveLocationRequest = (requestId) => {
  if (USE_MOCK) {
    const r = fakeRequests.find((x) => x.requestId === requestId);
    if (r) r.status = "approved";
    return delay({ ok: true });
  }
  return request(`/api/admin/location-requests/${requestId}/approve`, json("POST"));
};

/** POST /api/admin/location-requests/:id/decline { reason } -> { ok }. The person is told the reason. */
export const declineLocationRequest = (requestId, reason) => {
  if (USE_MOCK) {
    const r = fakeRequests.find((x) => x.requestId === requestId);
    if (r) Object.assign(r, { status: "declined", declineReason: reason });
    return delay({ ok: true });
  }
  return request(`/api/admin/location-requests/${requestId}/decline`, json("POST", { reason }));
};

// ---------- Needs attention ----------

/** GET /api/admin/attention -> [{ kind, tone: "danger"|"warning"|"info", text, link: { path, date?, shift? } }] */
export const getAttention = () =>
  USE_MOCK
    ? delay([
        { kind: "publish", tone: "warning", text: "Tomorrow: shifts A, B, Y are still in draft. Publish before 20:00 today.", link: { path: "/head" } },
        { kind: "location_requests", tone: "info", text: `${fakeRequests.filter((r) => r.status === "pending").length} home location request waiting for you.`, link: { path: "/head/people" } },
      ])
    : request("/api/admin/attention");

// ---------- Settings ----------

const fakeSettings = {
  maxRideMin: 75,
  maxRideFarMin: 90,
  pickupCutoffHours: 12,
  dropoffCutoffHours: 5,
  oneOffPlacesPerMonth: 2,
  autoDraftTime: "12:00",
};

/** GET /api/admin/settings -> { maxRideMin, maxRideFarMin, pickupCutoffHours, dropoffCutoffHours, oneOffPlacesPerMonth, autoDraftTime } */
export const getSettings = () => (USE_MOCK ? delay({ ...fakeSettings }) : request("/api/admin/settings"));

/** PUT /api/admin/settings { any of the fields above } -> all settings */
export const saveSettings = (changes) => {
  if (USE_MOCK) {
    Object.assign(fakeSettings, changes);
    return delay({ ...fakeSettings });
  }
  return request("/api/admin/settings", json("PUT", changes));
};

// ---------- Vans needed ----------

/**
  GET /api/admin/vans-needed?from=&days= -> { typicalCapacity, mostVansNeeded, activeVans, days: [
    { date, shifts: [{ shiftCode, direction, campusTime, riders, noLocation, vansNeeded }],
      pickup: { vansNeeded, captainsAvailable, short }, dropoff: { ... } } ] }
*/
export const getVansNeeded = (from, days = 5) => {
  if (USE_MOCK) {
    const out = [];
    for (let d = new Date(`${from}T00:00`); out.length < days; d.setDate(d.getDate() + 1)) {
      const weekday = ((d.getDay() + 6) % 7) + 1;
      if (weekday > 5) continue;
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const shifts = mock.shifts
        .filter((s) => s.weekdays.includes(weekday))
        .map((s) => {
          const riders = { A: 10, B: 4, C: 1, D: 1, Y: 10, Z: 5 }[s.shiftCode] ?? 3;
          return { shiftCode: s.shiftCode, direction: s.direction, campusTime: s.campusTime, riders, noLocation: s.shiftCode === "A" ? 1 : 0, vansNeeded: Math.ceil(riders / 4) };
        });
      const sum = (dir) => shifts.filter((s) => s.direction === dir).reduce((n, s) => n + s.vansNeeded, 0);
      const pickup = { vansNeeded: sum("pickup"), captainsAvailable: 5, short: Math.max(0, sum("pickup") - 5) };
      const dropoff = { vansNeeded: sum("dropoff"), captainsAvailable: 6, short: Math.max(0, sum("dropoff") - 6) };
      out.push({ date, shifts, pickup, dropoff });
    }
    const most = Math.max(...out.map((x) => Math.max(x.pickup.vansNeeded, x.dropoff.vansNeeded)));
    return delay({ typicalCapacity: 7, mostVansNeeded: most, activeVans: fake.vans.length, days: out });
  }
  return request(`/api/admin/vans-needed${query({ from, days })}`);
};
