import { useState } from "react";
import { Banner, Button, TextField } from "../ui";
import { parseMapsLink, saveLocation } from "../api/profile";
import { navigateLink } from "../ui/links";
import "./setup.css";
import friendlyError from "../ui/errors";

/*
  Choosing a place: the home location at first login (PUT /api/me/location), a request to
  move it, or a one-off pickup / drop-off place for one ride. Two ways to choose it
  (onboarding 10.1 a and b):
    a) the browser's current location
    b) a pasted Google Maps link, read by POST /api/location/parse-maps-link
  onSubmit({ lat, lng, mapsUrl, addressNote, reason? }) replaces the default save.
  withReason adds a required "why" field (home location requests); noteRequired makes the
  note for the captain required (one-off places).
*/

const GEO_ERRORS = {
  1: "Location access is blocked. Allow it in your browser settings, or paste a Google Maps link instead.",
  2: "Your device couldn’t find its location. Try again outdoors, or paste a Google Maps link instead.",
  3: "Finding your location took too long. Try again, or paste a Google Maps link instead.",
};

export default function LocationForm({
  initial = null,
  onSaved,
  onSubmit = saveLocation,
  submitLabel = "Save home location",
  role = "student",
  intro,
  withReason = false,
  noteRequired = false,
  pointLocked = false,
  oneOff = false, // choosing a place for one ride, not a home
}) {
  const [point, setPoint] = useState(initial ? { lat: initial.lat, lng: initial.lng } : null);
  const [mapsUrl, setMapsUrl] = useState(initial?.mapsUrl || "");
  const [source, setSource] = useState(initial ? "saved" : null); // "gps" | "link" | "saved"
  const [note, setNote] = useState(initial?.addressNote || "");
  const [reason, setReason] = useState("");
  const [finding, setFinding] = useState(false);
  const [reading, setReading] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [geoError, setGeoError] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  function useCurrent() {
    setGeoError("");
    if (!("geolocation" in navigator)) {
      setGeoError("This browser can’t share its location. Paste a Google Maps link instead.");
      return;
    }
    setFinding(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPoint({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) });
        setSource("gps");
        setMapsUrl("");
        setFinding(false);
      },
      (err) => {
        setGeoError(GEO_ERRORS[err.code] || GEO_ERRORS[2]);
        setFinding(false);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }

  async function readLink() {
    setLinkError("");
    if (!/^https?:\/\//i.test(mapsUrl.trim())) {
      setLinkError("Paste the full link, starting with https://");
      return;
    }
    setReading(true);
    try {
      const res = await parseMapsLink(mapsUrl.trim());
      setPoint({ lat: res.lat, lng: res.lng });
      setSource("link");
    } catch (err) {
      setLinkError(friendlyError(err));
    } finally {
      setReading(false);
    }
  }

  async function save() {
    setFormError("");
    if (!point) {
      setFormError("Choose your location first, using one of the two options above.");
      return;
    }
    if (noteRequired && note.trim().length < 3) {
      setFormError("Add a note so the captain can find the place, e.g. “Friend’s house, green gate”.");
      return;
    }
    if (withReason && reason.trim().length < 3) {
      setFormError("Say briefly why you’re moving, so the head can approve it.");
      return;
    }
    setSaving(true);
    try {
      const value = {
        lat: point.lat,
        lng: point.lng,
        mapsUrl: source === "link" ? mapsUrl.trim() : null,
        addressNote: note.trim() || null,
      };
      await onSubmit(withReason ? { ...value, reason: reason.trim() } : value);
      onSaved?.(value);
    } catch (err) {
      setFormError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="setup-form">
      <p className="text-body-small text-muted">
        {intro ??
          (role === "captain"
            ? "Where you start your trips from. The plan uses it to pick routes."
            : "Where the van picks you up and drops you off. Captains see this point and your note.")}
      </p>

      {/* The point itself can't be moved yet (students: once every N days); the note still can. */}
      {!pointLocked && (
        <>
          <div className="loc-option">
            <div className="loc-option-head">
              <span className="loc-num">1</span>
              <div>
                <p className="text-h3">Use my current location</p>
                <p className="text-body-small text-muted">{oneOff ? "Best when you’re at that place right now." : "Best when you’re at home right now."}</p>
              </div>
            </div>
            <Button variant="secondary" onClick={useCurrent} loading={finding}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
                <circle cx="12" cy="12" r="7" />
              </svg>
              Use my current location
            </Button>
            {geoError && <p className="field-error">{geoError}</p>}
          </div>

          <div className="loc-or" aria-hidden="true">
            <span>or</span>
          </div>

          <div className="loc-option">
            <div className="loc-option-head">
              <span className="loc-num">2</span>
              <div>
                <p className="text-h3">Paste a Google Maps link</p>
                <p className="text-body-small text-muted">In Google Maps, drop a pin on {oneOff ? "the place" : "your home"}, tap Share, then Copy link.</p>
              </div>
            </div>
            <div className="loc-link-row">
              <TextField
                label="Google Maps link"
                type="url"
                inputMode="url"
                placeholder="https://maps.app.goo.gl/…"
                value={mapsUrl}
                onChange={(e) => {
                  setMapsUrl(e.target.value);
                  setLinkError("");
                }}
                error={linkError}
              />
              <Button variant="secondary" onClick={readLink} loading={reading} disabled={!mapsUrl.trim()}>
                Use this link
              </Button>
            </div>
          </div>
        </>
      )}

      {point && (
        <Banner
          tone="success"
          title={source === "saved" ? "Your saved location" : "Location found"}
          action={
            <a className="link-button" href={navigateLink(point.lat, point.lng)} target="_blank" rel="noreferrer">
              Check on map
            </a>
          }
        >
          {point.lat.toFixed(5)}, {point.lng.toFixed(5)}
        </Banner>
      )}

      <TextField
        label={noteRequired ? "Note for the captain" : "Note for the captain (optional)"}
        placeholder={noteRequired ? "Friend’s house, green gate" : "Green gate, 2nd floor"}
        help="Anything that helps the captain find you: gate colour, landmark, floor."
        value={note}
        maxLength={200}
        onChange={(e) => setNote(e.target.value)}
      />

      {withReason && (
        <TextField
          label="Why are you moving?"
          placeholder="We moved house"
          help="The head of the van service reads this before approving."
          value={reason}
          maxLength={200}
          onChange={(e) => setReason(e.target.value)}
        />
      )}

      {formError && <Banner tone="danger">{formError}</Banner>}
      <Button size="l" fullWidth onClick={save} loading={saving}>
        {submitLabel}
      </Button>
    </div>
  );
}
