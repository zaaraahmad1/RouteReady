// Shared helper. Each owner's api file (auth.js, head.js, student.js ...) imports from here.
// Fake data is used only when VITE_USE_MOCK=true in frontend/.env.
export const USE_MOCK = import.meta.env.VITE_USE_MOCK === 'true';
// The backend's address. When the app is opened from another device on the same Wi-Fi
// (e.g. a phone at http://192.168.1.23:5173), "localhost" would mean that device, so the
// computer's address from the page's own URL is used instead.
const BASE = (() => {
  const url = new URL(import.meta.env.VITE_API_URL || 'http://localhost:3000');
  const here = window.location.hostname;
  const local = ['localhost', '127.0.0.1'];
  if (local.includes(url.hostname) && here && !local.includes(here)) url.hostname = here;
  return url.origin;
})();

// Pretend the network takes a moment, so loading states can be tested.
export const delay = (data) => new Promise((resolve) => setTimeout(() => resolve(data), 300));

// One place that talks to the server: adds the token, parses JSON, throws on errors.
export async function request(path, options = {}) {
  const token = localStorage.getItem('token');
  const res = await fetch(BASE + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const body = await res.json().catch(() => ({}));

  // The login expired (tokens last 8 hours) or the account was switched off:
  // forget it and go back to the login page instead of showing errors everywhere.
  if (res.status === 401 && body.code === 'UNAUTHENTICATED' && token) {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.assign('/login');
  }

  if (!res.ok) {
    const err = new Error(body.error || 'Request failed');
    err.code = body.code;
    err.status = res.status;
    throw err;
  }
  return body;
}
