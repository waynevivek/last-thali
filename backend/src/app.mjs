import { randomUUID } from "node:crypto";
import { haversineKm } from "./geo.mjs";
import {
  LISTING_STATUSES,
  parseCoordParam,
  validateCreateListing,
} from "./validation.mjs";

function json(status, body) {
  return { status, body };
}

export function createApp({
  store,
  now = () => new Date().toISOString(),
  newId = () => randomUUID(),
}) {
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

  return {
    async handle({ method, path, query = {}, body }) {
      if (method === "POST" && path === "/listings") {
        return handleCreateListing(body);
      }
      if (method === "GET" && path === "/listings") {
        return handleListListings(query);
      }
      return json(404, {
        error: "NOT_FOUND",
        message: `No route for ${method} ${path}`,
      });
    },
  };
}
