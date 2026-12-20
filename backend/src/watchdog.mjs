import { randomUUID } from "node:crypto";
import { sendNextVolunteerNudge } from "./notify.mjs";
import { createDynamoStore } from "./store.mjs";
import { formatIstTimeLabel } from "./timeFormat.mjs";

// Default grace window after a volunteer's ETA before the watchdog reopens a
// stalled pickup. Override per-run with `graceMs` or env WATCHDOG_GRACE_MINUTES.
export const DEFAULT_GRACE_MS = 10 * 60 * 1000;

function resolveGraceMs(graceMs, env) {
  if (Number.isFinite(graceMs) && graceMs >= 0) return graceMs;
  const minutes = Number(env?.WATCHDOG_GRACE_MINUTES);
  if (Number.isFinite(minutes) && minutes >= 0) return minutes * 60_000;
  const ms = Number(env?.WATCHDOG_GRACE_MS);
  if (Number.isFinite(ms) && ms >= 0) return ms;
  return DEFAULT_GRACE_MS;
}

function stripForNudge(pickup) {
  const {
    code: _code,
    volunteerId: _volunteerId,
    volunteerName: _volunteerName,
    eta: _eta,
    ...rest
  } = pickup;
  return { ...rest, status: "Reopened" };
}

export function createWatchdog({
  store,
  now = () => new Date().toISOString(),
  newId = () => randomUUID(),
  env = process.env,
  telegramFetch = (...args) => fetch(...args),
  logger = console,
  graceMs,
} = {}) {
  const effectiveGraceMs = resolveGraceMs(graceMs, env);

  async function run() {
    const at = now();
    const nowMs = Date.parse(at);
    const summary = {
      at,
      expiredListings: 0,
      expiredPickups: 0,
      reopenedPickups: 0,
    };

    // 1. Expire open listings whose pickup cutoff has passed. The DynamoDB
    // condition (#status = :open) protects claimed/expired listings.
    const openListings = await store.listListingsByStatus("open");
    const listingCache = new Map();
    for (const listing of openListings) {
      if (!listing || typeof listing.id !== "string") continue;
      listingCache.set(listing.id, listing);
      if (!(Date.parse(listing.pickupBy) <= nowMs)) continue;
      const result = await store.expireListing({ id: listing.id, now: at });
      if (result?.ok) summary.expiredListings += 1;
    }

    async function getListingCached(id) {
      if (!id) return null;
      if (!listingCache.has(id)) {
        listingCache.set(
          id,
          typeof store.getListing === "function"
            ? await store.getListing(id)
            : null
        );
      }
      return listingCache.get(id);
    }

    // 2. Expire non-delivered pickups past their listing's pickupBy, and
    // reopen Assigned/EnRoute pickups past eta + grace. Delivered and already
    // Expired rows are skipped here and protected by DynamoDB conditions.
    const pickups = await store.listPickups();
    for (const pickup of pickups) {
      if (!pickup || typeof pickup.id !== "string") continue;
      if (pickup.status === "Delivered" || pickup.status === "Expired") continue;

      const listing = await getListingCached(pickup.listingId);
      const cutoffPassed =
        Boolean(listing) && Date.parse(listing.pickupBy) <= nowMs;

      if (cutoffPassed) {
        const atIso = at;
        const event = {
          pickupId: pickup.id,
          sk: `${atIso}#${newId()}`,
          type: "EXPIRED",
          actor: "watchdog",
          message: `Pickup expired after listing pickup cutoff ${formatIstTimeLabel(
            listing.pickupBy,
            "unknown"
          )}.`,
          at: atIso,
        };
        const result = await store.expirePickup({
          id: pickup.id,
          now: atIso,
          event,
        });
        if (result?.ok) summary.expiredPickups += 1;
        continue;
      }

      if (pickup.status !== "Assigned" && pickup.status !== "EnRoute") continue;
      const etaMs = Date.parse(pickup.eta);
      if (!Number.isFinite(etaMs) || typeof pickup.volunteerId !== "string") {
        continue;
      }
      if (etaMs + effectiveGraceMs > nowMs) continue;

      const cutoffIso = new Date(nowMs - effectiveGraceMs).toISOString();
      const event = {
        pickupId: pickup.id,
        sk: `${at}#${newId()}`,
        type: "REOPENED_TIMEOUT",
        actor: pickup.volunteerId,
        message:
          `Volunteer ${pickup.volunteerName ?? pickup.volunteerId} did not ` +
          `complete pickup by ETA ${formatIstTimeLabel(
            pickup.eta,
            "unknown"
          )} + grace; reopened for the next volunteer.`,
        at,
      };
      const result = await store.reopenTimedOutPickup({
        id: pickup.id,
        volunteerId: pickup.volunteerId,
        cutoff: cutoffIso,
        now: at,
        event,
      });
      if (!result?.ok) continue;
      summary.reopenedPickups += 1;

      // Notify the next deterministic volunteer. Telegram/logger errors must
      // never fail or roll back the reopen.
      try {
        let events = [];
        if (typeof store.listEvents === "function") {
          events = await store.listEvents(pickup.id);
        }
        const excludedVolunteerIds = events
          .filter(
            (item) =>
              (item.type === "DROPPED" || item.type === "REOPENED_TIMEOUT") &&
              item.actor &&
              item.actor !== "watchdog"
          )
          .map((item) => item.actor);
        await sendNextVolunteerNudge({
          pickup: stripForNudge(pickup),
          listing,
          previousVolunteerId: pickup.volunteerId,
          excludedVolunteerIds,
          env,
          telegramFetch,
          logger,
        });
      } catch (err) {
        logger.warn?.(
          "[LastThali nudge] failed to dispatch nudge",
          err?.message ?? String(err)
        );
      }
    }

    return summary;
  }

  return { run };
}

// EventBridge Scheduler entry point (rate(1 minute), ap-south-1).
export async function handler(event = {}) {
  const watchdog = createWatchdog({ store: createDynamoStore() });
  return watchdog.run(event);
}
