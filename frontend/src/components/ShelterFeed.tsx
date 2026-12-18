import type { DemoProfile, Listing } from "../types";

function formatCutoff(iso: string): string {
  const diffMin = Math.round((Date.parse(iso) - Date.now()) / 60_000);
  const time = new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (diffMin <= 0) return `Closed (${time})`;
  if (diffMin < 60) return `In ${diffMin} min · ${time}`;
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  return `In ${hrs}h ${mins}m · ${time}`;
}

interface ShelterFeedProps {
  profile: DemoProfile;
  listings: Listing[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

export function ShelterFeed({
  profile,
  listings,
  loading,
  error,
  onRefresh,
}: ShelterFeedProps) {
  return (
    <section className="stack">
      <div className="card">
        <div className="section-head">
          <div>
            <h2>Open surplus feed</h2>
            <p className="muted">
              Sorted by soonest cutoff, then distance from {profile.name}.
            </p>
          </div>
          <button type="button" className="btn-secondary" onClick={onRefresh}>
            Refresh
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {loading && <p className="muted">Loading open listings…</p>}
        {!loading && !error && listings.length === 0 && (
          <div className="empty">
            No open surplus listings yet. Post one from the Caterer tab.
          </div>
        )}
      </div>

      {listings.map((item) => (
        <article key={item.id} className="card listing-card">
          <div className="listing-top">
            <div>
              <h3>{item.foodType}</h3>
              <p className="muted">{item.catererName}</p>
            </div>
            <div className="meal-count">
              <strong>{item.remaining}</strong>
              <span>meals left</span>
            </div>
          </div>

          <div className="badges">
            <span className="pill pill-safe">Sealed</span>
            <span className="pill pill-safe">Veg</span>
            <span className="pill pill-cutoff">{formatCutoff(item.pickupBy)}</span>
            {typeof item.distanceKm === "number" && (
              <span className="pill pill-muted">{item.distanceKm.toFixed(1)} km</span>
            )}
          </div>

          <p className="address">{item.address}</p>
          {item.gateNote && <p className="muted">Note: {item.gateNote}</p>}
          <p className="footnote">
            Atomic shelter claims and 4-digit delivery codes arrive in Ticket #3.
          </p>
        </article>
      ))}
    </section>
  );
}
