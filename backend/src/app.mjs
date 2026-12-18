import { randomUUID } from "node:crypto";
import { haversineKm } from "./geo.mjs";
import {
  LISTING_STATUSES,
  PICKUP_STATUSES,
  parseCoordParam,
  validateCreateListing,
  validateShelterClaim,
} from "./validation.mjs";
import { createVoiceController } from "./voice.mjs";

const CLAIM_PATH = /^\/listings\/([^/]+)\/claims$/;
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

export function createApp({
  store,
  voiceStore,
  transcribe,
  extractDraft,
  lowConfidenceThreshold,
  now = () => new Date().toISOString(),
  newId = () => randomUUID(),
  newCode = randomDeliveryCode,
}) {
  const voice = createVoiceController({
    voiceStore,
    transcribe,
    extractDraft,
    lowConfidenceThreshold,
    now,
    newId,
  });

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
    const pickup = {
      id: newId(),
      listingId,
      shelterId: value.shelterId,
      shelterName: value.shelterName,
      quantity: value.quantity,
      volunteerId: null,
      volunteerName: null,
      eta: null,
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

      const claimMatch = method === "POST" ? CLAIM_PATH.exec(path) : null;
      if (claimMatch) {
        return handleClaimListing(decodeURIComponent(claimMatch[1]), body);
      }

      if (method === "GET" && path === "/pickups") {
        return handleListPickups(query);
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
