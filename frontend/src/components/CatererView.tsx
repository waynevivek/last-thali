import { useState, type FormEvent } from "react";
import type { DemoProfile, LastThaliApi, Listing } from "../types";

function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultTimes() {
  const now = new Date();
  const prepared = new Date(now.getTime() - 20 * 60_000);
  const cutoff = new Date(now.getTime() + 90 * 60_000);
  return {
    preparedAt: toLocalInputValue(prepared),
    pickupBy: toLocalInputValue(cutoff),
  };
}

interface CatererViewProps {
  api: LastThaliApi;
  profile: DemoProfile;
  onCreated: (listing: Listing) => void;
}

export function CatererView({ api, profile, onCreated }: CatererViewProps) {
  const defaults = defaultTimes();
  const [foodType, setFoodType] = useState("Veg wedding thalis (dal, paneer, roti, rice)");
  const [quantity, setQuantity] = useState("80");
  const [preparedAt, setPreparedAt] = useState(defaults.preparedAt);
  const [pickupBy, setPickupBy] = useState(defaults.pickupBy);
  const [address, setAddress] = useState(profile.address);
  const [gateNote, setGateNote] = useState("Service Gate 2, ask for banquet supervisor");
  const [sealed, setSealed] = useState(false);
  const [veg, setVeg] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<Listing | null>(null);

  const checklistComplete = sealed && veg && preparedAt.trim().length > 0;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!sealed || !veg) {
      setError("Confirm both sealed containers and vegetarian food before posting.");
      return;
    }

    const parsedQty = Number.parseInt(quantity, 10);
    if (!Number.isInteger(parsedQty) || parsedQty < 1) {
      setError("Enter a valid meal count (whole number >= 1).");
      return;
    }

    setSubmitting(true);
    try {
      const created = await api.createListing({
        catererId: profile.id,
        catererName: profile.name,
        foodType,
        quantity: parsedQty,
        preparedAt: new Date(preparedAt).toISOString(),
        pickupBy: new Date(pickupBy).toISOString(),
        address,
        gateNote: gateNote.trim() || undefined,
        lat: profile.lat,
        lng: profile.lng,
        sealed: true,
        veg: true,
        source: "manual",
      });
      setSuccess(created);
      setSealed(false);
      setVeg(false);
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post listing.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card">
      <div className="section-head">
        <h2>Post surplus meals</h2>
        <span className="pill pill-muted">Manual entry</span>
      </div>
      <p className="muted">
        Voice-to-draft arrives in Ticket #8. Every listing stays gated by the human
        safety checklist below before shelters can see it.
      </p>

      <form className="stack" onSubmit={handleSubmit}>
        <label className="field">
          <span>Food description</span>
          <input
            type="text"
            value={foodType}
            onChange={(e) => setFoodType(e.target.value)}
            required
          />
        </label>

        <div className="row-2">
          <label className="field">
            <span>Meals available</span>
            <input
              type="number"
              min={1}
              step={1}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>Prepared at</span>
            <input
              type="datetime-local"
              value={preparedAt}
              onChange={(e) => setPreparedAt(e.target.value)}
              required
            />
          </label>
        </div>

        <label className="field">
          <span>Pickup cutoff</span>
          <input
            type="datetime-local"
            value={pickupBy}
            onChange={(e) => setPickupBy(e.target.value)}
            required
          />
        </label>

        <label className="field">
          <span>Pickup address</span>
          <input
            type="text"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            required
          />
        </label>

        <label className="field">
          <span>Gate / landmark note</span>
          <input
            type="text"
            value={gateNote}
            onChange={(e) => setGateNote(e.target.value)}
            placeholder="Gate number or contact name"
          />
        </label>

        <fieldset className="checklist">
          <legend>Human safety checklist (required)</legend>
          <label className="check-row">
            <input
              type="checkbox"
              checked={sealed}
              onChange={(e) => setSealed(e.target.checked)}
            />
            <span>Untouched and packed in sealed containers</span>
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={veg}
              onChange={(e) => setVeg(e.target.checked)}
            />
            <span>100% vegetarian food confirmed</span>
          </label>
          <div className="check-status">
            {checklistComplete
              ? "Ready to post — prepared time recorded."
              : "Tick both checks and confirm prepared time to enable posting."}
          </div>
        </fieldset>

        {error && <div className="alert alert-error">{error}</div>}
        {success && (
          <div className="alert alert-ok">
            Posted <strong>{success.remaining} meals</strong> ({success.foodType}).
            Switch to a Shelter tab to see it sorted by cutoff.
          </div>
        )}

        <button
          type="submit"
          className="btn-primary"
          disabled={submitting || !checklistComplete}
        >
          {submitting ? "Posting…" : "Confirm & post listing"}
        </button>
      </form>
    </section>
  );
}
