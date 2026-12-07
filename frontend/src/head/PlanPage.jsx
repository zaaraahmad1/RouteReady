import { useEffect, useMemo, useState } from "react";
import { Badge, Banner, Button, Dialog, EmptyState, LoadError, PageHeader, RouteMap, Skeleton, useLoad, useNow } from "../ui";
import { ROUTE_COLORS, areaOf } from "../ui/routes";
import { getShifts } from "../api/student";
import { generateDay, generatePlan, getEligibleCaptains, getPlan, getPlans, moveStudent, publishPlan, swapCaptain } from "../api/head";
import { getAttention, getSettings } from "../api/admin";
import { Link, useSearchParams } from "react-router-dom";
import { addDays, atTime, formatDayLong, formatMoment, isWeekend, nextWeekday, shiftPassed, todayISO, weekdayOf } from "../ui/dates";
import "./plan.css";
import friendlyError from "../ui/errors";

const REASON = {
  no_location: "No home location set",
  not_enough_seats: "Not enough seats in the vans",
};

// Longest ride for a van: the server sends rideLimitMin (75 min, or 90 when the van has
// a student from a far area). 75 if an older server leaves it out.
const limitOf = (trip) => trip.rideLimitMin ?? 75;
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const durationText = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m} min`);

// Minutes students spend in the van: first pickup to class time, or class time to the last drop-off.
function rideMinutes(trip, plan) {
  if (!trip.stops.length) return 0;
  return plan.direction === "pickup"
    ? toMin(plan.campusTime) - toMin(trip.stops[0].plannedTime)
    : toMin(trip.stops[trip.stops.length - 1].plannedTime) - toMin(plan.campusTime);
}

const shiftWhen = (s) => (s.direction === "pickup" ? `Pickup · arrive ${s.campusTime}` : `Dropoff · leave ${s.campusTime}`);

const initials = (name) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

const stamp = (iso) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// The day the page opens on: today while a shift of today is still to come, otherwise
// the next working day.
function firstOpenDay(shifts, now) {
  const today = todayISO();
  const runsToday = shifts.filter((s) => s.weekdays.includes(weekdayOf(today)));
  if (!isWeekend(today) && runsToday.some((s) => !shiftPassed(today, s.campusTime, now))) return today;
  return nextWeekday(addDays(today, 1));
}

// When students can no longer change rides on a shift (Settings page: hours before it).
function deadlineOf(date, shift, settings) {
  if (!settings) return null;
  const hours = shift.direction === "pickup" ? settings.pickupCutoffHours : settings.dropoffCutoffHours;
  return new Date(atTime(date, shift.campusTime).getTime() - hours * 3600_000);
}

export default function PlanPage() {
  const now = useNow();
  // A link from "Needs attention" can open a given day and shift: /head?date=...&shift=...
  const [params] = useSearchParams();
  const [pickedDate, setPickedDate] = useState(params.get("date"));
  const [pickedShift, setPickedShift] = useState(params.get("shift"));
  const linked = `${params.get("date")}|${params.get("shift")}`;
  const [lastLink, setLastLink] = useState(linked);
  if (linked !== lastLink) {
    setLastLink(linked);
    setPickedDate(params.get("date"));
    setPickedShift(params.get("shift"));
  }
  const [version, setVersion] = useState(0); // bumped when the whole day is rebuilt
  const [dayBusy, setDayBusy] = useState(false);
  const [dayError, setDayError] = useState("");
  const [dayNotice, setDayNotice] = useState("");
  const [confirmDay, setConfirmDay] = useState(false);

  const shifts = useLoad(getShifts, []);
  const settings = useLoad(getSettings, []);
  const date = pickedDate ?? (shifts.data ? firstOpenDay(shifts.data, now) : null);
  const summaries = useLoad(() => (date ? getPlans(date) : Promise.resolve([])), [date]);

  // Drafts can appear by themselves (built automatically each day), so keep the list fresh.
  const { reload: reloadSummaries } = summaries;
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) reloadSummaries();
    }, 60_000);
    return () => clearInterval(id);
  }, [reloadSummaries]);

  // Shifts that run on the chosen weekday (D only on Tuesday and Thursday)
  const dayShifts = useMemo(
    () => (shifts.data && date ? shifts.data.filter((s) => s.weekdays.includes(weekdayOf(date))) : []),
    [shifts.data, date]
  );
  const upcoming = dayShifts.find((s) => !shiftPassed(date, s.campusTime, now));
  const shift = dayShifts.find((s) => s.shiftCode === pickedShift) || upcoming || dayShifts[0];
  const summaryOf = (code) => (summaries.data || []).find((p) => p.shiftCode === code);
  const summary = shift && summaryOf(shift.shiftCode);

  // Shifts the "whole day" button would (re)build: not finished, not published.
  const buildable = dayShifts.filter(
    (s) => !shiftPassed(date, s.campusTime, now) && summaryOf(s.shiftCode)?.status !== "published"
  );
  const draftsToReplace = buildable.filter((s) => summaryOf(s.shiftCode));

  async function buildDay() {
    setConfirmDay(false);
    setDayBusy(true);
    setDayError("");
    setDayNotice("");
    try {
      const list = await generateDay(date);
      summaries.setData(list);
      setVersion((v) => v + 1);
      setDayNotice(`Drafts built for ${buildable.map((s) => s.shiftCode).join(", ")}. Check each shift, then publish it.`);
    } catch (err) {
      setDayError(friendlyError(err));
    } finally {
      setDayBusy(false);
    }
  }
  const askBuildDay = () => (draftsToReplace.length ? setConfirmDay(true) : buildDay());

  if (shifts.error) return <LoadError message={shifts.error} onRetry={shifts.reload} />;
  if (!date) return <Skeleton lines={3} height={120} />;

  return (
    <div className="plan-page">
      <PageHeader
        title="Daily plan"
        subtitle="Pick a day and a shift, check the draft, adjust it if needed, then publish it to students and captains."
      />

      <NeedsAttention version={version} />

      <section className="plan-controls card" aria-label="Choose a day and shift">
        <div className="plan-day-row">
          <label className="plan-date">
            <span className="text-label">Day</span>
            <input
              type="date"
              value={date}
              min={todayISO()}
              onChange={(e) => {
                if (!e.target.value) return;
                setPickedDate(e.target.value);
                setPickedShift(null);
                setDayNotice("");
                setDayError("");
              }}
              className="field-control"
            />
            <span className="plan-date-long">{formatDayLong(date)}</span>
          </label>
          {!isWeekend(date) && buildable.length > 0 && (
            <div className="plan-day-actions">
              <Button variant={summaries.data?.length ? "secondary" : "primary"} onClick={askBuildDay} loading={dayBusy}>
                {summaries.data?.length ? "Rebuild the day’s drafts" : "Build drafts for the whole day"}
              </Button>
              <p className="text-caption text-muted">
                Plans all shifts together, so each van does at most one pickup and one drop-off.
                {settings.data && ` Drafts for the next working day also build by themselves at ${settings.data.autoDraftTime}.`}
              </p>
            </div>
          )}
        </div>

        <div className="plan-shifts" role="radiogroup" aria-label="Shift">
          {isWeekend(date) ? (
            <p className="text-body-small text-muted">The van service doesn’t run at weekends. Pick a weekday.</p>
          ) : shifts.loading && !shifts.data ? (
            <Skeleton lines={1} height={64} />
          ) : (
            dayShifts.map((s) => {
              const p = summaryOf(s.shiftCode);
              const selected = s.shiftCode === shift?.shiftCode;
              const done = shiftPassed(date, s.campusTime, now);
              const status = p ? (p.status === "published" ? "Published" : "Draft") : "No plan";
              return (
                <button
                  key={s.shiftCode}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`shift-chip${selected ? " is-selected" : ""}${done ? " is-finished" : ""}`}
                  onClick={() => setPickedShift(s.shiftCode)}
                >
                  <span className="shift-code">{s.shiftCode}</span>
                  <span className="shift-meta">
                    <span className="shift-when">{shiftWhen(s)}</span>
                    <span className={`shift-state state-${done ? "finished" : p ? p.status : "none"}`}>
                      {done ? `Finished${p ? ` · ${status}` : ""}` : status}
                      {p && !done ? ` · ${p.riderCount} ${p.riderCount === 1 ? "rider" : "riders"}` : ""}
                      {p?.unplacedCount && !done ? ` · ${p.unplacedCount} unplaced` : ""}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </section>

      {dayError && <Banner tone="danger" title="Couldn’t build the drafts">{dayError}</Banner>}
      {dayNotice && !dayError && <Banner tone="success">{dayNotice}</Banner>}
      {summaries.error && <LoadError message={summaries.error} onRetry={summaries.reload} />}

      {!isWeekend(date) && shift && summaries.data && (
        <PlanView
          key={`${date}|${shift.shiftCode}|${version}`}
          date={date}
          shift={shift}
          planId={summary?.planId ?? null}
          passed={shiftPassed(date, shift.campusTime, now)}
          deadline={deadlineOf(date, shift, settings.data)}
          now={now}
          onChanged={summaries.reload}
          onBuildDay={buildable.length ? askBuildDay : null}
        />
      )}
      {!isWeekend(date) && !summaries.data && !summaries.error && <Skeleton lines={2} height={180} />}

      <Dialog
        open={confirmDay}
        title="Rebuild the day’s drafts?"
        onClose={() => setConfirmDay(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDay(false)}>
              Keep my changes
            </Button>
            <Button variant="danger" onClick={buildDay}>
              Rebuild drafts
            </Button>
          </>
        }
      >
        <p>
          Shifts {buildable.map((s) => s.shiftCode).join(", ")} are planned again from the latest schedules and ride changes.
          Students you moved or captains you swapped in {draftsToReplace.length === 1 ? "that draft" : "those drafts"} will be
          lost. Published shifts aren’t touched.
        </p>
      </Dialog>
    </div>
  );
}

function PlanView({ date, shift, planId, passed, deadline, now, onChanged, onBuildDay }) {
  const [created, setCreated] = useState(null); // a plan generated on this screen
  const plan = useLoad(() => (planId ? getPlan(planId) : Promise.resolve(created)), [planId]);
  const [captains, setCaptains] = useState([]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(null); // "rebuild" | "publish" | null

  const p = plan.data;
  const isDraft = p?.status === "draft";
  const editable = isDraft && !passed; // a shift that has happened is history
  const changesClosed = deadline && now >= deadline;

  // The swap-captain dropdown needs the captains who can drive this shift
  useEffect(() => {
    if (!isDraft) return;
    let live = true;
    getEligibleCaptains(date, shift.shiftCode)
      .then((list) => live && setCaptains(list))
      .catch(() => live && setCaptains([]));
    return () => {
      live = false;
    };
  }, [isDraft, date, shift.shiftCode]);

  async function act(fn, successText) {
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const updated = await fn();
      plan.setData(updated);
      setCreated(updated);
      if (successText) setNotice(successText);
      onChanged();
    } catch (err) {
      setActionError(friendlyError(err));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  const generate = () => act(() => generatePlan(date, shift.shiftCode), p ? "Draft rebuilt." : "Draft plan generated.");
  const publish = () =>
    act(() => publishPlan(p.planId), "Plan published. Students and captains have been sent an inbox message.");
  const move = (studentId, toTripId, name, plate) =>
    act(() => moveStudent(p.planId, studentId, toTripId), `${name} moved to ${plate}.`);
  const swap = (tripId, captainId) => {
    const c = captains.find((x) => x.id === captainId);
    return act(() => swapCaptain(p.planId, tripId, captainId), `${c?.fullName ?? "Captain"} now drives this van.`);
  };

  if (plan.loading && !p) return <Skeleton lines={2} height={180} />;
  if (plan.error) return <LoadError message={plan.error} onRetry={plan.reload} />;

  if (!p && passed) {
    return (
      <EmptyState title={`Shift ${shift.shiftCode} has finished`}>
        {shiftWhen(shift)} on {formatDayLong(date)}. No plan was made for it.
      </EmptyState>
    );
  }

  if (!p) {
    return (
      <>
        {actionError && <Banner tone="danger" title="Couldn’t generate the plan">{actionError}</Banner>}
        <EmptyState
          title={`No plan for shift ${shift.shiftCode} yet`}
          action={
            <div className="plan-empty-actions">
              {onBuildDay && <Button onClick={onBuildDay}>Build drafts for the whole day</Button>}
              <Button variant={onBuildDay ? "secondary" : "primary"} onClick={generate} loading={busy}>
                Only shift {shift.shiftCode}
              </Button>
            </div>
          }
        >
          {shiftWhen(shift)} on {formatDayLong(date)}. A draft is built from students’ schedules and ride changes, using
          captains not already driving another {shift.direction === "pickup" ? "pickup" : "drop-off"} shift that day.
          Nothing is sent until you publish.
        </EmptyState>
      </>
    );
  }

  const riders = p.trips.reduce((n, t) => n + t.stops.length, 0);
  const longTrips = p.trips.filter((t) => rideMinutes(t, p) > limitOf(t));

  return (
    <section className="plan" aria-label={`Plan for shift ${p.shiftCode}`}>
      <div className="plan-bar card">
        <div className="plan-bar-info">
          <div className="plan-bar-title">
            <h2 className="text-h2">
              Shift {p.shiftCode} · {p.direction === "pickup" ? "Pickup" : "Dropoff"}
            </h2>
            {isDraft ? <Badge tone="info">Draft</Badge> : <Badge tone="success">Published</Badge>}
          </div>
          <p className="text-body-small text-muted">
            {p.direction === "pickup" ? `Arrive at campus ${p.campusTime}` : `Leave campus ${p.campusTime}`} ·{" "}
            {p.trips.length} {p.trips.length === 1 ? "van" : "vans"} · {riders} {riders === 1 ? "rider" : "riders"}
            {p.unplaced.length > 0 && ` · ${p.unplaced.length} unplaced`}
          </p>
          <p className="text-caption text-muted">
            {isDraft ? `Generated ${stamp(p.generatedAt)}` : `Published ${stamp(p.publishedAt)} · read-only`}
            {passed ? " · shift finished" : deadline ? ` · ride changes ${changesClosed ? "closed" : "close"} ${formatMoment(deadline)}` : ""}
          </p>
        </div>
        {editable && (
          <div className="plan-bar-actions">
            <Button variant="secondary" onClick={() => setConfirm("rebuild")} disabled={busy}>
              Rebuild draft
            </Button>
            <Button onClick={() => setConfirm("publish")} disabled={busy}>
              Publish plan
            </Button>
          </div>
        )}
      </div>

      {actionError && (
        <Banner tone="danger" title="That didn’t work">
          {actionError}
        </Banner>
      )}
      {notice && !actionError && <Banner tone="success">{notice}</Banner>}
      {editable && changesClosed && (
        <Banner tone="warning" title="Students can no longer change this shift">
          Ride changes closed {formatMoment(deadline)}. Publish the plan now so students and captains get their vans and times.
        </Banner>
      )}

      {p.unplaced.length > 0 && (
        <Banner
          tone="warning"
          title={`${p.unplaced.length} ${p.unplaced.length === 1 ? "student couldn’t" : "students couldn’t"} be placed`}
        >
          <ul className="unplaced-list">
            {p.unplaced.map((u) => (
              <li key={u.student.id}>
                <span className="unplaced-name">{u.student.fullName}</span>
                <span className="unplaced-reason">{REASON[u.reason] || u.reason}</span>
                {editable && (
                  <MoveSelect
                    label={`Place ${u.student.fullName} in a van`}
                    placeholder="Place in a van…"
                    trips={p.trips}
                    disabled={busy}
                    onMove={(tripId, plate) => move(u.student.id, tripId, u.student.fullName, plate)}
                  />
                )}
              </li>
            ))}
          </ul>
        </Banner>
      )}

      {longTrips.length > 0 && (
        <Banner tone="warning" title={`${longTrips.length} ${longTrips.length === 1 ? "van is" : "vans are"} over the ride limit`}>
          {longTrips.map((t) => `${t.van.plate} (${durationText(rideMinutes(t, p))}, limit ${durationText(limitOf(t))})`).join(", ")}. Rebuild the draft if another
          captain has become free, or move students between vans. If every captain is in use, the service needs another van.
        </Banner>
      )}

      <PlanMap plan={p} />

      <div className="trips">
        {p.trips.map((t, i) => (
          <TripColumn
            key={t.tripId}
            trip={t}
            color={ROUTE_COLORS[i % ROUTE_COLORS.length]}
            plan={p}
            isDraft={editable}
            busy={busy}
            captains={captains}
            onMove={move}
            onSwap={swap}
          />
        ))}
      </div>

      <Dialog
        open={confirm === "publish"}
        title="Publish this plan?"
        onClose={() => setConfirm(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Not yet
            </Button>
            <Button onClick={publish} loading={busy}>
              Publish plan
            </Button>
          </>
        }
      >
        <p>
          Students and captains on this shift get an inbox message with their van and time. After publishing, the plan
          can’t be changed.
        </p>
        {p.unplaced.length > 0 && (
          <Banner tone="warning">
            {p.unplaced.length} {p.unplaced.length === 1 ? "student is" : "students are"} still unplaced and won’t get a
            ride.
          </Banner>
        )}
      </Dialog>

      <Dialog
        open={confirm === "rebuild"}
        title="Rebuild the draft?"
        onClose={() => setConfirm(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Keep my changes
            </Button>
            <Button variant="danger" onClick={generate} loading={busy}>
              Rebuild draft
            </Button>
          </>
        }
      >
        <p>This builds the plan again from the latest schedules and ride changes. Any students you moved or captains you swapped will be lost.</p>
      </Dialog>
    </section>
  );
}

/* Every van's route on one map, in the same colours as the van cards below. */
function PlanMap({ plan }) {
  const [open, setOpen] = useState(true);
  const routes = useMemo(
    () =>
      plan.trips.map((t, i) => ({
        id: t.tripId,
        label: `${t.van.plate} · ${t.captain.fullName}`,
        color: ROUTE_COLORS[i % ROUTE_COLORS.length],
        stops: t.stops.map((s) => ({
          order: s.order,
          name: s.student.fullName,
          time: `${plan.direction === "pickup" ? "Pickup" : "Drop-off"} ${s.plannedTime}`,
          lat: s.student.lat,
          lng: s.student.lng,
          area: areaOf(s.student.addressNote),
          done: s.status === "picked_up" || s.status === "no_show",
        })),
      })),
    [plan]
  );
  if (!plan.trips.length) return null;

  return (
    <section className="plan-map card" aria-label="Route map">
      <div className="plan-map-head">
        <h3 className="text-h3">Route map</h3>
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Hide map" : "Show map"}
        </Button>
      </div>
      {open && (
        <RouteMap
          routes={routes}
          campus={plan.campus}
          direction={plan.direction}
          height={460}
          selectable
          label={`Map of ${plan.trips.length} van routes for shift ${plan.shiftCode}`}
        />
      )}
    </section>
  );
}

function TripColumn({ trip, color, plan, isDraft, busy, captains, onMove, onSwap }) {
  const used = trip.stops.length;
  const cap = trip.van.capacity;
  const others = plan.trips.filter((t) => t.tripId !== trip.tripId);
  const ride = rideMinutes(trip, plan);

  return (
    <article className="trip card" aria-label={`Van ${trip.van.plate}`} style={{ "--route-color": color }}>
      <header className="trip-head">
        <div>
          <p className="trip-plate">
            <span className="trip-swatch" aria-hidden="true" />
            {trip.van.plate}
          </p>
          <p className="text-caption text-muted">
            {plan.direction === "pickup" ? "Leaves" : "Leaves campus"} {trip.startTime}
            {ride > 0 && ` · ride ${durationText(ride)}`}
          </p>
          {ride > limitOf(trip) && <Badge tone="warning">Over {durationText(limitOf(trip))}</Badge>}
        </div>
        <div className="trip-seats" aria-label={`${used} of ${cap} seats used`}>
          <span>
            {used} / {cap} seats
          </span>
          <span className="seat-bar">
            <span style={{ width: `${Math.min(100, (used / cap) * 100)}%` }} className={used >= cap ? "is-full" : ""} />
          </span>
        </div>
      </header>

      <div className="trip-captain">
        <span className="captain-avatar" aria-hidden="true">
          {initials(trip.captain.fullName)}
        </span>
        <div className="captain-info">
          <span className="text-caption text-muted">Captain</span>
          {isDraft && captains.length > 0 ? (
            <select
              className="inline-select"
              value={trip.captain.id}
              disabled={busy}
              onChange={(e) => onSwap(trip.tripId, Number(e.target.value))}
              aria-label={`Captain for ${trip.van.plate}`}
            >
              {!captains.some((c) => c.id === trip.captain.id) && (
                <option value={trip.captain.id}>{trip.captain.fullName}</option>
              )}
              {captains.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.fullName} ({c.plate})
                </option>
              ))}
            </select>
          ) : (
            <span className="captain-name">{trip.captain.fullName}</span>
          )}
        </div>
      </div>

      {trip.stops.length === 0 ? (
        <p className="trip-empty">No students in this van.</p>
      ) : (
        <ol className="stops">
          {trip.stops.map((s) => (
            <li key={s.stopId} className="stop">
              <span className="stop-order">{s.order}</span>
              <div className="stop-main">
                <span className="stop-name">{s.student.fullName}</span>
                <span className="text-caption text-muted">
                  {plan.direction === "pickup" ? "Pickup" : "Drop-off"} {s.plannedTime}
                </span>
              </div>
              {isDraft ? (
                others.length > 0 && (
                  <MoveSelect
                    label={`Move ${s.student.fullName} to another van`}
                    placeholder="Move…"
                    trips={others}
                    disabled={busy}
                    compact
                    onMove={(tripId, plate) => onMove(s.student.id, tripId, s.student.fullName, plate)}
                  />
                )
              ) : (
                <StopStatus status={s.status} />
              )}
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

function StopStatus({ status }) {
  if (status === "picked_up") return <Badge tone="success">Picked up</Badge>;
  if (status === "no_show") return <Badge tone="danger">No-show</Badge>;
  return <Badge>Pending</Badge>;
}

/* A dropdown of vans; full vans are listed but can't be chosen (the contract needs a free seat). */
function MoveSelect({ trips, onMove, disabled, label, placeholder, compact }) {
  return (
    <select
      className={`inline-select${compact ? " is-compact" : ""}`}
      value=""
      disabled={disabled}
      aria-label={label}
      onChange={(e) => {
        const t = trips.find((x) => x.tripId === Number(e.target.value));
        if (t) onMove(t.tripId, t.van.plate);
      }}
    >
      <option value="" disabled>
        {placeholder}
      </option>
      {trips.map((t) => {
        const full = t.stops.length >= t.van.capacity;
        return (
          <option key={t.tripId} value={t.tripId} disabled={full}>
            {t.van.plate} · {full ? "full" : `${t.van.capacity - t.stops.length} free`}
          </option>
        );
      })}
    </select>
  );
}

/* Everything waiting for the head, in one list (GET /api/admin/attention). */
function NeedsAttention({ version }) {
  const list = useLoad(getAttention, [version]);
  const [open, setOpen] = useState(true);
  const { reload } = list;
  useEffect(() => {
    const id = setInterval(() => !document.hidden && reload(), 60_000);
    return () => clearInterval(id);
  }, [reload]);

  if (!list.data) return null;
  if (!list.data.length) {
    return <Banner tone="success">All clear: nothing is waiting for you.</Banner>;
  }
  const href = (l) => (l.date ? `${l.path}?date=${l.date}${l.shift ? `&shift=${l.shift}` : ""}` : l.path);
  return (
    <section className="card attention" aria-labelledby="attention-title">
      <button type="button" className="attention-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <h2 id="attention-title" className="text-h3">
          Needs attention · {list.data.length}
        </h2>
        <span className="text-caption text-muted">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <ul className="attention-list">
          {list.data.map((it, i) => (
            <li key={i} className={`attention-item tone-${it.tone}`}>
              <span className="attention-dot" aria-hidden="true" />
              <Link to={href(it.link)}>{it.text}</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
