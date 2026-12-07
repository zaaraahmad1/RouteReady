import { useState } from "react";
import { Banner, Button, Dialog, SelectField, TextField } from "../ui";
import { clearRidePlace, createRideException, setRidePlace } from "../api/student";
import LocationForm from "./LocationForm";
import { addDays, atTime, formatDay, formatDayLong, isWeekend, weekdayOf } from "../ui/dates";
import friendlyError from "../ui/errors";

/*
  Ride change form (onboarding 10.4): POST /api/me/ride-exceptions, and a one-off place
  for this ride: PUT / DELETE /api/me/ride-place.
  - cancel:        no newShiftCode
  - change_shift:  newShiftCode with the same direction, running that weekday
  - add:           an extra ride, newShiftCode with the same direction
  A new request for the same date and direction replaces the old one.
*/

const shiftLabel = (s) => `${s.shiftCode} · ${s.direction === "pickup" ? `arrive ${s.campusTime}` : `leave ${s.campusTime}`}`;
const runsOn = (shifts, direction, date) =>
  shifts.filter((s) => s.direction === direction && s.weekdays.includes(weekdayOf(date)));
const errText = (err) => (friendlyError(err));

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function ChangeRideDialog({ ride, shifts, places, onClose, onDone }) {
  return (
    <Dialog open={Boolean(ride)} title={!ride ? "" : ride.changesOpen === false ? "Cancel this ride" : "Change this ride"} onClose={onClose}>
      {ride && (
        <ChangeRideForm key={`${ride.date}|${ride.direction}`} ride={ride} shifts={shifts} places={places} onClose={onClose} onDone={onDone} />
      )}
    </Dialog>
  );
}

function ChangeRideForm({ ride, shifts, places, onClose, onDone }) {
  const cancelled = ride.state === "cancelled";
  const late = ride.changesOpen === false; // past the deadline: only a cancel is possible
  const options = late
    ? []
    : runsOn(shifts, ride.direction, ride.date).filter((s) => cancelled || s.shiftCode !== ride.shiftCode);
  // Start on the gentlest choice: another shift, then another place; cancelling is never preselected
  // unless it is the only thing left to do.
  const [action, setAction] = useState(() => {
    if (cancelled) return "change_shift";
    if (late) return "cancel";
    if (options.length) return "change_shift";
    const leftNow = (places?.perMonth ?? 2) - (places?.used?.[ride.date.slice(0, 7)] ?? 0);
    return ride.place || leftNow > 0 ? "place" : "cancel";
  });
  const [shiftCode, setShiftCode] = useState(cancelled ? ride.shiftCode : options[0]?.shiftCode || "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const dir = ride.direction === "pickup" ? "pickup" : "drop-off";

  // One-off places: a few rides a month (counted in the month of the ride).
  const month = ride.date.slice(0, 7);
  const perMonth = places?.perMonth ?? 2;
  const used = places?.used?.[month] ?? 0;
  const left = Math.max(0, perMonth - used);
  const canPlace = Boolean(ride.place) || left > 0;
  const monthName = MONTHS[Number(month.slice(5)) - 1];

  async function backHome() {
    setError("");
    setSaving(true);
    try {
      await clearRidePlace(ride.date, ride.direction);
      onDone(`Your ${dir} on ${formatDay(ride.date)} is back at your home.`);
    } catch (err) {
      setError(errText(err));
      setSaving(false);
    }
  }

  async function submit() {
    setError("");
    setSaving(true);
    try {
      await createRideException({
        rideDate: ride.date,
        direction: ride.direction,
        exceptionType: action,
        newShiftCode: action === "cancel" ? undefined : shiftCode,
      });
      onDone(
        action === "cancel"
          ? `Your ${dir} on ${formatDay(ride.date)} is cancelled.${late ? " Your captain has been told." : ""}`
          : `Your ${dir} on ${formatDay(ride.date)} is now shift ${shiftCode}. It fits a van within the ride time limit.`
      );
    } catch (err) {
      setError(errText(err));
      setSaving(false);
    }
  }

  return (
    <>
      <p className="text-body-small text-muted">
        {ride.direction === "pickup" ? "Pickup" : "Drop-off"} on {formatDayLong(ride.date)}, shift {ride.shiftCode}.
        {!late && ride.state === "assigned" && " Your van is already planned: a new shift is accepted only if a van has a free seat and nobody’s ride gets too long."}
      </p>

      {late && (
        <Banner tone="warning" title="Changes for this ride have closed">
          You can still cancel it if you can’t make it. Your captain will be told to skip your stop.
        </Banner>
      )}

      {!cancelled && !late && (
        <fieldset className="choice-group">
          <legend className="sr-only">What do you want to do?</legend>
          <label className={`choice${action === "place" ? " is-on" : ""}${canPlace ? "" : " is-disabled"}`}>
            <input type="radio" name="action" checked={action === "place"} disabled={!canPlace} onChange={() => setAction("place")} />
            <span>
              <strong>{ride.direction === "pickup" ? "Get picked up somewhere else" : "Get dropped somewhere else"}</strong>
              <span className="text-body-small text-muted">
                {ride.place
                  ? `This ride already uses another place: ${ride.place.addressNote || "the place you chose"}.`
                  : canPlace
                    ? `Just for this ride, e.g. a friend’s or relative’s house. ${left} of ${perMonth} left for ${monthName}.`
                    : `You’ve used your ${perMonth} for ${monthName}.`}
              </span>
            </span>
          </label>
          <label className={`choice${action === "change_shift" ? " is-on" : ""}${options.length ? "" : " is-disabled"}`}>
            <input
              type="radio"
              name="action"
              checked={action === "change_shift"}
              disabled={!options.length}
              onChange={() => setAction("change_shift")}
            />
            <span>
              <strong>Change to another shift</strong>
              <span className="text-body-small text-muted">
                {options.length ? "Same day, a different time." : "No other shift runs that day."}
              </span>
            </span>
          </label>
          <label className={`choice${action === "cancel" ? " is-on" : ""}`}>
            <input type="radio" name="action" checked={action === "cancel"} onChange={() => setAction("cancel")} />
            <span>
              <strong>Cancel this ride</strong>
              <span className="text-body-small text-muted">You won’t be picked up or dropped off that day.</span>
            </span>
          </label>
        </fieldset>
      )}

      {action === "change_shift" && (
        <SelectField
          label={cancelled ? "Ride on shift" : "New shift"}
          value={shiftCode}
          onChange={(e) => setShiftCode(e.target.value)}
          options={options.map((s) => ({ value: s.shiftCode, label: shiftLabel(s) }))}
        />
      )}

      {action === "place" && (
        <>
          {ride.place && (
            <div>
              <Button variant="secondary" onClick={backHome} loading={saving}>
                Go back to my home for this ride
              </Button>
            </div>
          )}
          <LocationForm
            intro={`Where should the van ${ride.direction === "pickup" ? "pick you up" : "drop you"} on ${formatDayLong(ride.date)}? Your home location stays the same. It’s accepted if a van can reach it within the ride time limit.`}
            initial={ride.place}
            noteRequired
            oneOff
            submitLabel={ride.place ? "Use this new place" : "Use this place for this ride"}
            onSubmit={(p) => setRidePlace({ rideDate: ride.date, direction: ride.direction, ...p })}
            onSaved={(p) => onDone(`On ${formatDay(ride.date)} your ${dir} will be at: ${p.addressNote}.`)}
          />
          {error && <Banner tone="danger">{error}</Banner>}
          <div className="dialog-actions">
            <Button variant="secondary" onClick={onClose}>
              Keep it as it is
            </Button>
          </div>
        </>
      )}

      {action !== "place" && (
        <>
          {error && <Banner tone="danger">{error}</Banner>}
          <div className="dialog-actions">
            <Button variant="secondary" onClick={onClose}>
              Keep it as it is
            </Button>
            <Button variant={action === "cancel" ? "danger" : "primary"} onClick={submit} loading={saving}>
              {action === "cancel" ? (late ? "Cancel and tell my captain" : "Cancel ride") : cancelled ? "Book ride" : "Request this shift"}
            </Button>
          </div>
        </>
      )}
    </>
  );
}

export function AddRideDialog({ open, shifts, rides, cutoffs = {}, from, to, onClose, onDone }) {
  return (
    <Dialog open={open} title="Add an extra ride" onClose={onClose}>
      {open && <AddRideForm shifts={shifts} rides={rides} cutoffs={cutoffs} from={from} to={to} onClose={onClose} onDone={onDone} />}
    </Dialog>
  );
}

function AddRideForm({ shifts, rides, cutoffs, from, to, onClose, onDone }) {
  const [date, setDate] = useState(() => {
    let d = from;
    while (isWeekend(d)) d = addDays(d, 1);
    return d;
  });
  const [direction, setDirection] = useState("pickup");
  // Shifts whose change deadline has not passed yet (12 h before a pickup, 5 h before a
  // drop-off unless the head set other times).
  const stillOpen = (s) => {
    const hours = cutoffs[s.direction] ?? (s.direction === "pickup" ? 12 : 5);
    return new Date() < new Date(atTime(date, s.campusTime).getTime() - hours * 3600_000);
  };
  const running = isWeekend(date) ? [] : runsOn(shifts, direction, date);
  const options = running.filter(stillOpen);
  const [shiftCode, setShiftCode] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const chosen = options.some((s) => s.shiftCode === shiftCode) ? shiftCode : options[0]?.shiftCode || "";
  const existing = rides.find((r) => r.date === date && r.direction === direction && r.state !== "cancelled");

  async function submit() {
    setError("");
    if (isWeekend(date)) return setError("The van service doesn’t run at weekends. Pick a weekday.");
    if (existing) {
      return setError(
        `You already have a ${direction === "pickup" ? "pickup" : "drop-off"} that day. Use “Cancel or change shift” on that ride instead.`
      );
    }
    setSaving(true);
    try {
      await createRideException({ rideDate: date, direction, exceptionType: "add", newShiftCode: chosen });
      onDone(`Extra ${direction === "pickup" ? "pickup" : "drop-off"} added for ${formatDay(date)}, shift ${chosen}.`);
    } catch (err) {
      setError(errText(err));
      setSaving(false);
    }
  }

  return (
    <>
      <p className="text-body-small text-muted">
        For a day that isn’t in your weekly schedule, or a one-off extra trip. It’s accepted if a van can take you without
        anyone’s ride getting too long.
      </p>
      <TextField
        label="Day"
        type="date"
        min={from}
        max={to}
        value={date}
        onChange={(e) => e.target.value && setDate(e.target.value)}
        help={isWeekend(date) ? undefined : formatDayLong(date)}
        error={isWeekend(date) ? "The van service doesn’t run at weekends." : undefined}
      />
      <fieldset className="choice-group choice-row">
        <legend className="field-label">Direction</legend>
        {[
          ["pickup", "Pickup to campus"],
          ["dropoff", "Drop-off from campus"],
        ].map(([v, l]) => (
          <label key={v} className={`choice choice-compact${direction === v ? " is-on" : ""}`}>
            <input type="radio" name="direction" checked={direction === v} onChange={() => setDirection(v)} />
            <span>
              <strong>{l}</strong>
            </span>
          </label>
        ))}
      </fieldset>
      {running.length > 0 && options.length === 0 && (
        <p className="field-error">It’s too late to add a {direction === "pickup" ? "pickup" : "drop-off"} on this day.</p>
      )}
      {options.length > 0 && (
        <SelectField
          label="Shift"
          value={chosen}
          onChange={(e) => setShiftCode(e.target.value)}
          options={options.map((s) => ({ value: s.shiftCode, label: shiftLabel(s) }))}
        />
      )}
      {error && <Banner tone="danger">{error}</Banner>}
      <div className="dialog-actions">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit} loading={saving} disabled={!chosen}>
          Add ride
        </Button>
      </div>
    </>
  );
}
