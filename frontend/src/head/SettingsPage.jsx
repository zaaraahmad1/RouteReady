import { useState } from "react";
import { Banner, Button, LoadError, PageHeader, Skeleton, TextField, useLoad } from "../ui";
import { getSettings, saveSettings } from "../api/admin";
import friendlyError from "../ui/errors";
import "./admin.css";

/*
  Service settings (head only): the rules the planning and the students' ride changes
  follow. Saved with PUT /api/admin/settings and used straight away.
*/
const FIELDS = [
  {
    group: "Ride time",
    items: [
      { key: "maxRideMin", label: "Longest ride (minutes)", min: 30, max: 180, help: "From the first pickup to class time, or from class time to the last drop-off. Plans add vans to stay within it, and ride changes that would break it are turned down." },
      { key: "maxRideFarMin", label: "Longest ride with a far-away student (minutes)", min: 30, max: 240, help: "Used for a van carrying someone who lives more than 30 minutes’ drive from campus." },
    ],
  },
  {
    group: "Ride changes",
    items: [
      { key: "pickupCutoffHours", label: "Pickup changes close (hours before)", min: 1, max: 48, help: "After this, students can only cancel a pickup, and the captain is told to skip them." },
      { key: "dropoffCutoffHours", label: "Drop-off changes close (hours before)", min: 1, max: 24, help: "The same for drop-offs." },
      { key: "oneOffPlacesPerMonth", label: "Rides from or to another place, per month", min: 0, max: 10, help: "How many rides a month a student may be picked up from, or dropped at, somewhere other than home (a friend’s house, say). Counted in the month of the ride. Moving their home location always needs your approval on the People page." },
    ],
  },
  {
    group: "Automatic drafts",
    items: [
      { key: "autoDraftTime", label: "Build next day’s drafts at", type: "time", help: "Every day at this time, draft plans are built for the next working day (shifts you haven’t planned yet). You get an inbox message and still publish them yourself." },
    ],
  },
];

export default function SettingsPage() {
  const settings = useLoad(getSettings, []);
  return (
    <div className="admin-page">
      <PageHeader title="Service settings" subtitle="The rules for planning and for students’ ride changes. Changes apply straight away." />
      {settings.error && <LoadError message={settings.error} onRetry={settings.reload} />}
      {!settings.data && !settings.error && <Skeleton lines={4} height={72} />}
      {settings.data && <SettingsForm key={JSON.stringify(settings.data)} initial={settings.data} onSaved={settings.setData} />}
    </div>
  );
}

function SettingsForm({ initial, onSaved }) {
  const [form, setForm] = useState(() =>
    Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, String(v)]))
  );
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const changed = Object.keys(form).some((k) => form[k] !== String(initial[k]));

  async function submit(e) {
    e.preventDefault();
    setFormError("");
    setNotice("");
    const next = {};
    const out = {};
    for (const { items } of FIELDS) {
      for (const f of items) {
        const raw = form[f.key].trim();
        if (f.type === "time") {
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) next[f.key] = "Choose a time.";
          else out[f.key] = raw;
          continue;
        }
        const n = Number(raw);
        if (!Number.isInteger(n) || n < f.min || n > f.max) next[f.key] = `Enter a whole number from ${f.min} to ${f.max}.`;
        else out[f.key] = n;
      }
    }
    if (!next.maxRideFarMin && !next.maxRideMin && out.maxRideFarMin < out.maxRideMin) {
      next.maxRideFarMin = "This can’t be shorter than the longest normal ride.";
    }
    setErrors(next);
    if (Object.keys(next).length) return;

    setSaving(true);
    try {
      const saved = await saveSettings(out);
      onSaved(saved);
      setNotice("Settings saved. They apply from now on.");
    } catch (err) {
      setFormError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="settings-form" onSubmit={submit} noValidate>
      {notice && <Banner tone="success">{notice}</Banner>}
      {formError && <Banner tone="danger">{formError}</Banner>}
      {FIELDS.map(({ group, items }) => (
        <fieldset key={group} className="card settings-group">
          <legend className="text-h3">{group}</legend>
          {items.map((f) => (
            <TextField
              key={f.key}
              label={f.label}
              type={f.type || "number"}
              inputMode={f.type ? undefined : "numeric"}
              min={f.min}
              max={f.max}
              value={form[f.key]}
              help={f.help}
              error={errors[f.key]}
              onChange={(e) => {
                setForm({ ...form, [f.key]: e.target.value });
                if (errors[f.key]) setErrors({ ...errors, [f.key]: undefined });
              }}
            />
          ))}
        </fieldset>
      ))}
      <div>
        <Button type="submit" loading={saving} disabled={!changed}>
          Save settings
        </Button>
      </div>
    </form>
  );
}
