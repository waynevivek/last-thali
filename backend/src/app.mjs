import { randomUUID } from "node:crypto";
import { haversineKm } from "./geo.mjs";
import {
  LISTING_STATUSES,
  PICKUP_STATUSES,
  parseCoordParam,
  validateCreateListing,
  validateShelterClaim,
  validateVolunteerClaim,
} from "./validation.mjs";
import { createVoiceController } from "./voice.mjs";
import { createHandoffController, matchStatusPath } from "./handoff.mjs";

const CLAIM_PATH = /^\/listings\/([^/]+)\/claims$/;
const PICKUP_CLAIM_PATH = /^\/pickups\/([^/]+)\/claim$/;
const CACHED_BRIEF_KEY = "briefs/pickup-brief-fallback.mp3";
const VOICE_JOB_PATH = /^\/voice\/([^/]+)$/;

function json(status, body) {
  return { status, body };
}

function randomDeliveryCode() {
  return String(Math.floor(Math.random() * 10000)).padStart(4, "0");
}

function stripCode(pickup) {
  const { code: _code, ...rest } = pickup;
  return rest;
}

function defaultFallbackAudioUrl() {
  const bucket = process.env.AUDIO_BUCKET;
  if (bucket) {
    return `https://${bucket}.s3.ap-south-1.amazonaws.com/${CACHED_BRIEF_KEY}`;
  }
  return "https://last-thali-audio.s3.ap-south-1.amazonaws.com/briefs/pickup-brief-fallback.mp3";
}

function buildTemplateBriefText({ pickup, listing }) {
  const address = listing?.address?.trim() || "caterer pickup address";
  const gate = listing?.gateNote?.trim() ? ` ${listing.gateNote.trim()}.` : "";
  const cutoff = listing?.pickupBy ? ` Cutoff ${listing.pickupBy}.` : "";
  return (
    `Aapko ${pickup.quantity} sealed veg meals ${address} se lene hain.${gate}\n` +
    `Sealed boxes check karo aur shelter par 4-digit code se handoff confirm karo.${cutoff}`
  );
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("BRIEF_TIMEOUT")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createApp({
  store,
  voiceStore,
  transcribe,
  extractDraft,
  lowConfidenceThreshold,
  now = () => new Date().toISOString(),
  newId = () => randomUUID(),
  newCode = randomDeliveryCode,
  // Optional live brief writer (wired to Bedrock + Polly in Ticket #9).
  briefWriter = null,
  briefTimeoutMs = 4000,
  fallbackAudioUrl = defaultFallbackAudioUrl(),
}) {
  const voice = createVoiceController({
    voiceStore,
    transcribe,
    extractDraft,
    lowConfidenceThreshold,
    now,
    newId,
  });
  const handoff = createHandoffController({ store, now, newId });

  async function handleCreateListing(body) {
    const createdAt = now();
    const { value, error } = validateCreateListing(body, createdAt);
    if (error) {
      return json(400, { error: "VALIDATION_ERROR", message: error });
    }

    const listing = {
      id: newId(),
      ...value,
      remaining: value.quantity,
      status: "open",
      createdAt,
    };
    await store.putListing(listing);
    return json(201, listing);
  }

  async function handleListListings(query = {}) {
    const status = query.status || "open";
    if (!LISTING_STATUSES.has(status)) {
      return json(400, {
        error: "VALIDATION_ERROR",
        message: "status must be one of: open, claimed, expired.",
      });
    }

    const userLat = parseCoordParam(query.lat);
    const userLng = parseCoordParam(query.lng);
    const hasCoords = Number.isFinite(userLat) && Number.isFinite(userLng);

    const rows = await store.listListingsByStatus(status);
    const enriched = rows.map((row) =>
      hasCoords
        ? { ...row, distanceKm: haversineKm(userLat, userLng, row.lat, row.lng) }
        : { ...row }
    );

    enriched.sort((a, b) => {
      const cutoffDiff = Date.parse(a.pickupBy) - Date.parse(b.pickupBy);
      if (cutoffDiff !== 0) return cutoffDiff;
      if (hasCoords) {
        return a.distanceKm - b.distanceKm;
      }
      return 0;
    });

    return json(200, { listings: enriched });
  }

  async function handleClaimListing(listingId, body) {
    const { value, error } = validateShelterClaim(body);
    if (error) {
      return json(400, { error: "VALIDATION_ERROR", message: error });
    }

    const at = now();
    const result = await store.reserveListingStock({
      id: listingId,
      quantity: value.quantity,
      now: at,
    });

    if (!result.ok) {
      if (result.reason === "NOT_FOUND") {
        return json(404, {
          error: "NOT_FOUND",
          message: "Listing not found.",
        });
      }

      const listing = result.listing ?? {};
      const remaining = Number.isInteger(listing.remaining)
        ? listing.remaining
        : 0;
      const status = listing.status ?? "expired";
      const message =
        result.reason === "LISTING_EXPIRED"
          ? "This listing is closed or past its pickup cutoff."
          : `Only ${remaining} meals left; you requested ${value.quantity}.`;

      return json(409, {
        error: result.reason,
        remaining,
        requested: value.quantity,
        status,
        message,
      });
    }

    const listing = result.listing;
    // Omit volunteerId/volunteerName/eta entirely (not null) so DynamoDB's
    // attribute_not_exists(volunteerId) condition works for future claims.
    const pickup = {
      id: newId(),
      listingId,
      shelterId: value.shelterId,
      shelterName: value.shelterName,
      quantity: value.quantity,
      status: "ShelterClaimed",
      version: 1,
      code: newCode(),
      createdAt: at,
      updatedAt: at,
    };
    await store.putPickup(pickup);

    await store.putEvent({
      pickupId: pickup.id,
      sk: `${at}#${newId()}`,
      type: "SHELTER_CLAIMED",
      actor: value.shelterId,
      message: `${value.shelterName} reserved ${value.quantity} meals${
        listing.foodType ? ` (${listing.foodType})` : ""
      }.`,
      at,
    });

    return json(200, {
      pickup,
      listing: {
        id: listingId,
        remaining: listing.remaining,
        status: listing.status,
      },
    });
  }

  async function generatePickupBrief({ pickup, listing }) {
    const fallback = () => ({
      text: buildTemplateBriefText({ pickup, listing }),
      audioUrl: fallbackAudioUrl,
      cached: true,
    });

    if (typeof briefWriter !== "function") {
      return fallback();
    }

    try {
      const result = await withTimeout(
        Promise.resolve().then(() =>
          briefWriter({ pickup: stripCode(pickup), listing })
        ),
        briefTimeoutMs
      );
      if (
        !result ||
        typeof result.text !== "string" ||
        result.text.trim().length === 0 ||
        typeof result.audioUrl !== "string" ||
        result.audioUrl.trim().length === 0
      ) {
        return fallback();
      }
      return {
        text: result.text.trim(),
        audioUrl: result.audioUrl.trim(),
        cached: false,
      };
    } catch {
      // Never block or fail a won claim on AI/audio latency or errors.
      return fallback();
    }
  }

  async function handleClaimPickup(pickupId, body) {
    const { value, error } = validateVolunteerClaim(body);
    if (error) {
      return json(400, { error: "VALIDATION_ERROR", message: error });
    }

    const at = now();
    const result = await store.claimPickup({
      id: pickupId,
      volunteerId: value.volunteerId,
      volunteerName: value.volunteerName,
      eta: value.eta,
      now: at,
    });

    if (!result.ok) {
      if (result.reason === "NOT_FOUND") {
        return json(404, {
          error: "NOT_FOUND",
          message: "Pickup not found.",
        });
      }

      const current = result.pickup ?? {};
      const winner =
        result.reason === "ALREADY_CLAIMED" && current.volunteerId
          ? {
              volunteerId: current.volunteerId,
              name: current.volunteerName ?? "",
            }
          : null;
      const eta = current.eta ?? null;
      const status = current.status ?? "Expired";
      const message = winner
        ? `Too late: ${winner.name} already claimed this pickup, ETA ${
            eta ?? "unknown"
          }.`
        : `Pickup cannot be claimed in status ${status}.`;

      return json(409, {
        error: result.reason,
        winner,
        eta,
        status,
        message,
      });
    }

    const pickup = result.pickup;
    await store.putEvent({
      pickupId: pickup.id,
      sk: `${at}#${newId()}`,
      type: "VOLUNTEER_CLAIMED",
      actor: value.volunteerId,
      message: `${value.volunteerName} claimed pickup, ETA ${value.eta}.`,
      at,
    });

    const safePickup = stripCode(pickup);
    const listing =
      typeof store.getListing === "function"
        ? await store.getListing(pickup.listingId)
        : null;
    const brief = await generatePickupBrief({ pickup: safePickup, listing });

    return json(200, { pickup: safePickup, brief });
  }

  async function handleListPickups(query = {}) {
    const { status, listingId, shelterId, volunteerId } = query;
    if (status && !PICKUP_STATUSES.has(status)) {
      return json(400, {
        error: "VALIDATION_ERROR",
        message: `status must be one of: ${[...PICKUP_STATUSES].join(", ")}.`,
      });
    }

    const rows = await store.listPickups({
      listingId,
      shelterId,
      volunteerId,
      status,
    });

    // `code` is only ever visible to the owning shelter. Scoping the request
    // with a matching shelterId is what unlocks it.
    const scopedShelterId =
      typeof shelterId === "string" && shelterId.trim().length > 0
        ? shelterId.trim()
        : null;
    const pickups = rows
      .map((pickup) =>
        scopedShelterId && pickup.shelterId === scopedShelterId
          ? { ...pickup }
          : stripCode(pickup)
      )
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    return json(200, { pickups });
  }

  return {
    async handle({ method, path, query = {}, body }) {
      if (method === "POST" && path === "/listings") {
        return handleCreateListing(body);
      }
      if (method === "GET" && path === "/listings") {
        return handleListListings(query);
      }

      const shelterClaimMatch = method === "POST" ? CLAIM_PATH.exec(path) : null;
      if (shelterClaimMatch) {
        return handleClaimListing(
          decodeURIComponent(shelterClaimMatch[1]),
          body
        );
      }

      const volunteerClaimMatch =
        method === "POST" ? PICKUP_CLAIM_PATH.exec(path) : null;
      if (volunteerClaimMatch) {
        return handleClaimPickup(
          decodeURIComponent(volunteerClaimMatch[1]),
          body
        );
      }

      if (method === "GET" && path === "/pickups") {
        return handleListPickups(query);
      }

      const statusMatch = method === "POST" ? matchStatusPath(path) : null;
      if (statusMatch) {
        return handoff.updateStatus(decodeURIComponent(statusMatch[1]), body);
      }
      if (method === "GET" && path === "/impact") {
        return handoff.getImpact();
      }

      if (method === "POST" && path === "/voice/start") {
        return voice.start(body);
      }

      const voiceMatch = method === "GET" ? VOICE_JOB_PATH.exec(path) : null;
      if (voiceMatch) {
        return voice.get(decodeURIComponent(voiceMatch[1]));
      }

      return json(404, {
        error: "NOT_FOUND",
        message: `No route for ${method} ${path}`,
      });
    },
  };
}
