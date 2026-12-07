import { useEffect, useMemo, useState } from "react";
import { Badge, Banner, Button, EmptyState, LoadError, PageHeader, Skeleton, useLoad, useNow } from "../ui";
import { getRides, getShifts } from "../api/student";
import { getMe } from "../api/auth";
import { callLink, whatsappLink } from "../ui/links";
import { addDays, atTime, formatDayLong, formatMoment, formatRelativeDay, fromStamp, shiftPassed, todayISO } from "../ui/dates";
import { ChangeRideDialog, AddRideDialog } from "./RideDialogs";
import "./student.css";

/*
  My rides (onboarding 10.3): GET /api/me/rides for the next 14 days (the contract's
  maximum), shown one day at a time: Today, Tomorrow, or another day. On top, the next
  ride with its van, time and live progress once the captain sets off.
*/

const STATE = {
  scheduled: { tone: "neutral", label: "Scheduled" },
  assigned: { tone: "success", label: "Assigned" },
  unplaced: { tone: "warning", label: "Not placed" },
  cancelled: { tone: "danger", label: "Cancelled" },
};

// Whether a ride can still be changed right now. The server sends the deadline; the
// clock here keeps the card up to date while the page stays open.
function windowOf(ride, now) {
  const deadline = ride.changeDeadline ? fromStamp(ride.changeDeadline) : null;
  // Once the van has set off, nothing can be changed any more (call the captain instead).
  const started = Boolean(ride.assignment && ride.assignment.tripStatus && ride.assignment.tripStatus !== "planned");
  return {
    deadline,
    open: deadline ? now < deadline : !ride.passed,
    passed: shiftPassed(ride.date, ride.campusTime, now),
    started,
  };
}

// Hours between the deadline and the shift, per direction (the head's settings), worked
// out from the rides list so the "Add a ride" form can hide shifts that have closed.
function cutoffHours(rides) {
  const out = {};
  for (const r of rides) {
    if (!r.changeDeadline || out[r.direction] != null) continue;
    out[r.direction] = (atTime(r.date, r.campusTime) - fromStamp(r.changeDeadline)) / 3600_000;
  }
  return out;
}

// When the student needs to be ready: their stop time once assigned, else the shift time.
const readyAt = (r) => atTime(r.date, r.assignment?.plannedTime || r.campusTime);

// The van's progress, in words, for an assigned ride.
function liveStatus(ride) {
  const a = ride.assignment;
  if (!a) return null;
  const pickup = ride.direction === "pickup";
  if (a.stopStatus === "picked_up") return { tone: "success", text: pickup ? "You’re on board." : "You’ve been dropped off." };
  if (a.stopStatus === "no_show") return { tone: "danger", text: "Marked as no-show." };
  if (a.tripStatus === "in_progress") {
    if (a.stopsBefore === 0) return { tone: "info", text: pickup ? "You’re next. Be ready at the door." : "Your stop is next." };
    return { tone: "info", text: `Your van is on the way: ${a.stopsBefore} ${a.stopsBefore === 1 ? "stop" : "stops"} before yours.` };
  }
  if (a.tripStatus === "completed") return { tone: "neutral", text: "This trip is finished." };
  return null;
}

export default function RidesPage() {
  const now = useNow();
  const today = todayISO();
  const tomorrow = addDays(today, 1);
  const last = addDays(today, 13);
  const [pickedDay, setDay] = useState(null);
  const rides = useLoad(() => getRides(today, last), [today, last]);
  const shifts = useLoad(getShifts, []);
  const me = useLoad(getMe, []);
  const [changing, setChanging] = useState(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");

  const all = useMemo(() => rides.data || [], [rides.data]);
  const next = useMemo(
    () =>
      all
        .filter((r) => r.state !== "cancelled" && !shiftPassed(r.date, r.campusTime, now))
        .sort((a, b) => readyAt(a) - readyAt(b))[0] || null,
    [all, now]
  );
  const onTheWay = next?.assignment?.tripStatus === "in_progress";
  // Open on today while a ride of today is still to come, otherwise on tomorrow.
  const day = pickedDay ?? (all.some((r) => r.date === today && !shiftPassed(r.date, r.campusTime, now)) ? today : tomorrow);

  // Keep the van's progress fresh: every 20 s while it is on the way, else every minute.
  const { reload } = rides;
  useEffect(() => {
    const id = setInterval(() => !document.hidden && reload(), onTheWay ? 20_000 : 60_000);
    return () => clearInterval(id);
  }, [reload, onTheWay]);

  const dayRides = all
    .filter((r) => r.date === day)
    .sort((a, b) => (a.direction === b.direction ? 0 : a.direction === "pickup" ? -1 : 1));

  const done = (text) => {
    setChanging(null);
    setAdding(false);
    setNotice(text);
    rides.reload();
    me.reload();
  };
  const change = (r) => setChanging({ ...r, changesOpen: windowOf(r, now).open });

  return (
    <div className="student-page">
      <PageHeader
        title="My rides"
        subtitle="Your van and time appear once the head publishes the day’s plan."
        actions={
          <Button variant="secondary" onClick={() => setAdding(true)} disabled={!shifts.data}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            Add an extra ride
          </Button>
        }
      />

      {notice && (
        <Banner tone="success" action={<button type="button" className="link-button" onClick={() => setNotice("")}>Dismiss</button>}>
          {notice}
        </Banner>
      )}

      {rides.error ? (
        <LoadError message={rides.error} onRetry={rides.reload} />
      ) : !rides.data ? (
        <Skeleton lines={3} height={120} />
      ) : (
        <>
          {next && <NextRide ride={next} win={windowOf(next, now)} onChange={() => change(next)} />}

          <div className="day-picker" role="group" aria-label="Choose a day">
            <button type="button" className={`day-chip${day === today ? " is-on" : ""}`} onClick={() => setDay(today)}>
              Today
            </button>
            <button type="button" className={`day-chip${day === tomorrow ? " is-on" : ""}`} onClick={() => setDay(tomorrow)}>
              Tomorrow
            </button>
            <label className="day-other">
              <span className="sr-only">Another day</span>
              <input
                type="date"
                className="field-control"
                value={day}
                min={today}
                max={last}
                onChange={(e) => e.target.value && setDay(e.target.value)}
              />
            </label>
          </div>

          <section className="ride-day" aria-label={formatDayLong(day)}>
            <h2 className="ride-day-title">
              {formatRelativeDay(day)}
              {formatRelativeDay(day) !== formatDayLong(day) && <span>{formatDayLong(day)}</span>}
            </h2>
            {dayRides.length === 0 ? (
              <EmptyState title="No rides this day">
                Your weekly schedule has no ride on this day. Use “Add an extra ride” if you need one.
              </EmptyState>
            ) : (
              <div className="ride-list">
                {dayRides.map((r) => (
                  <RideCard key={`${r.date}|${r.direction}`} ride={r} win={windowOf(r, now)} onChange={() => change(r)} />
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {shifts.data && (
        <>
          <ChangeRideDialog
            ride={changing}
            shifts={shifts.data}
            places={me.data?.ridePlaces}
            onClose={() => setChanging(null)}
            onDone={done}
          />
          <AddRideDialog
            open={adding}
            shifts={shifts.data}
            rides={all}
            cutoffs={cutoffHours(all)}
            from={today}
            to={last}
            onClose={() => setAdding(false)}
            onDone={done}
          />
        </>
      )}
    </div>
  );
}

// The next ride, large: when to be ready, which van, and the van's progress.
function NextRide({ ride, win, onChange }) {
  const a = ride.assignment;
  const pickup = ride.direction === "pickup";
  const live = liveStatus(ride);
  return (
    <section className="next-ride card" aria-label="Your next ride">
      <div className="next-ride-head">
        <span className="next-ride-label">Your next ride</span>
        <span className="next-ride-when">
          {formatRelativeDay(ride.date)} · {pickup ? "Pickup" : "Drop-off"} · Shift {ride.shiftCode}
        </span>
      </div>

      {ride.state === "assigned" && a ? (
        <div className="next-ride-body">
          <div className="next-ride-time">
            <span className="text-caption">{pickup ? "Be ready at" : "Drop-off around"}</span>
            <span className="next-ride-clock">{a.plannedTime}</span>
            {a.delayMin > 0 && <Badge tone="warning">About {a.delayMin} min late</Badge>}
          </div>
          <div className="next-ride-van">
            <p className="ride-captain-name">{a.captain.fullName}</p>
            <p className="text-body-small">Van {a.van.plate} · stop {a.stopOrder}</p>
            {ride.place && <p className="text-body-small">At: {ride.place.addressNote || "the place you chose"}</p>}
          </div>
          <div className="ride-contact">
            <a className="contact-btn" href={callLink(a.captain.phone)} aria-label={`Call ${a.captain.fullName}`}>
              Call
            </a>
            <a className="contact-btn" href={whatsappLink(a.captain.phone)} target="_blank" rel="noreferrer" aria-label={`WhatsApp ${a.captain.fullName}`}>
              WhatsApp
            </a>
          </div>
        </div>
      ) : (
        <p className="next-ride-wait">
          {pickup ? `Arrive at campus ${ride.campusTime}.` : `Leave campus ${ride.campusTime}.`}{" "}
          {ride.state === "unplaced"
            ? "There was no seat for you in this plan. Contact the head of the van service."
            : "Your van and time appear once the head publishes the plan."}
        </p>
      )}

      {live && <p className={`next-ride-live tone-${live.tone}`}>{live.text}</p>}

      {!win.passed && !win.started && (
        <div className="next-ride-foot">
          <button type="button" className={`link-button${win.open ? "" : " link-danger"}`} onClick={onChange}>
            {win.open ? "Change this ride" : "Can’t make it? Cancel this ride"}
          </button>
          {win.deadline && (
            <span className="ride-deadline">
              Changes {win.open ? "close" : "closed"} {formatMoment(win.deadline)}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

function RideCard({ ride, win, onChange }) {
  const s = win.passed && ride.state !== "cancelled" ? { tone: "neutral", label: "Finished" } : STATE[ride.state] || STATE.scheduled;
  const a = ride.assignment;
  const pickup = ride.direction === "pickup";
  const ex = ride.exception;
  const live = liveStatus(ride);

  return (
    <article className={`ride card ride-${ride.state}${win.passed ? " ride-passed" : ""}`}>
      <div className="ride-top">
        <span className={`ride-dir ${pickup ? "is-pickup" : "is-dropoff"}`} aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {pickup ? <path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6" /> : <path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z" />}
          </svg>
        </span>
        <div className="ride-what">
          <p className="ride-title">
            {pickup ? "Pickup" : "Drop-off"} · Shift {ride.shiftCode}
          </p>
          <p className="text-body-small text-muted">
            {pickup ? `Arrive at campus ${ride.campusTime}` : `Leave campus ${ride.campusTime}`}
          </p>
        </div>
        <Badge tone={s.tone}>{s.label}</Badge>
      </div>

      {ex && ex.type !== "cancel" && (
        <p className="ride-note">{ex.type === "add" ? "Extra ride you added" : `You changed this ride to shift ${ex.newShiftCode}`}</p>
      )}
      {ride.place && ride.state !== "cancelled" && (
        <p className="ride-note">
          {pickup ? "Pickup from" : "Drop-off at"}: {ride.place.addressNote || "another place"} (this ride only)
        </p>
      )}

      {ride.state === "assigned" && a && (
        <div className="ride-detail">
          <div className="ride-time">
            <span className="text-caption text-muted">{pickup ? "Pickup at" : "Drop-off around"}</span>
            <span className="ride-clock">{a.plannedTime}</span>
            <span className="text-caption text-muted">Stop {a.stopOrder}</span>
          </div>
          <div className="ride-captain">
            <p className="ride-captain-name">{a.captain.fullName}</p>
            <p className="text-body-small text-muted">Van {a.van.plate}</p>
            {a.delayMin > 0 && !win.passed && <Badge tone="warning">About {a.delayMin} min late</Badge>}
          </div>
          <div className="ride-contact">
            <a className="contact-btn" href={callLink(a.captain.phone)} aria-label={`Call ${a.captain.fullName}`}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
              </svg>
              Call
            </a>
            <a
              className="contact-btn"
              href={whatsappLink(a.captain.phone)}
              target="_blank"
              rel="noreferrer"
              aria-label={`WhatsApp ${a.captain.fullName}`}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.4A8.5 8.5 0 1 1 21 12z" />
              </svg>
              WhatsApp
            </a>
          </div>
          {live && <p className={`ride-live tone-${live.tone}`}>{live.text}</p>}
        </div>
      )}

      {ride.state === "scheduled" && !win.passed && <p className="ride-hint">Waiting for the head to publish this day’s plan.</p>}
      {ride.state === "unplaced" && (
        <p className="ride-hint">There was no seat for you in this plan. Contact the head of the van service.</p>
      )}
      {ride.state === "cancelled" && <p className="ride-hint">You cancelled this ride.</p>}

      {!win.passed && !win.started && win.open && (
        <div className="ride-foot">
          <button type="button" className="link-button" onClick={onChange}>
            {ride.state === "cancelled" ? "Book this ride again" : "Change this ride"}
          </button>
          {win.deadline && <span className="ride-deadline">Changes close {formatMoment(win.deadline)}</span>}
        </div>
      )}
      {!win.passed && !win.started && !win.open && (
        <div className="ride-foot">
          {ride.state !== "cancelled" && (
            <button type="button" className="link-button link-danger" onClick={onChange}>
              Can’t make it? Cancel this ride
            </button>
          )}
          <span className="ride-deadline">Changes closed {formatMoment(win.deadline)}</span>
        </div>
      )}
    </article>
  );
}
