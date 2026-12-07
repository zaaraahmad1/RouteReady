web development course project for HU Van service

-[ERD link](https://dbdiagram.io/d/HU_Van-6a9f7ea3ff72c756bc01cac2)

## Run the whole app (backend + frontend)

You need Node.js (LTS) and MySQL 8.0.16 or newer.

### 1. Database (once)

In MySQL (Workbench or the `mysql` command line), as root:

    CREATE DATABASE routeready;
    CREATE USER 'routeready'@'localhost' IDENTIFIED BY 'password';
    GRANT ALL ON routeready.* TO 'routeready'@'localhost';

### 2. Backend

    cd backend
    npm install
    cp .env.example .env

Edit `backend/.env`: set the MySQL user and password, and replace the two secrets.
Make each one with this command (run it twice, one value each):

    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

Then build the tables and the fake data, and start the API:

    npm run db:fresh      # WARNING: deletes all tables and rebuilds them
    npm run dev           # http://localhost:3000

API documentation (try every endpoint in the browser): http://localhost:3000/api/docs

### 3. Frontend (second terminal)

    cd frontend
    npm install
    cp .env.example .env  # VITE_USE_MOCK=false uses the real backend
    npm run dev           # http://localhost:5173

Set `VITE_USE_MOCK=true` in `frontend/.env` to use fake data without a backend.

### Test logins (password `Dev12345` for all)

| Phone | Who |
|---|---|
| 03000000001 | Hamid Head (head and captain) |
| 03000000002 | Imran Captain |
| 03000000003 | Bilal Captain (licence expires in 40 days, on leave tomorrow) |
| 03000000004 | Salman PartTime (drives drop-offs only) |
| 03000000005 / 03000000006 | Tariq Expired (licence expired) / Danish Pending (documents to check) |
| 03000000007 ... 03000000017 | Kashif, Nadeem, Rashid, Usman, Waqas, Junaid, Faisal, Asif, Zubair, Kamran, Shahid (captains) |
| 03110000001 ... 03110000030 | 30 students with homes around Karachi (Ayesha Siddiqui, Hamza Qureshi, ...) |
| 03110000031 | New Student (first login: must change password and set location) |

The fake data is set in Karachi: the campus point is Gulistan-e-Jauhar Block 18 and
students live from Clifton and DHA to Malir, so long trips can be tested. All names,
phone numbers and documents are fake.

New people are added by the head (contract section 7, `/api/admin/users`) with a temporary
password; at first login they change it and set their home location.

Demo flow: log in as the head. Drafts for the next working day are built automatically
(at 12:00, or straight away if the server starts later). Check shift A, then Publish.
Log in as a student (e.g. 03110000001, Ayesha Siddiqui) to see the assigned van, and as her captain to see the trip.
The Vans page shows how many vans the next five working days need.

## How planning works (backend/src/services)

- **Riders** for a date and shift: each student's weekly schedule, overridden by their
  ride changes for that date (cancel, change shift, extra ride).
- **Captains** who can drive: documents verified, licence valid on that date, an active
  van, not on leave, not marked unavailable for that shift. The head drives last.
  **A van and its captain do one pickup shift and one drop-off shift a day**, so all the
  pickup shifts of a day are planned together (and all the drop-off shifts), and each
  captain goes to the shift whose students live nearest their home.
- **Vans**: as few as the seats need, then one more free captain at a time while any
  ride is longer than its limit (first pickup to class time, or class time to the last
  drop-off): 1 h 15 min, or 1 h 30 min (the head can change both on the Settings page) when the van has a student from a far area (a home
  more than 30 minutes' drive from campus). Students are grouped by direction from campus (a "sweep" around the campus),
  so neighbours share a van, and each group goes to the captain living closest to it.
  If there are not enough seats, students who registered first keep theirs; the rest
  are listed as unplaced. If every free captain is used and a ride is still too long,
  the head's plan screen flags that van.
- **Stop order and times**: nearest-neighbour route from campus, then 2-opt to remove
  crossings (reversed for pickups, so the van ends at campus). Times use straight-line
  distance x 1.35 at 25 km/h, plus 4 minutes per stop; pickups aim to arrive 10 minutes
  before the shift. These numbers are in `backend/src/services/geo.js`.
- **Vans needed** (Vans page): for each shift, the vans its students need (seats and the
  ride limit); a day needs the sum over its pickup shifts, and over its drop-off shifts.
- **Students' changes** are decided automatically:
  - Ride changes close 12 h before a pickup shift and 5 h before a drop-off shift. After
    that a student can only cancel; the captain is told to skip the stop.
  - Another shift or an extra ride is accepted only if a van can take the student without
    any ride going over the limit (before a plan exists: a trial plan of the day). The
    student, the head and (once published) the captain are told; if not accepted, the
    student is told why.
  - For one ride, a student can be picked up from or dropped at another place (a friend's
    house): 2 rides a month, if a van can reach it within the limit. Home stays the same.
  - The home location is set at first login; moving it later is a request the head
    approves on the People page (the planned stops move with it, if the vans still fit).
  - Captains can report "running late"; waiting students are told, and students see their
    van's progress ("2 stops before yours"). A third no-show in a month is flagged to the head.
- **Needs attention** (top of the Daily plan): drafts to publish, unplaced students, location
  requests, documents, licences, no-shows and days short of captains, in one list.
- **Automatic jobs** (`backend/src/services/scheduler.js`, checked every minute): drafts for
  the next working day at 12:00, and a reminder to the head 2 hours before changes close
  for any shift still in draft. The head always publishes.

## Route maps

- The head's Daily plan has a **route diagram** of every van, one colour per van (the same colour
  as the van card). Pick a van to zoom to it and see each student's name and time.
- Each captain trip has **Open full route in Google Maps** (all stops not yet marked, in order, then
  campus for a pickup) and a **Show map** button with the same diagram for that trip.
- The diagram is drawn by the app (`frontend/src/ui/RouteMap.jsx`), so it needs no map service or
  internet. Distances are to scale and neighbourhood names come from each student's directions;
  lines join the stops in order and don't follow the roads.
- The campus point is `campus_lat` / `campus_lng` in the `app_settings` table.
