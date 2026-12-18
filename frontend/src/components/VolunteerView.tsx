import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  type ClaimConflictDetails,
  type DemoProfile,
  type LastThaliApi,
  type PickupBrief,
  type PickupStatus,
  type VolunteerPickup,
} from "../types";
import { PickupTimeline } from "./PickupTimeline";

const ACTIVE_STATUSES: PickupStatus[] = ["Assigned", "EnRoute", "PickedUp"];
const CLAIMABLE_STATUSES: PickupStatus[] = ["ShelterClaimed", "Reopened"];

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function defaultEtaInput(): string {
  const d = new Date(Date.now() + 20 * 60_000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function formatEtaTime(iso: string | null | undefined): string {
  if (!iso) return "unknown";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface ConflictState {
  pickupId: string;
  code: string;
  message: string;
}

interface VolunteerViewProps {
  api: LastThaliApi;
  profile: DemoProfile;
  openListingCount: number;
}

export function VolunteerView({
  api,
  profile,
  openListingCount,
}: VolunteerViewProps) {
  const [claimable, setClaimable] = useState<VolunteerPickup[]>([]);
  const [myPickup, setMyPickup] = useState<VolunteerPickup | null>(null);
  const [brief, setBrief] = useState<PickupBrief | null>(null);
  const [etaInput, setEtaInput] = useState(defaultEtaInput);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [droppingId, setDroppingId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);

  const loadPickups = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [all, mine] = await Promise.all([
        api.listPickups(),
        api.listPickups({ volunteerId: profile.id }),
      ]);
      setClaimable(
        all.filter((p) => CLAIMABLE_STATUSES.includes(p.status)) as VolunteerPickup[]
      );
      const activeMine = mine.filter((p) =>
        ACTIVE_STATUSES.includes(p.status)
      ) as VolunteerPickup[];
      setMyPickup(activeMine[0] ?? null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load pickups."
      );
    } finally {
      setLoading(false);
    }
  }, [api, profile.id]);

  useEffect(() => {
    void loadPickups();
  }, [loadPickups]);

  // Mock mode: refresh when another tab claims or drops a pickup.
  useEffect(() => {
    if (api.mode !== "mock") return;
    const onStorage = (e: StorageEvent) => {
      if (e.key && e.key.startsWith("last-thali:mock-pickups")) {
        void loadPickups();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [api.mode, loadPickups]);

  async function handleClaim(pickup: VolunteerPickup) {
    if (claimingId) return;
    setConflict(null);
    setNotice(null);
    setFormError(null);

    const etaMs = Date.parse(etaInput);
    if (!Number.isFinite(etaMs)) {
      setFormError("Choose a valid ETA before claiming a pickup.");
      return;
    }

    setClaimingId(pickup.id);
    try {
      const res = await api.claimPickup(pickup.id, {
        volunteerId: profile.id,
        volunteerName: profile.name,
        eta: new Date(etaMs).toISOString(),
      });
      setMyPickup(res.pickup);
      setBrief(res.brief);
      setClaimable((prev) => prev.filter((p) => p.id !== pickup.id));
      setNotice(
        `You won the pickup! ${
          res.brief.cached ? "Cached template brief" : "Live brief"
        } ready below.`
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const details = err.details as Partial<ClaimConflictDetails>;
        const message =
          err.code === "ALREADY_CLAIMED" && details.winner
            ? `Too late: ${details.winner.name}, ETA ${formatEtaTime(details.eta)}`
            : `This pickup is no longer claimable (${
                details.status ?? "unknown"
              }).`;
        setConflict({ pickupId: pickup.id, code: err.code, message });
        void loadPickups();
      } else if (err instanceof ApiError && err.status === 404) {
        setConflict({
          pickupId: pickup.id,
          code: "NOT_FOUND",
          message: "This pickup no longer exists.",
        });
        void loadPickups();
      } else {
        setFormError(
          err instanceof Error ? err.message : "Could not claim pickup."
        );
      }
    } finally {
      setClaimingId(null);
    }
  }

  async function handleDrop() {
    if (!myPickup || droppingId) return;
    setConflict(null);
    setNotice(null);
    setFormError(null);
    setDroppingId(myPickup.id);
    try {
      await api.dropPickup(myPickup.id, { volunteerId: profile.id });
      setMyPickup(null);
      setBrief(null);
      setNotice(
        "Pickup dropped and reopened. The next volunteer will be nudged."
      );
      await loadPickups();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Could not drop pickup."
      );
    } finally {
      setDroppingId(null);
    }
  }

  return (
    <section className="stack">
      <div className="card stack">
        <div className="section-head">
          <div>
            <h2>Volunteer dispatch</h2>
            <p className="muted">
              Claimable pickups for {profile.name}. {openListingCount} open listing
              {openListingCount === 1 ? "" : "s"} still waiting on shelters.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void loadPickups()}
          >
            Refresh
          </button>
        </div>

        <label className="field">
          <span>Your ETA at the shelter / pickup</span>
          <input
            type="datetime-local"
            value={etaInput}
            onChange={(e) => setEtaInput(e.target.value)}
          />
        </label>

        {error && <div className="alert alert-error">{error}</div>}
        {formError && <div className="alert alert-error">{formError}</div>}
        {notice && <div className="alert alert-ok">{notice}</div>}
      </div>

      {myPickup && (
        <article className="card stack">
          <div className="section-head">
            <div>
              <h2>Your active pickup</h2>
              <p className="muted">
                Pickup #{myPickup.id.slice(0, 8)} · ETA{" "}
                {formatEtaTime(myPickup.eta)}
              </p>
            </div>
            <span className="pill pill-cutoff">{myPickup.status}</span>
          </div>
          <p className="address">
            {myPickup.quantity} meals · {myPickup.shelterName}
          </p>

          {brief && (
            <div className="brief-box">
              <span className="pill pill-muted">
                {brief.cached ? "Cached fallback brief" : "Live AI brief"}
              </span>
              <p className="brief-text">{brief.text}</p>
              {!brief.cached && (
                <audio controls preload="none" src={brief.audioUrl} />
              )}
            </div>
          )}

          {(myPickup.status === "Assigned" ||
            myPickup.status === "EnRoute") && (
            <button
              type="button"
              className="btn-secondary"
              disabled={droppingId !== null}
              onClick={() => void handleDrop()}
            >
              {droppingId === myPickup.id ? "Dropping…" : "Drop pickup"}
            </button>
          )}

          <PickupTimeline
            api={api}
            pickupId={myPickup.id}
            refreshKey={myPickup.version}
          />
        </article>
      )}

      <div className="card stack">
        <div className="section-head">
          <div>
            <h2>Claimable pickups</h2>
            <p className="muted">
              First volunteer to claim wins; everyone else sees the winner and ETA.
            </p>
          </div>
        </div>

        {loading && <p className="muted">Loading pickups…</p>}
        {!loading && !error && claimable.length === 0 && (
          <div className="empty">
            No pickups waiting for volunteers yet. Reserve meals from a Shelter
            tab to create one.
          </div>
        )}
      </div>

      {claimable.map((pickup) => {
        const pickupConflict =
          conflict?.pickupId === pickup.id ? conflict : null;
        const isClaiming = claimingId === pickup.id;
        return (
          <article key={pickup.id} className="card listing-card">
            <div className="listing-top">
              <div>
                <h3>
                  {pickup.quantity} meals · {pickup.shelterName}
                </h3>
                <p className="muted">Pickup #{pickup.id.slice(0, 8)}</p>
              </div>
              <div className="meal-count">
                <strong>{pickup.quantity}</strong>
                <span>meals</span>
              </div>
            </div>

            <div className="badges">
              <span className="pill pill-cutoff">{pickup.status}</span>
              <span className="pill pill-muted">
                Reserved {formatEtaTime(pickup.createdAt)}
              </span>
            </div>

            <button
              type="button"
              className="btn-primary claim-btn"
              disabled={isClaiming || claimingId !== null}
              onClick={() => void handleClaim(pickup)}
            >
              {isClaiming ? "Claiming…" : "Claim pickup"}
            </button>

            {pickupConflict && (
              <div className="alert alert-error" role="alert">
                <strong>{pickupConflict.code}</strong> — {pickupConflict.message}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
