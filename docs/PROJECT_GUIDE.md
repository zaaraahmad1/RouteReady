# RouteReady project guide

What every folder and file does, and how the pieces connect. For how to run the app and
the test logins, see the main `README.md`. For the exact data each endpoint sends and
receives, see `docs/API.md`.

## How a request travels

```
Browser (frontend, port 5173)
  page, e.g. head/PlanPage.jsx
    -> api/head.js              one function per endpoint
      -> api/core.js            adds the login token, sends the request, turns errors into messages
        -> backend (port 3000)
          routes/plans.routes.js        which address goes to which function, who may call it
            -> controllers/plans.controller.js   reads and checks the request, sends the answer
              -> services/plans.js              the planning rules
                -> db/index.js                  MySQL
```

With `VITE_USE_MOCK=true` in `frontend/.env`, the `api/*.js` files answer with fake data
from `src/mock/mock-data.json` instead, so the frontend runs without a backend.

## Top level

| File | Purpose |
|---|---|
| `README.md` | How to install and run everything, test logins, how planning works |
| `.gitignore` | Keeps `node_modules`, `.env` files, build output and Mac files out of git |
| `.prettierrc`, `.prettierignore` | Code formatting settings |

## docs/

| File | Purpose |
|---|---|
| `API.md` | The contract: every endpoint, its request and response |
| `ONBOARDING.md` | Team rules: who owns which files, fake data only, setup steps |
| `mock-data.json` | Example data in the contract's shape (copied into `frontend/src/mock/`) |
| `PROJECT_GUIDE.md` | This file |

## backend/

| File | Purpose |
|---|---|
| `.env.example` | Template for `.env`: database login, port, the two secret keys |
| `package.json` | Packages and commands (`npm run dev`, `npm run db:fresh`) |
| `sql/001_schema.sql` | Creates every table |
| `sql/002_seed_shifts.sql` | Adds the shifts (A, B, C, D pickups; Y, Z drop-offs) |
| `scripts/setup-db.js` | Runs the SQL files (`--reset` deletes the tables first) |
| `scripts/seed.js` | Adds the fake people, vans, schedules, a leave and the campus point |

### backend/src/

| File | Purpose |
|---|---|
| `index.js` | Starts the server |
| `app.js` | Express set-up: CORS, JSON, all routes, API docs, error handler |
| `db/index.js` | The MySQL connection pool (dates kept in UTC) |
| `docs/openapi.json`, `docs/swagger.js` | The API docs page at `/api/docs` (development only) |
| `models/userModel.js` | Queries about users (login, roles, profile) |

**routes/**: which address goes to which controller function, and which role may use it.

| File | Addresses |
|---|---|
| `auth.routes.js` | `/api/auth/login`, `/api/auth/change-password` |
| `me.routes.js` | everything under `/api/me` (profile, location, documents, schedule, rides, trips, notifications) |
| `shifts.routes.js` | `/api/shifts` |
| `location.routes.js` | `/api/location/parse-maps-link` |
| `plans.routes.js` | `/api/plans` (generate, list, view, move student, swap captain, publish) |
| `captains.routes.js` | `/api/captains/eligible` |
| `trips.routes.js` | `/api/trips/:id`, `/api/trip-stops/:id` (captain marks progress) |
| `admin.routes.js` | `/api/admin/...` (people, vans, captain documents, leaves, settings, vans needed) |

**controllers/**: one file per area. Each reads the request, checks it, does the work, and
answers in the contract's shape.

| File | Area |
|---|---|
| `auth.controller.js` | Login and password change |
| `me.controller.js` | `GET /api/me` |
| `profile.controller.js` | Home location, Google Maps links, captain documents |
| `shifts.controller.js` | Shift list |
| `student.controller.js` | Weekly schedule, rides, ride changes |
| `plans.controller.js` | Head's plan actions |
| `captain.controller.js` | Captain trips and stop/trip status |
| `notifications.controller.js` | Inbox |
| `admin.controller.js` | Head's people, vans, documents, leaves, settings, vans needed |

**services/**: the planning logic.

| File | Purpose |
|---|---|
| `riders.js` | Who rides on a date and shift (weekly schedule plus ride changes) |
| `routing.js` | Groups students into vans and orders the stops |
| `geo.js` | Distances and travel times (straight line x road factor), reading map links |
| `plans.js` | Builds, reads and edits plans in the database (one shift, or a whole day); applies ride changes |
| `changes.js` | Change deadlines, and whether a ride change fits without a van going over its time limit |
| `location.js` | Moving someone's planned stops when the head approves a new home location |
| `places.js` | One-off pickup / drop-off places for a single ride (2 a month) |
| `attention.js` | The head's "Needs attention" list |
| `fleet.js` | Vans needed for the next working days |
| `settings.js` | The head's rules (ride limits, deadlines, one-off places a month, draft time), with defaults |
| `scheduler.js` | Automatic jobs: next day's drafts, reminders to publish |

**middlewares/** and **utils/**

| File | Purpose |
|---|---|
| `middlewares/auth.js` | Checks the login token and the role; blocks most calls until the first password change |
| `middlewares/errorHandler.js` | Turns any error into the contract's `{ error, code }` answer |
| `utils/ApiError.js` | An error with a status and code, e.g. 409 CONFLICT |
| `utils/asyncHandler.js` | Passes errors from async functions to the error handler |
| `utils/validate.js` | Checks request data against a schema (zod) |
| `utils/crypto.js` | Encrypts CNIC and licence numbers in the database |
| `utils/time.js` | Date and time helpers (today, weekdays, HH:MM) |
| `utils/record.js` | Writes inbox messages and the audit log |

## frontend/

| File | Purpose |
|---|---|
| `.env.example` | Template for `.env`: backend address, fake or real data |
| `index.html` | The page shell: title, favicon |
| `package.json` | Packages and commands (`npm run dev`, `npm run build`, `npm run lint`) |
| `vite.config.js`, `eslint.config.js` | Build tool and code checker settings |
| `public/favicon.png` | Browser tab icon |

### frontend/src/

| File | Purpose |
|---|---|
| `main.jsx` | Starts React, loads global styles, wraps the app in the login state |
| `App.jsx` | Which page shows for each address; only lets people into areas they have the role for |
| `mock/mock-data.json` | Fake data for `VITE_USE_MOCK=true` |
| `assets/brand/routeready-logo.png` | The logo (login page and top bar) |

**api/**: the only code that talks to the backend.

| File | Purpose |
|---|---|
| `core.js` | Sends requests with the token; logs out on an expired login; fake/real switch |
| `auth.js` | Login, password change, `GET /api/me` |
| `profile.js` | Home location, map link reading, captain documents |
| `student.js` | Shifts, schedule, rides, ride changes |
| `captain.js` | Trips and marking stops |
| `head.js` | Plans and eligible captains |
| `admin.js` | People, vans, documents, leaves |
| `inbox.js` | Notifications |
| `fakeMe.js` | The fake logged-in user for fake mode |

**Pages and areas**

| Folder / file | Purpose |
|---|---|
| `auth/LoginPage.jsx`, `LoginPage.css`, `RouteIllustration.jsx` | Login screen and its van illustration |
| `auth/AuthContext.jsx` | Remembers who is logged in; login and logout |
| `layout/AppLayout.jsx` | Frame of every signed-in page: top bar, then the page |
| `layout/TopBar.jsx`, `layout.css` | Logo, notifications bell, account menu (switch role, log out) |
| `layout/SetupGuard.jsx` | Sends people to the setup steps until password and location are done |
| `layout/useDismiss.js` | Closes menus on outside click or Esc |
| `inbox/InboxPanel.jsx`, `useNotifications.js`, `inbox.css` | Notifications list; refreshes every 30 seconds |
| `head/HeadHome.jsx` | Head area tabs |
| `head/PlanPage.jsx`, `plan.css` | Daily plan: "Needs attention", opens on the next shift, builds a day's drafts, route diagram, move students, swap captains, publish |
| `head/PeoplePage.jsx` | Add and edit people, roles, temporary passwords; approve home location requests |
| `head/VansPage.jsx` | Add and edit vans |
| `head/DocumentsReviewPage.jsx` | Verify or reject captain documents |
| `head/LeavesPage.jsx` | Captain leaves |
| `head/VansNeeded.jsx` | Vans needed for the next working days (top of the Vans page) |
| `head/SettingsPage.jsx` | Service settings (account menu, Service settings) |
| `head/admin.css` | Styles for the admin pages |
| `student/StudentHome.jsx` | Student area tabs |
| `student/SetupPage.jsx`, `PasswordForm.jsx`, `LocationForm.jsx`, `setup.css` | First-login steps (also used by captains) |
| `student/RidesPage.jsx`, `RideDialogs.jsx` | My rides: next ride with live van progress, one day at a time; change shift, another place for one ride, cancel, add a ride |
| `student/SchedulePage.jsx` | Weekly schedule |
| `student/LocationPage.jsx` | Home location: edit the note, request a move from the head (students and captains) |
| `student/student.css` | Student page styles |
| `captain/CaptainHome.jsx` | Captain area tabs |
| `captain/TripsPage.jsx`, `captain.css` | My trips: start, mark stops, running late, Google Maps route, diagram |
| `captain/DocumentsPage.jsx`, `DocumentsForm.jsx` | CNIC and licence |
| `captain/LicenceBanner.jsx` | Warning when the licence is close to expiry |

**ui/**: shared building blocks used by every area.

| File | Purpose |
|---|---|
| `index.js` | One import point for the components below |
| `Button.jsx`, `IconButton.jsx`, `Field.jsx`, `ui.css` | Buttons and form fields |
| `Feedback.jsx`, `feedback.css` | Badges, banners, empty states, loading skeletons, page headers |
| `Tabs.jsx`, `Dialog.jsx` | Tab bars and pop-up dialogs |
| `RouteMap.jsx`, `routemap.css`, `routes.js` | Route diagram, van colours, area names |
| `useLoad.js` | Loading, error and "Try again" for a page's data |
| `useNow.js` | The current time, refreshed every minute (finished shifts, closed changes) |
| `errors.js` | Friendly error messages |
| `dates.js` | Date helpers and formats |
| `phone.js` | Turns any way of typing a phone number into `+923001234567` |
| `links.js` | Call, WhatsApp and Google Maps links |
| `StyleGuidePreview.jsx` | `/style-guide` page showing all components (development only) |

**styles/**

| File | Purpose |
|---|---|
| `tokens.css` | All colours, fonts, spacing and shadows in one place |
| `global.css` | Base page styles |

## Files that must never be committed

- `backend/.env`, `frontend/.env`: passwords and secret keys
- `node_modules/`: recreated by `npm install`
- `frontend/dist/`: recreated by `npm run build`
