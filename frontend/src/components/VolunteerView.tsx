import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  type ClaimConflictDetails,
  type DemoProfile,
  type ImpactStats,
  type LastThaliApi,
  type PickupBrief,
  type PickupStatus,
  type VolunteerPickup,
} from "../types";
import { PickupTimeline } from "./PickupTimeline";

const ACTIVE_STATUSES: PickupStatus[] = ["Assigned", "EnRoute", "PickedUp"];
const CLAIMABLE_STATUSES: PickupStatus[] = ["ShelterClaimed", "Reopened"];

const STATUS_LABELS: Record<PickupStatus, string> = {
  ShelterClaimed: "Reserved by shelter",
  Assigned: "Assigned to you",
  EnRoute: "On the way",
  PickedUp: "Picked up",
  Delivered: "Delivered",
  Reopened: "Reopened",
  Expired: "Expired",
};

function briefStorageKey(pickupId: string): string {
  return `last-thali:volunteer-brief:${pickupId}`;
}

function readStoredBrief(pickupId: string): PickupBrief | null {
  try {
    const saved = sessionStorage.getItem(briefStorageKey(pickupId));
    if (!saved) return null;
    const brief = JSON.parse(saved) as PickupBrief;
    return typeof brief.text === "string" ? brief : null;
  } catch {
    return null;
  }
}

function storeBrief(pickupId: string, brief: PickupBrief): void {
  try {
    sessionStorage.setItem(briefStorageKey(pickupId), JSON.stringify(brief));
  } catch {
    // Brief playback is best-effort; the current view still renders its text.
  }
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function etaInputFromDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultEtaInput(): string {
  return etaInputFromDate(new Date(Date.now() + 20 * 60_000));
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

function etaLabelFromInput(value: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "Set ETA";
  return formatEtaTime(new Date(ms).toISOString());
}

function statusLabel(status: PickupStatus): string {
  return STATUS_LABELS[status] ?? status;
}

function conflictStatusLabel(status: PickupStatus, winnerName?: string): string {
  if (status === "Assigned") {
    return winnerName ? `Assigned to ${winnerName}` : "Assigned";
  }
  if (status === "EnRoute") return "On the way";
  if (status === "PickedUp") return "Picked up";
  return statusLabel(status);
}

interface ConflictState {
  pickupId: string;
  code: string;
  message: string;
  winnerName?: string;
  eta?: string | null;
  status?: PickupStatus;
  shelterName?: string;
  quantity?: number;
}

interface DeliveryReceipt {
  pickupId: string;
  quantity: number;
  shelterName: string;
  eta: string | null;
  deliveredAt: string;
  code: string;
}

interface VolunteerViewProps {
  api: LastThaliApi;
  profile: DemoProfile;
  openListingCount: number;
  onImpactChanged: () => void;
  refreshSignal?: number;
}

export function VolunteerView({
  api,
  profile,
  onImpactChanged,
  refreshSignal,
}: VolunteerViewProps) {
  const [claimable, setClaimable] = useState<VolunteerPickup[]>([]);
  const [myPickup, setMyPickup] = useState<VolunteerPickup | null>(null);
  const [brief, setBrief] = useState<PickupBrief | null>(null);
  const [audioUnavailable, setAudioUnavailable] = useState(false);
  const [etaInput, setEtaInput] = useState(defaultEtaInput);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [droppingId, setDroppingId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [deliveryCode, setDeliveryCode] = useState("");
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<DeliveryReceipt | null>(null);
  const [receiptImpact, setReceiptImpact] = useState<ImpactStats | null>(null);
  const raceAlertRef = useRef<HTMLDivElement | null>(null);
  const claimListRef = useRef<HTMLElement | null>(null);
  const lastRefreshSignalRef = useRef(refreshSignal);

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
      const activePickup = activeMine[0] ?? null;
      setMyPickup(activePickup);
      setBrief(activePickup ? readStoredBrief(activePickup.id) : null);
      setAudioUnavailable(false);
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

  useEffect(() => {
    if (refreshSignal === undefined || refreshSignal === lastRefreshSignalRef.current) {
      return;
    }
    lastRefreshSignalRef.current = refreshSignal;
    void loadPickups();
  }, [refreshSignal, loadPickups]);

  useEffect(() => {
    if (conflict) raceAlertRef.current?.focus();
  }, [conflict]);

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
    setError(null);
    setStatusError(null);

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
      storeBrief(pickup.id, res.brief);
      setAudioUnavailable(false);
      setReceipt(null);
      setReceiptImpact(null);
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
        setConflict({
          pickupId: pickup.id,
          code: err.code,
          message,
          winnerName: details.winner?.name,
          eta: details.eta ?? null,
          status: details.status,
          shelterName: pickup.shelterName,
          quantity: pickup.quantity,
        });
        void loadPickups();
      } else if (err instanceof ApiError && err.status === 404) {
        setConflict({
          pickupId: pickup.id,
          code: "NOT_FOUND",
          message: "This pickup no longer exists.",
          shelterName: pickup.shelterName,
          quantity: pickup.quantity,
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
    setStatusError(null);
    setDroppingId(myPickup.id);
    try {
      await api.dropPickup(myPickup.id, { volunteerId: profile.id });
      setMyPickup(null);
      setBrief(null);
      setAudioUnavailable(false);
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

  async function advanceStatus(status: "EnRoute" | "PickedUp" | "Delivered") {
    if (!myPickup || statusBusy || droppingId) return;
    const pickup = myPickup;
    const submittedCode = deliveryCode;
    setStatusBusy(true);
    setStatusError(null);
    setNotice(null);
    try {
      const updated = await api.updatePickupStatus(pickup.id, {
        actorId: profile.id,
        role: "volunteer",
        status,
        ...(status === "Delivered" ? { code: submittedCode } : {}),
      });
      setDeliveryCode("");
      if (status === "Delivered") {
        const delivered = updated as VolunteerPickup;
        setReceipt({
          pickupId: pickup.id,
          quantity: pickup.quantity,
          shelterName: pickup.shelterName,
          eta: pickup.eta ?? null,
          deliveredAt: delivered.updatedAt || new Date().toISOString(),
          code: submittedCode,
        });
        setReceiptImpact(null);
        setMyPickup(null);
        setBrief(null);
        setAudioUnavailable(false);
        try {
          sessionStorage.removeItem(briefStorageKey(pickup.id));
        } catch {
          // Delivery confirmation does not depend on browser storage.
        }
        setNotice("Delivery confirmed. This pickup is now complete.");
        api
          .getImpact()
          .then((stats) => setReceiptImpact(stats))
          .catch(() => setReceiptImpact(null));
      } else {
        setMyPickup(updated as VolunteerPickup);
        setNotice(
          status === "EnRoute"
            ? "On the way — collect the sealed meals from the caterer, then head to the shelter."
            : "Picked up — enter the shelter’s 4-digit delivery code below."
        );
      }
      onImpactChanged();
      void loadPickups();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        if (err.code === "INVALID_CODE") {
          setStatusError(
            "INVALID_CODE — that 4-digit code does not match. Ask the shelter to read the code again, then try once more."
          );
        } else if (err.code === "INVALID_TRANSITION") {
          setStatusError(
            "INVALID_TRANSITION — this pickup has moved to another status. Refresh and continue from the current step."
          );
        } else if (err.code === "NOT_OWNER") {
          setStatusError(
            "NOT_OWNER — this pickup is assigned to another volunteer."
          );
        } else {
          setStatusError(err.message);
        }
        void loadPickups();
      } else {
        setStatusError(
          err instanceof Error ? err.message : "Could not update pickup status."
        );
      }
    } finally {
      setStatusBusy(false);
    }
  }

  function handleConflictNext() {
    setConflict(null);
    if (claimable.length > 0) {
      claimListRef.current?.focus();
    } else {
      void loadPickups();
    }
  }

  function handleDismissReceipt() {
    setReceipt(null);
    setReceiptImpact(null);
    claimListRef.current?.focus();
  }

  const wonNotice = Boolean(notice?.startsWith("You won the pickup"));
  const noticeTone =
    notice?.startsWith("Delivery confirmed") || wonNotice
      ? "alert-ok"
      : "alert-info";

  return (
    <section className="stack" aria-label="Volunteer pickups">
      <section
        ref={claimListRef}
        tabIndex={-1}
        className="stack claim-section"
        aria-labelledby="claimable-title"
      >
        <div className="card stack">
          <div className="section-head">
            <div>
              <h2 id="claimable-title">Claimable pickups</h2>
              <p className="muted">
                First volunteer to claim wins. If someone beats you to it,
                you’ll see who took it and their ETA.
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

          {claimable.length > 0 && (
            <div className="eta-row">
              <label className="field eta-field">
                <span>Your ETA at the shelter / pickup</span>
                <input
                  type="datetime-local"
                  value={etaInput}
                  onChange={(e) => {
                    setEtaInput(e.target.value);
                    setFormError(null);
                  }}
                />
              </label>
              <div className="quick-etas" role="group" aria-label="Quick ETA choices">
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() =>
                    setEtaInput(etaInputFromDate(new Date(Date.now() + 15 * 60_000)))
                  }
                >
                  +15 min
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() =>
                    setEtaInput(etaInputFromDate(new Date(Date.now() + 30 * 60_000)))
                  }
                >
                  +30 min
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() =>
                    setEtaInput(etaInputFromDate(new Date(Date.now() + 45 * 60_000)))
                  }
                >
                  +45 min
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}
          {formError && (
            <div className="alert alert-error" role="alert">
              {formError}
            </div>
          )}
          {loading && claimable.length === 0 && (
            <p className="muted" role="status">
              Loading pickups…
            </p>
          )}
        </div>

        {conflict && (
          <div
            ref={raceAlertRef}
            className="race-card"
            role="alert"
            tabIndex={-1}
            aria-labelledby="race-title"
          >
            <div className="race-head">
              <span className="pill pill-danger">{conflict.code}</span>
              {conflict.status && (
                <span className="pill pill-muted">
                  Now: {conflictStatusLabel(conflict.status, conflict.winnerName)}
                </span>
              )}
            </div>
            <h3 id="race-title" className="race-title">
              {conflict.message}
            </h3>
            <p className="race-detail">
              {conflict.winnerName
                ? `${conflict.winnerName} claimed this pickup first`
                : "Another volunteer claimed this pickup first"}
              {conflict.shelterName ? ` for ${conflict.shelterName}` : ""}.{" "}
              {claimable.length > 0
                ? "Pick another pickup below, or refresh to see what is still open."
                : "Refresh to see if any other pickups are still open."}
            </p>
            <button
              type="button"
              className="btn-secondary race-action"
              onClick={handleConflictNext}
            >
              {claimable.length > 0 ? "Claim another pickup" : "Refresh pickups"}
            </button>
          </div>
        )}

        {!loading &&
          !error &&
          !conflict &&
          claimable.length === 0 &&
          !myPickup &&
          !receipt && (
            <div className="empty" role="status">
              No pickups waiting for volunteers yet. Reserve meals from a
              Shelter tab to create one.
            </div>
          )}

        {claimable.map((pickup) => {
          const isClaiming = claimingId === pickup.id;
          const etaText = etaLabelFromInput(etaInput);
          return (
            <article key={pickup.id} className="card listing-card claim-card">
              <div className="listing-top">
                <div>
                  <h3>{pickup.shelterName}</h3>
                  <p className="muted">Pickup #{pickup.id.slice(0, 8)}</p>
                </div>
                <div className="meal-count">
                  <strong>{pickup.quantity}</strong>
                  <span>meals</span>
                </div>
              </div>

              <div className="badges">
                <span
                  className={`pill ${
                    pickup.status === "Reopened" ? "pill-cutoff" : "pill-muted"
                  }`}
                >
                  {pickup.status === "Reopened"
                    ? "Reopened — available"
                    : "Waiting for volunteer"}
                </span>
                <span className="pill pill-muted">Your ETA {etaText}</span>
              </div>

              <p className="muted claim-hint">
                Collect the sealed meals from the caterer and confirm delivery
                at the shelter with its 4-digit code.
              </p>

              <button
                type="button"
                className="btn-primary claim-btn"
                disabled={isClaiming || claimingId !== null}
                onClick={() => void handleClaim(pickup)}
              >
                {isClaiming ? "Claiming…" : "Claim pickup"}
              </button>
            </article>
          );
        })}
      </section>

      {notice && (
        <div className={`alert ${noticeTone}`} role="status">
          {notice}
        </div>
      )}

      {myPickup && (
        <article
          className={`card ticket-card ${wonNotice ? "ticket-won" : ""}`}
          aria-labelledby="active-pickup-title"
        >
          <div className="section-head">
            <div>
              <h2 id="active-pickup-title">Your active pickup</h2>
              <p className="muted">Pickup #{myPickup.id.slice(0, 8)}</p>
            </div>
            <span className="pill pill-cutoff">{statusLabel(myPickup.status)}</span>
          </div>

          <div className="ticket-perforation" aria-hidden="true" />

          <dl className="ticket-ledger">
            <div>
              <dt>Meals</dt>
              <dd className="numeral">{myPickup.quantity}</dd>
            </div>
            <div>
              <dt>Shelter</dt>
              <dd>{myPickup.shelterName}</dd>
            </div>
            <div>
              <dt>ETA</dt>
              <dd className="mono">{formatEtaTime(myPickup.eta)}</dd>
            </div>
          </dl>

          <div className="handoff-controls" role="group" aria-label="Pickup handoff steps">
            {myPickup.status === "Assigned" && (
              <button
                type="button"
                className="btn-primary"
                disabled={statusBusy || droppingId !== null}
                onClick={() => void advanceStatus("EnRoute")}
              >
                {statusBusy ? "Updating…" : "Start trip"}
              </button>
            )}
            {myPickup.status === "EnRoute" && (
              <button
                type="button"
                className="btn-primary"
                disabled={statusBusy || droppingId !== null}
                onClick={() => void advanceStatus("PickedUp")}
              >
                {statusBusy ? "Updating…" : "Picked up"}
              </button>
            )}
            {myPickup.status === "PickedUp" && (
              <div className="code-entry-panel">
                <label className="field delivery-code-field">
                  <span>Enter the shelter’s 4-digit delivery code</span>
                  <input
                    type="text"
                    className="code-input"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={4}
                    pattern="[0-9]{4}"
                    placeholder="• • • •"
                    value={deliveryCode}
                    onChange={(e) => {
                      setDeliveryCode(e.target.value.replace(/\D/g, "").slice(0, 4));
                      setStatusError(null);
                    }}
                    aria-label="4-digit delivery code"
                  />
                </label>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={statusBusy || deliveryCode.length !== 4}
                  onClick={() => void advanceStatus("Delivered")}
                >
                  {statusBusy ? "Confirming…" : "Confirm delivered"}
                </button>
              </div>
            )}
            {statusError && (
              <div className="alert alert-error" role="alert">
                {statusError}
              </div>
            )}
          </div>

          {brief && (
            <div className="brief-box">
              <span className="pill pill-muted">
                {brief.cached ? "Cached fallback" : "Live · Kajal"}
              </span>
              {brief.audioUrl?.trim() && !audioUnavailable && (
                <audio
                  controls
                  preload="none"
                  src={brief.audioUrl.trim()}
                  onError={() => setAudioUnavailable(true)}
                  aria-label={
                    brief.cached
                      ? "Cached pickup brief audio"
                      : "Kajal pickup brief audio"
                  }
                />
              )}
              {(!brief.audioUrl?.trim() || audioUnavailable) && (
                <p className="muted" role="status">
                  Audio unavailable — use the text brief
                </p>
              )}
              <p className="brief-text">{brief.text}</p>
            </div>
          )}

          {(myPickup.status === "Assigned" ||
            myPickup.status === "EnRoute") && (
            <button
              type="button"
              className="btn-secondary drop-btn"
              disabled={droppingId !== null || statusBusy}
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

      {receipt && (
        <article className="card receipt-card" aria-labelledby="receipt-title">
          <div className="section-head">
            <div>
              <h2 id="receipt-title">Delivery receipt</h2>
              <p className="muted">This handoff is complete.</p>
            </div>
            <span className="pill pill-safe">Delivered</span>
          </div>

          <div className="ticket-perforation" aria-hidden="true" />

          <dl className="receipt-ledger">
            <div>
              <dt>Meals</dt>
              <dd>
                <strong className="numeral">{receipt.quantity}</strong> meals
              </dd>
            </div>
            <div>
              <dt>Shelter</dt>
              <dd>{receipt.shelterName}</dd>
            </div>
            <div>
              <dt>Pickup window</dt>
              <dd>
                ETA {formatEtaTime(receipt.eta)} → delivered{" "}
                {formatEtaTime(receipt.deliveredAt)}
              </dd>
            </div>
            <div>
              <dt>Delivery code used</dt>
              <dd>
                <span className="receipt-code">
                  {receipt.code.split("").join(" ")}
                </span>{" "}
                <span className="verified-note">verified</span>
              </dd>
            </div>
          </dl>

          {receiptImpact && (
            <p className="receipt-impact" role="status">
              {`Impact +1 pickup · ${receiptImpact.pickupsCompleted} pickup${
                receiptImpact.pickupsCompleted === 1 ? "" : "s"
              } completed · ${receiptImpact.mealsRescued} meal${
                receiptImpact.mealsRescued === 1 ? "" : "s"
              } rescued`}
            </p>
          )}

          <button
            type="button"
            className="btn-secondary receipt-action"
            onClick={handleDismissReceipt}
          >
            Back to claimable pickups
          </button>
        </article>
      )}
    </section>
  );
}
