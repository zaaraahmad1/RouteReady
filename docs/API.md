# RouteReady API contract (core), v0.3

This file is the source of truth for backend and frontend. Frontend: build against
the examples here (copy them from docs/mock-data.json). Backend: responses must match.
To change anything, open a pull request on this file and tell the other two.

## Conventions

- Base path: /api. All bodies and responses are JSON. All field names are camelCase.
- Auth: send the header  Authorization: Bearer <token>  on every request except login.
- Dates are "YYYY-MM-DD". Times are "HH:MM" (24 hour). Weekdays are numbers 1=Mon ... 5=Fri.
- IDs are integers. Booleans are true/false. Phones look like "+923000000001".
- Shift codes: A, B, C, D are pickup shifts. Y, Z are dropoff shifts.
- Roles: a user has a list of roles, e.g. ["head","captain"]. A head who also drives has both.
  The frontend decides which screens to show from this list.
- Errors always look like:  { "error": "Human readable message", "code": "SOME_CODE" }

Error status codes:
- 400 VALIDATION_ERROR (bad or missing field), 400 SHIFT_NOT_RUNNING (shift does not run that weekday),
  400 DATE_IN_PAST
- 401 UNAUTHENTICATED (no or bad token), 401 INVALID_CREDENTIALS (login only)
- 403 FORBIDDEN (wrong role), 403 PASSWORD_CHANGE_REQUIRED
- 404 NOT_FOUND
- 409 PLAN_PUBLISHED (cannot regenerate or edit a published plan), 409 CONFLICT,
  409 SHIFT_PASSED (the shift's time has already passed), 409 CHANGES_CLOSED (past the
  ride change deadline), 409 CHANGE_NOT_POSSIBLE (a ride or location change that would put
  a van over its ride time limit; the message says why), 409 APPROVAL_NEEDED (moving a home
  location needs the head), 409 PLACE_LIMIT (one-off places used up for that month)

Service rules (the head can change the numbers on the Settings page, section 7):
- A van and its captain do at most ONE pickup shift and ONE drop-off shift a day.
- A ride may last at most 75 minutes (90 when the van carries a student from a far area),
  from the first pickup to class time, or from class time to the last drop-off.
- Students can change a ride until 12 hours before a pickup shift and 5 hours before a
  drop-off shift. After that they can only cancel (the captain is told to skip the stop).
- The first home location (at first login) is set by the person. After that, moving it is
  a request the head approves or declines (People page).
- For a single ride, a student can be picked up from / dropped at another place (a
  friend's house): 2 rides per calendar month of the ride. Their home stays the same.
- Every day at 12:00 the server builds draft plans for the next working day (shifts that
  have no plan yet) and tells the head. 2 hours before ride changes close, the head is
  reminded about any shift still in draft. The head always publishes.

First login rule: while mustChangePassword is true, every endpoint except
POST /auth/login, GET /me and POST /auth/change-password answers 403 PASSWORD_CHANGE_REQUIRED.
The backend does NOT block users who have not set a location. The frontend reads
locationSet from GET /me and sends them to the location screen.

## 1. Auth and profile

### POST /api/auth/login
Request:
    { "phone": "+923110000001", "password": "Dev12345" }
Response 200:
    { "token": "...", "mustChangePassword": false,
      "user": { "id": 7, "fullName": "Student 01", "roles": ["student"] } }
Error: 401 INVALID_CREDENTIALS.

### POST /api/auth/change-password
Request:  { "currentPassword": "Dev12345", "newPassword": "MyNewPass99" }
Response 200:  { "ok": true }
Rules: newPassword at least 8 characters and different from the old one.

### GET /api/me
Response 200: see "me" in mock-data.json. Fields: id, fullName, phone, email, roles,
mustChangePassword, locationSet, location (null until set), and for captains only
licenceExpiresInDays (number, or null if no documents yet). The captain app shows a
banner when licenceExpiresInDays is 45 or less.
locationRequest: their latest home location request (pending, or decided in the last 14
days) as { requestId, status: "pending"|"approved"|"declined", location, reason, createdAt,
decidedAt, declineReason }, or null.
Students only: ridePlaces { perMonth: 2, used: { "2026-12": 1, "2027-01": 0 } }: one-off
places allowed per month and used, for this month and the next.

### PUT /api/me/location
Request:
    { "lat": 31.487, "lng": 74.303, "mapsUrl": null, "addressNote": "Green gate, 2nd floor" }
mapsUrl and addressNote are optional. Response 200: { "ok": true }
The first location (at first login) is always accepted, and so is a new note or link for
the same point. Moving the point later answers 409 APPROVAL_NEEDED: send a request instead
(below). Heads may move their own point.

### POST /api/me/location-requests
Request:
    { "lat": 31.47, "lng": 74.31, "mapsUrl": null, "addressNote": "White house", "reason": "We moved house" }
reason is required (3-255 characters). A new request replaces a pending one. The heads get
an inbox message. Response 201: the request (as locationRequest in GET /api/me).

### DELETE /api/me/location-requests/pending
Withdraws the pending request. Response 200: { "ok": true }

### POST /api/location/parse-maps-link
Used when the user pastes a Google Maps link. Does not save anything.
Request:  { "url": "https://maps.app.goo.gl/..." }
Response 200: { "lat": 31.487, "lng": 74.303 }
Error: 400 VALIDATION_ERROR if no coordinates can be read from the link.

### PUT /api/me/captain-documents  (captain only)
Request:  { "cnic": "FAKE-CNIC-1", "licenceNo": "FAKE-LIC-1", "licenceExpiry": "2027-05-30" }
Response 200: { "verificationStatus": "pending" }
Saving always resets verification to pending.

### GET /api/me/captain-documents  (captain only)
Never returns full numbers, only the last 4 characters.
Response 200:
    { "cnicLast4": "N-1", "licenceNoLast4": "C-1", "licenceExpiry": "2027-05-30",
      "verificationStatus": "pending", "rejectionReason": null }

## 2. Shifts and student schedule

### GET /api/shifts
Response 200: array of { shiftCode, direction, campusTime, weekdays }.
For pickup shifts campusTime is the arrival time at campus. For dropoff shifts it is the leave time.

### GET /api/me/schedule  (student)
Response 200:
    { "termId": 1, "termName": "Fall 2026",
      "days": [ { "weekday": 1, "pickupShiftCode": "A", "dropoffShiftCode": "Y" } ] }
A weekday that is missing from days means no ride that day.

### PUT /api/me/schedule  (student)
Replaces the whole week. Send only the days with rides.
Request:  { "days": [ { "weekday": 1, "pickupShiftCode": "A", "dropoffShiftCode": null } ] }
Rules: each day needs at least one shift; a shift must have the right direction and run
on that weekday (D runs only on 2 and 4), else 400 SHIFT_NOT_RUNNING.
Changes apply to future plans only. Response 200: same shape as GET.

## 3. Rides and ride exceptions

### GET /api/me/rides?from=2026-11-23&to=2026-11-29  (student)
Maximum range 14 days. One item per ride (one direction on one date).
state is one of:
- "scheduled": no published plan covers it yet
- "assigned": a published plan has a stop for this student (assignment is filled in)
- "unplaced": a published plan exists but has no stop for this student
- "cancelled": the student cancelled it
assignment is null unless state is "assigned". Students only ever see published plans.
Each ride also has:
- changeDeadline: "2026-11-22T20:00" (local time): changes close then
- changesOpen: true before the deadline
- passed: true once the shift's time has passed (the ride has happened)
- place: a one-off pickup / drop-off place for this ride { lat, lng, mapsUrl, addressNote },
  or null (home)
assignment (when "assigned") also has, for live progress:
- tripStatus: "planned", "in_progress" or "completed"
- stopsBefore: stops the van still has to make before this student's
- delayMin: minutes late reported by the captain (0 = on time)

### POST /api/me/ride-exceptions  (student)
A new request for the same date and direction replaces the old one.
Request examples:
    { "rideDate": "2026-11-24", "direction": "pickup", "exceptionType": "cancel" }
    { "rideDate": "2026-11-24", "direction": "dropoff", "exceptionType": "change_shift", "newShiftCode": "Z" }
    { "rideDate": "2026-11-25", "direction": "dropoff", "exceptionType": "add", "newShiftCode": "Y" }
Rules: exceptionType is cancel, change_shift or add. cancel must NOT have newShiftCode;
the other two must have it, with the same direction as the request.
Response 201:
    { "exception": { "exceptionId": 5, "rideDate": "2026-11-24", "direction": "pickup",
      "exceptionType": "cancel", "newShiftCode": null, "status": "applied" } }
status is always "applied": a change that cannot be accepted is not saved at all.
Checks, in order:
- the ride has happened: 409 SHIFT_PASSED
- past the deadline (changeDeadline): change_shift and add get 409 CHANGES_CLOSED; cancel
  is still allowed ("late cancel": the captain is told to skip the stop, nothing is re-planned)
- change_shift and add must fit: a van of that shift (or, before a plan exists, a trial plan
  of the day) must take the student without any ride going over the limit, and without
  anyone else losing a seat. Otherwise 409 CHANGE_NOT_POSSIBLE with the reason; the
  student also gets the reason in their inbox.
Accepted changes update the plans of that day; the student and the head get an inbox
message, and the captain too once the plan is published.

### PUT /api/me/ride-place  (student)
A one-off pickup or drop-off place for one ride; the home location stays the same.
Request:
    { "rideDate": "2026-11-24", "direction": "dropoff", "lat": 31.49, "lng": 74.32,
      "mapsUrl": null, "addressNote": "Aunt's house, blue gate" }
addressNote is required. Rules: same deadline as ride changes (409 CHANGES_CLOSED); 2 per
calendar month of the ride (409 PLACE_LIMIT; changing the place of the same ride does not
count again); a van must reach it within the ride time limit (409 CHANGE_NOT_POSSIBLE).
Response 200: { "ok": true, "shiftCode": "Y" }. The stop moves; captains of published
plans are told.

### DELETE /api/me/ride-place?rideDate=2026-11-24&direction=dropoff  (student)
Back to the home location for that ride. Response 200: { "ok": true, "shiftCode": "Y" }

## 4. Plans (head only)

### GET /api/captains/eligible?date=2026-11-23&shiftCode=A
Captains who can drive that shift (for the swap-captain dropdown): documents verified,
licence valid, an active van, not on leave, not unavailable for the shift, and not
already driving this plan or another shift in the same direction that day.
Response 200: array of { id, fullName, phone, plate }.

### POST /api/plans/generate
Request:  { "date": "2026-11-23", "shiftCode": "A" }   one shift
          { "date": "2026-11-23" }                     the whole day
One shift: creates its draft, or rebuilds the existing draft (this discards manual edits),
using captains not busy on another shift of the same direction that day.
Response 200: a plan object (below). 409 PLAN_PUBLISHED if already published,
409 SHIFT_PASSED if the shift's time has passed.
Whole day: builds drafts for every shift of the day that is not published and has not
happened yet, planning the pickup shifts together and the drop-off shifts together, so
each captain goes to the shift whose students live nearest. Response 200: the day's
plan summaries (as GET /api/plans?date=). 409 CONFLICT if there is nothing to build.

### GET /api/plans?date=2026-11-23
Response 200: array of { planId, date, shiftCode, status, tripCount, riderCount, unplacedCount }.
Use it to show which shifts of the day already have a plan.

### GET /api/plans/:planId
Response 200: a plan object. Fields:
- planId, date, shiftCode, direction, campusTime, campus {lat, lng}, status ("draft" or "published"),
  generatedAt, publishedAt
- trips: array of { tripId, status, startTime, captain {id, fullName, phone},
  van {plate, capacity}, rideLimitMin, stops [ { stopId, order, plannedTime, status,
  student {id, fullName, phone, lat, lng, addressNote} } ] }
  lat, lng and addressNote are the student's home point and directions, for the route diagram.
  rideLimitMin is the longest ride this van should have (first pickup to class time, or class
  time to the last drop-off): 75, or 90 when one of its students lives in a far area.
- unplaced: array of { student {id, fullName, phone}, reason }
  reason is "no_location" or "not_enough_seats". An empty array means nobody is left out.

Editing (move, swap, publish) is refused with 409 SHIFT_PASSED once the shift's time has passed.

### POST /api/plans/:planId/move-student
Request:  { "studentId": 10, "toTripId": 12 }
Rules: target trip must have a free seat (else 409 CONFLICT). Draft plans only.
If studentId is currently unplaced, this places them. Response 200: the updated plan.

### POST /api/plans/:planId/swap-captain
Request:  { "tripId": 11, "newCaptainId": 3 }
newCaptainId must be in the eligible list. Draft plans only. Response 200: the updated plan.

### POST /api/plans/:planId/publish
Sends inbox messages to affected students and captains. Response 200: the updated plan.

## 5. Captain trips

### GET /api/me/trips?date=2026-11-23  (captain)
date defaults to today. Only published plans appear.
Response 200: array of trips. Each trip: tripId, planId, date, shiftCode, direction,
status, startTime, campusTime, campus {lat, lng}, van {plate}, stops [ { stopId, order, plannedTime, status,
student { id, fullName, phone, lat, lng, addressNote } } ].
lat and lng are the pickup point (pickup shifts) or dropoff point (dropoff shifts).
The Navigate button opens Google Maps with them. campus is the university's point,
used as the end of a pickup route and the start of a dropoff route.
cancelledStops: [ { plannedTime, student { id, fullName } } ]: students who cancelled after
the plan was published. They are not stops any more; the app tells the captain to skip them.
Each stop also has oneOffPlace: true when the student chose another place for this ride
(lat, lng and addressNote are then that place). delayMin: minutes late reported (0 = on time).

### PATCH /api/trip-stops/:stopId  (captain)
Request:  { "status": "picked_up" }     (allowed: "picked_up", "no_show", "pending" to undo a mistake)
Response 200: { "stopId": 101, "status": "picked_up" }

### POST /api/trips/:tripId/delay  (captain)
"Running late". Request: { "minutes": 10 }  (0 to 120; 0 = back on time)
Every student still waiting on the trip gets an inbox message.
Response 200: { "tripId": 11, "delayMin": 10, "told": 4 }

Marking a student no_show for the third time in a calendar month sends the head a message.

### PATCH /api/trips/:tripId  (captain)
Request:  { "status": "in_progress" }   (allowed: "in_progress", "completed")
Response 200: { "tripId": 11, "status": "in_progress" }

## 6. Inbox (all roles)

The frontend polls GET /api/me/notifications every 30 seconds for the unread badge.

### GET /api/me/notifications?limit=50
Response 200:
    { "unreadCount": 1, "items": [ { "id": 1, "message": "...", "planId": 11,
      "isRead": false, "createdAt": "2026-11-22T18:00:00Z" } ] }

### POST /api/me/notifications/:id/read    Response 200: { "ok": true }
### POST /api/me/notifications/read-all    Response 200: { "ok": true }

## 7. Head admin (head only)

All paths start with /api/admin and need the head role. Every change is written to the audit log.

### Users

#### GET /api/admin/users?role=captain&q=imran&active=true
All three filters are optional. role is student, captain or head; q matches name or phone.
Response 200: array of users, sorted by name. See "adminUsers" in mock-data.json. Fields:
id, fullName, phone, email, roles, isActive, mustChangePassword, locationSet,
locationRequestPending (true while a home location request waits), noShowsThisMonth, and
captain (null unless the user has the captain role):
{ verificationStatus (or null if no documents yet), licenceExpiry, licenceExpiresInDays,
  van { vanId, plate } or null, unavailableShifts ["A","B"] }

#### POST /api/admin/users
Request:
    { "fullName": "Student 17", "phone": "+923110000017", "email": null,
      "roles": ["student"], "tempPassword": "Welcome123" }
Rules: phone "+92" and 10 digits, unique (else 409 CONFLICT); roles not empty;
tempPassword 8 to 72 characters. The user must change it at first login.
Response 201: the user (same shape as one item of GET).

#### PATCH /api/admin/users/:id
Send only what changes:
    { "fullName": "...", "email": "...", "roles": ["captain"], "isActive": false,
      "unavailableShifts": ["A", "B"] }
unavailableShifts is for captains: shifts they never drive. Response 200: the user.
Rules: the head cannot deactivate themselves or remove their own head role (409 CONFLICT).
Deactivated users cannot log in and are left out of new plans.

#### POST /api/admin/users/:id/reset-password
Request: { "tempPassword": "Welcome123" }   Response 200: { "ok": true }
The user must change it again at the next login.

### Home location requests

#### GET /api/admin/location-requests?status=pending
status: pending (default), approved or declined. Response 200: array of
{ requestId, status, user { id, fullName, phone, roles }, current { lat, lng, addressNote },
  requested { lat, lng, mapsUrl, addressNote }, reason, createdAt, declineReason }

#### POST /api/admin/location-requests/:requestId/approve
Moves the home point now, and the person's planned stops at home with it. For a student,
every van they are already on must still fit them within its ride limit, else 409
CHANGE_NOT_POSSIBLE and nothing changes. The person is told. Response 200: { "ok": true }

#### POST /api/admin/location-requests/:requestId/decline
Request: { "reason": "Outside the service area" }. The person is told the reason.
Response 200: { "ok": true }

### Needs attention

#### GET /api/admin/attention
Everything waiting for the head, most urgent first:
    [ { "kind": "publish", "tone": "warning",
        "text": "Tue 8 Dec: shifts A, B are still in draft. Publish before Mon 7 Dec, 20:00.",
        "link": { "path": "/head", "date": "2026-12-08", "shift": "A" } } ]
kind: publish, unplaced, location_requests, documents, licence, no_shows, vans_short.
tone: danger, warning or info. link.path is a frontend page; date and shift are optional.

### Settings

#### GET /api/admin/settings
Response 200:
    { "maxRideMin": 75, "maxRideFarMin": 90, "pickupCutoffHours": 12, "dropoffCutoffHours": 5,
      "oneOffPlacesPerMonth": 2, "autoDraftTime": "12:00" }

#### PUT /api/admin/settings
Send only what changes, same fields. Ranges: maxRideMin 30-180, maxRideFarMin 30-240 (not
below maxRideMin), pickupCutoffHours 1-48, dropoffCutoffHours 1-24, oneOffPlacesPerMonth 0-10,
autoDraftTime "HH:MM". Response 200: all settings. They apply straight away.

### Vans needed

#### GET /api/admin/vans-needed?from=2026-11-23&days=5
For the next `days` working days (default 5, at most 10) from `from` (default today):
    { "typicalCapacity": 7, "mostVansNeeded": 7, "activeVans": 11,
      "days": [ { "date": "2026-11-23",
                  "shifts": [ { "shiftCode": "A", "direction": "pickup", "campusTime": "08:00",
                                "riders": 10, "noLocation": 1, "vansNeeded": 3 } ],
                  "pickup":  { "vansNeeded": 6, "captainsAvailable": 8, "short": 0 },
                  "dropoff": { "vansNeeded": 4, "captainsAvailable": 9, "short": 0 } } ] }
vansNeeded for a shift: enough seats for its riders and enough vans that no ride is over
the limit, with vans of typicalCapacity seats. For a direction it is the sum over its
shifts (a van does one shift per direction a day). captainsAvailable counts captains who
could drive at least one shift of that direction that day; short = how many are missing.

### Vans

#### GET /api/admin/vans
Response 200: array of { vanId, plate, capacity, ownership, isActive, captain {id, fullName} or null }.
ownership is "captain_owned" or "head_provided".

#### POST /api/admin/vans
Request:  { "plate": "FAKE-007", "capacity": 7, "ownership": "head_provided", "captainId": null }
Response 201: the van. 409 CONFLICT if the plate exists or the captain already has a van.

#### PATCH /api/admin/vans/:vanId
Send only what changes: { "capacity": 8, "ownership": "...", "captainId": 4, "isActive": true }
captainId null takes the van away from its captain. Response 200: the van.
A captain drives only with an active van of their own.

### Captain documents

#### GET /api/admin/captain-documents?status=pending
status is optional (pending, verified, rejected). The head sees the full numbers to check them.
Response 200: array of { captain {id, fullName, phone}, cnic, licenceNo, licenceExpiry,
licenceExpiresInDays, verificationStatus, rejectionReason, updatedAt }.

#### POST /api/admin/captain-documents/:captainId/verify
Response 200: { "verificationStatus": "verified" }. The captain gets an inbox message.

#### POST /api/admin/captain-documents/:captainId/reject
Request: { "reason": "Licence photo unreadable" }
Response 200: { "verificationStatus": "rejected" }. The captain gets an inbox message with the reason.

### Captain leaves

#### GET /api/admin/leaves?from=2026-12-01&to=2026-12-31
Both optional (default: today onward). Response 200: array of
{ leaveId, captain {id, fullName}, date, shiftCode (null = whole day), reason }.

#### POST /api/admin/leaves
Request: { "captainId": 3, "date": "2026-12-04", "shiftCode": null, "reason": "Family event" }
Response 201: { "leave": {...same as GET item...}, "affectedPlans": [ { planId, shiftCode, status } ] }
affectedPlans lists plans on that date where the captain already drives. A draft plan:
generate it again. A published plan: the captain still drives it, so arrange cover.
Error 400 DATE_IN_PAST.

#### DELETE /api/admin/leaves/:leaveId    Response 200: { "ok": true }

## Not in this version (planned later)

Terms management (the seed creates the term), licence reminders, audit log screen,
merge suggestions. (Ride changes are now decided automatically, so no head approvals.)
