import { Badge, Banner, LoadError, Skeleton, useLoad } from "../ui";
import { getVansNeeded } from "../api/admin";
import { formatRelativeDay, todayISO } from "../ui/dates";

/*
  How many vans the next working days need, from students' schedules and ride changes.
  A van and its captain do one pickup shift and one drop-off shift a day, so the pickups
  of a day need (vans for A + vans for B + ...) captains, and the same for drop-offs.
  Each shift needs enough seats, and enough vans that no ride goes over the time limit.
*/
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export default function VansNeeded() {
  const report = useLoad(() => getVansNeeded(todayISO(), 5), []);

  if (report.error) return <LoadError message={report.error} onRetry={report.reload} />;
  if (!report.data) return <Skeleton lines={2} height={120} />;

  const { days, mostVansNeeded, activeVans, typicalCapacity } = report.data;
  const shortDays = days.filter((d) => d.pickup.short || d.dropoff.short);

  return (
    <section className="card vans-needed" aria-labelledby="vans-needed-title">
      <div className="vans-needed-head">
        <h2 id="vans-needed-title" className="text-h2">
          Vans needed
        </h2>
        <p className="text-body-small text-muted">
          The busiest of the next {days.length} working days needs {plural(mostVansNeeded, "van", "vans")}. You have{" "}
          {plural(activeVans, "active van", "active vans")} with a captain. Counted with {typicalCapacity} seats a van, a van
          doing one pickup and one drop-off shift a day.
        </p>
      </div>

      {shortDays.length > 0 ? (
        <Banner tone="warning" title="Not enough captains on some days">
          {shortDays
            .map((d) => {
              const parts = [];
              if (d.pickup.short) parts.push(`${d.pickup.short} more for pickups`);
              if (d.dropoff.short) parts.push(`${d.dropoff.short} more for drop-offs`);
              return `${formatRelativeDay(d.date)}: ${parts.join(", ")}`;
            })
            .join(" · ")}
          . Students who don’t fit are left unplaced. Add a van and captain, or move a captain’s leave.
        </Banner>
      ) : (
        <Banner tone="success">There are enough captains for every shift of these days.</Banner>
      )}

      <ul className="vans-days">
        {days.map((d) => (
          <li key={d.date} className="vans-day">
            <div className="vans-day-head">
              <strong>{formatRelativeDay(d.date)}</strong>
              {d.pickup.short || d.dropoff.short ? <Badge tone="warning">Short</Badge> : <Badge tone="success">Covered</Badge>}
            </div>
            {["pickup", "dropoff"].map((dir) => {
              const sum = d[dir];
              const shifts = d.shifts.filter((s) => s.direction === dir);
              if (!shifts.length) return null;
              return (
                <div key={dir} className="vans-dir">
                  <p className="vans-dir-total">
                    <span>{dir === "pickup" ? "Pickups" : "Drop-offs"}</span>
                    <span className={sum.short ? "is-short" : ""}>
                      {sum.vansNeeded} needed · {sum.captainsAvailable} available
                    </span>
                  </p>
                  <ul className="vans-shifts">
                    {shifts.map((s) => (
                      <li key={s.shiftCode}>
                        <span className="vans-shift-code">{s.shiftCode}</span>
                        <span>
                          {plural(s.riders, "student", "students")} · {plural(s.vansNeeded, "van", "vans")}
                          {s.noLocation > 0 && <span className="text-muted"> ({s.noLocation} without a location)</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}
