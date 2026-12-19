import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ApiError,
  type DemoProfile,
  type LastThaliApi,
  type Listing,
  type ShelterPickup,
} from "../types";
import { PickupTimeline } from "./PickupTimeline";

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

interface ClaimFeedback {
  listingId: string;
  code: string;
  message: string;
  remaining?: number;
  requested?: number;
  status?: string;
}

interface ShelterFeedProps {
  api: LastThaliApi;
  profile: DemoProfile;
  listings: Listing[];
  loading: boolean;
  error: string | null;
  refreshSignal?: number;
  onRefresh: () => void;
  onClaimed: () => void;
}

export function ShelterFeed({
  api,
  profile,
  listings,
  loading,
  error,
  refreshSignal,
  onRefresh,
  onClaimed,
}: ShelterFeedProps) {
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ClaimFeedback | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [myPickups, setMyPickups] = useState<ShelterPickup[]>([]);
  const [pickupsLoading, setPickupsLoading] = useState(true);
  const [pickupError, setPickupError] = useState<string | null>(null);
  const lastRefreshSignalRef = useRef(refreshSignal);

  const loadPickups = useCallback(async () => {
    try {
      const items = await api.listPickups({ shelterId: profile.id });
      setMyPickups(items.filter((p): p is ShelterPickup => "code" in p));
      setPickupError(null);
    } catch (err) {
      setPickupError(
        err instanceof Error ? err.message : "Could not load your reservations."
      );
    } finally {
      setPickupsLoading(false);
    }
  }, [api, profile.id]);

  useEffect(() => {
    void loadPickups();
  }, [loadPickups]);

  useEffect(() => {
    if (refreshSignal === undefined || refreshSignal === lastRefreshSignalRef.current) {
      return;
    }
    lastRefreshSignalRef.current = refreshSignal;
    void loadPickups();
  }, [refreshSignal, loadPickups]);

  useEffect(() => {
    const interval = window.setInterval(() => void loadPickups(), 5000);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "last-thali:mock-pickups") void loadPickups();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("storage", onStorage);
    };
  }, [loadPickups]);

  function handleRefresh() {
    onRefresh();
    void loadPickups();
  }

  async function handleClaim(e: FormEvent, listing: Listing) {
    e.preventDefault();
    if (claimingId) return;

    setFeedback(null);
    setNotice(null);

    const parsedQty = Number.parseInt(quantities[listing.id] ?? "", 10);
    if (!Number.isInteger(parsedQty) || parsedQty < 1) {
      setFeedback({
        listingId: listing.id,
        code: "VALIDATION_ERROR",
        message: "Enter how many meals you want to reserve (whole number >= 1).",
      });
      return;
    }

    setClaimingId(listing.id);
    try {
      const result = await api.claimListingStock(listing.id, {
        shelterId: profile.id,
        shelterName: profile.name,
        quantity: parsedQty,
      });
      setMyPickups((prev) => [
        result.pickup,
        ...prev.filter((p) => p.id !== result.pickup.id),
      ]);
      setQuantities((prev) => ({ ...prev, [listing.id]: "" }));
      setNotice(
        `Reserved ${result.pickup.quantity} meals. Delivery code ${result.pickup.code}. ` +
          `${result.listing.remaining} meal${result.listing.remaining === 1 ? "" : "s"} left on this listing.`
      );
      onClaimed();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const details = err.details as {
          remaining?: number;
          requested?: number;
          status?: string;
        };
        const message =
          err.code === "INSUFFICIENT_STOCK"
            ? `Only ${details.remaining ?? 0} meal${
                details.remaining === 1 ? "" : "s"
              } left — you asked for ${details.requested ?? parsedQty}.`
            : err.code === "LISTING_EXPIRED"
              ? "This listing just closed or passed its pickup cutoff."
              : err.message;
        setFeedback({
          listingId: listing.id,
          code: err.code,
          message,
          remaining: details.remaining,
          requested: details.requested,
          status: details.status,
        });
        onClaimed();
      } else if (err instanceof ApiError && err.status === 404) {
        setFeedback({
          listingId: listing.id,
          code: "NOT_FOUND",
          message: "This listing no longer exists.",
        });
        onClaimed();
      } else {
        setFeedback({
          listingId: listing.id,
          code: "CLAIM_FAILED",
          message:
            err instanceof Error
              ? err.message
              : "Could not reserve meals. Please try again.",
        });
      }
    } finally {
      setClaimingId(null);
    }
  }

  return (
    <section className="stack" aria-label="Shelter surplus feed and reservations">
      <div className="card stack">
        <div className="section-head">
          <div>
            <h2>Open surplus feed</h2>
            <p className="muted">
              Soonest pickup cutoff first, then nearest to {profile.name}.
            </p>
          </div>
          <button type="button" className="btn-secondary" onClick={handleRefresh}>
            Refresh
          </button>
        </div>

        {notice && (
          <div className="alert alert-ok" role="status">
            {notice}
          </div>
        )}
        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}
        {loading && listings.length === 0 && (
          <p className="muted" role="status">
            Loading open listings…
          </p>
        )}
        {loading && listings.length > 0 && (
          <p className="muted" role="status">
            Refreshing open listings…
          </p>
        )}
        {!loading && !error && listings.length === 0 && (
          <div className="empty">
            No open surplus listings yet. Post one from the Caterer tab.
          </div>
        )}
      </div>

      {listings.map((item) => {
        const conflict = feedback?.listingId === item.id ? feedback : null;
        const isClaiming = claimingId === item.id;
        const qty = quantities[item.id] ?? "";
        const isStockConflict =
          conflict?.code === "INSUFFICIENT_STOCK" &&
          typeof conflict.remaining === "number";

        return (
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
              <span className="pill pill-cutoff">{formatCutoff(item.pickupBy)}</span>
              {typeof item.distanceKm === "number" && (
                <span className="pill pill-muted">
                  {item.distanceKm.toFixed(1)} km away
                </span>
              )}
              {item.sealed && <span className="pill pill-safe">Sealed</span>}
              {item.veg && <span className="pill pill-safe">Veg</span>}
            </div>

            <p className="address">{item.address}</p>
            {item.gateNote && <p className="muted gate-note">{item.gateNote}</p>}

            <form className="claim-row" onSubmit={(e) => void handleClaim(e, item)}>
              <label className="field">
                <span>Meals to reserve</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  placeholder={`Max ${item.remaining}`}
                  value={qty}
                  onChange={(e) =>
                    setQuantities((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                  disabled={isClaiming || item.remaining <= 0}
                />
              </label>
              <button
                type="submit"
                className="btn-primary"
                disabled={isClaiming || item.remaining <= 0}
              >
                {isClaiming ? "Reserving…" : "Reserve meals"}
              </button>
            </form>

            {conflict && (
              <div className="conflict-card" role="alert">
                <div className="conflict-head">
                  <span className="pill pill-danger">{conflict.code}</span>
                </div>
                <p className="conflict-title">{conflict.message}</p>
                {typeof conflict.remaining === "number" && (
                  <p className="conflict-detail">
                    Remaining: {conflict.remaining} · Requested: {conflict.requested}
                    {conflict.status ? ` · Listing: ${conflict.status}` : ""}
                  </p>
                )}
                {isStockConflict && conflict.remaining! > 0 && (
                  <button
                    type="button"
                    className="btn-secondary conflict-action"
                    onClick={() => {
                      setQuantities((prev) => ({
                        ...prev,
                        [item.id]: String(conflict.remaining),
                      }));
                      setFeedback(null);
                    }}
                  >
                    Reserve {conflict.remaining} instead
                  </button>
                )}
              </div>
            )}
          </article>
        );
      })}

      <div className="card stack reservations-card">
        <div className="section-head">
          <div>
            <h2>My reservations</h2>
            <p className="muted">
              Reserved meals for {profile.name}, with delivery codes and live
              pickup status.
            </p>
          </div>
        </div>

        {pickupError && (
          <div className="alert alert-error" role="alert">
            {pickupError}
          </div>
        )}
        {pickupsLoading && (
          <p className="muted" role="status">
            Loading reservations…
          </p>
        )}
        {!pickupsLoading && !pickupError && myPickups.length === 0 && (
          <div className="empty">
            No reservations yet. Claim a quantity from an open listing above.
          </div>
        )}
        {myPickups.map((pickup) => (
          <article key={pickup.id} className="reservation-detail">
            <div className="reservation">
              <div className="reservation-main">
                <h3 className="reservation-title">
                  <strong className="numeral">{pickup.quantity}</strong> meals
                  reserved
                </h3>
                <p className="muted">
                  Pickup #{pickup.id.slice(0, 8)}
                </p>
                <span
                  className={`pickup-status-badge status-${pickup.status.toLowerCase()}`}
                >
                  {pickup.status}
                </span>
              </div>
              <div className="code-box">
                <span>Delivery code</span>
                <strong>{pickup.code}</strong>
              </div>
            </div>
            <PickupTimeline
              api={api}
              pickupId={pickup.id}
              shelterId={profile.id}
              refreshKey={`${pickup.status}:${pickup.version}`}
            />
          </article>
        ))}
      </div>
    </section>
  );
}
