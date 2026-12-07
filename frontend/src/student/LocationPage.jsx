import { useState } from "react";
import { Banner, Button, LoadError, PageHeader, Skeleton, TextField, useLoad } from "../ui";
import { getMe } from "../api/auth";
import { requestLocationChange, saveLocation, withdrawLocationRequest } from "../api/profile";
import { navigateLink } from "../ui/links";
import friendlyError from "../ui/errors";
import LocationForm from "./LocationForm";
import "./student.css";

/*
  Home location after first login (students and captains). The point itself is moved
  only with the head's approval: the person sends the new point and a reason, and the
  head approves or declines it on the People page. The note for the captain can be
  edited any time. Heads move their own point directly.
*/
export default function LocationPage({ role = "student" }) {
  const me = useLoad(getMe, []);
  const [notice, setNotice] = useState("");
  const [asking, setAsking] = useState(false);

  const done = (text) => {
    setNotice(text);
    setAsking(false);
    me.reload();
  };

  return (
    <div className="student-page narrow">
      <PageHeader
        title="Home location"
        subtitle={role === "captain" ? "Where your trips start from." : "Where the van picks you up and drops you off."}
      />
      {notice && <Banner tone="success">{notice}</Banner>}
      {me.error ? (
        <LoadError message={me.error} onRetry={me.reload} />
      ) : !me.data ? (
        <Skeleton lines={3} height={80} />
      ) : !me.data.location || me.data.roles.includes("head") ? (
        // No location yet (or a head): set it directly.
        <div className="card location-card">
          <LocationForm role={role} initial={me.data.location} submitLabel="Save location" onSaved={() => done("Location saved.")} />
        </div>
      ) : (
        <>
          <CurrentLocation location={me.data.location} onSaved={() => done("Note saved.")} />
          <RequestStatus request={me.data.locationRequest} onWithdrawn={() => done("Request withdrawn.")} />
          {asking ? (
            <div className="card location-card">
              <h2 className="text-h3">Request a new home location</h2>
              <LocationForm
                role={role}
                intro="Choose your new home. The head of the van service checks it; once approved, your rides use it straight away."
                onSubmit={requestLocationChange}
                withReason
                submitLabel="Send request to the head"
                onSaved={() => done("Request sent. You’ll get a message when the head has decided.")}
              />
              <Button variant="ghost" onClick={() => setAsking(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            me.data.locationRequest?.status !== "pending" && (
              <div className="card location-card">
                <p className="text-body-small text-muted">
                  Moved house? Your home location can only be changed with the head’s approval.
                  {role === "student" && " For a single ride from or to somewhere else (a friend’s or relative’s house), use “Change this ride” on My rides instead."}
                </p>
                <div>
                  <Button variant="secondary" onClick={() => setAsking(true)}>
                    Request a new home location
                  </Button>
                </div>
              </div>
            )
          )}
        </>
      )}
    </div>
  );
}

// The saved home point (read-only) and its note for the captain (editable).
function CurrentLocation({ location, onSaved }) {
  const [note, setNote] = useState(location.addressNote || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const changed = note.trim() !== (location.addressNote || "");

  async function save() {
    setSaving(true);
    setError("");
    try {
      await saveLocation({ lat: location.lat, lng: location.lng, mapsUrl: location.mapsUrl, addressNote: note.trim() || null });
      onSaved();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card location-card">
      <Banner
        tone="success"
        title="Your home location"
        action={
          <a className="link-button" href={navigateLink(location.lat, location.lng)} target="_blank" rel="noreferrer">
            Check on map
          </a>
        }
      >
        {location.lat.toFixed(5)}, {location.lng.toFixed(5)}
      </Banner>
      <TextField
        label="Note for the captain"
        placeholder="Green gate, 2nd floor"
        help="You can change this any time."
        value={note}
        maxLength={200}
        onChange={(e) => setNote(e.target.value)}
      />
      {error && <Banner tone="danger">{error}</Banner>}
      <div>
        <Button variant="secondary" onClick={save} loading={saving} disabled={!changed}>
          Save note
        </Button>
      </div>
    </div>
  );
}

// The latest request: waiting, approved or declined (with the head's reason).
function RequestStatus({ request, onWithdrawn }) {
  const [busy, setBusy] = useState(false);
  if (!request) return null;
  if (request.status === "pending") {
    return (
      <Banner
        tone="info"
        title="Waiting for the head to approve your new home location"
        action={
          <button
            type="button"
            className="link-button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await withdrawLocationRequest();
                onWithdrawn();
              } finally {
                setBusy(false);
              }
            }}
          >
            Withdraw
          </button>
        }
      >
        Your reason: “{request.reason}”. Until then your rides use your current home.
      </Banner>
    );
  }
  if (request.status === "declined") {
    return (
      <Banner tone="warning" title="Your last request wasn’t approved">
        {request.declineReason}
      </Banner>
    );
  }
  return <Banner tone="success">Your new home location was approved.</Banner>;
}
