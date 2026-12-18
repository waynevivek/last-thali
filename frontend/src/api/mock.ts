import type { StorageLike } from "../session";
import {
  ApiError,
  type CreateListingRequest,
  type LastThaliApi,
  type Listing,
  type ListingStatus,
} from "../types";

const LISTINGS_KEY = "last-thali:mock-listings";
const EARTH_RADIUS_KM = 6371;

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}

function readListings(storage: StorageLike): Listing[] {
  try {
    const raw = storage.getItem(LISTINGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeListings(storage: StorageLike, listings: Listing[]): void {
  try {
    storage.setItem(LISTINGS_KEY, JSON.stringify(listings));
  } catch {
    // Ignore storage quota / privacy errors in mock mode.
  }
}

export function createMockApi({
  storage = window.localStorage,
  now = () => new Date().toISOString(),
  newId = () => crypto.randomUUID(),
}: {
  storage?: StorageLike;
  now?: () => string;
  newId?: () => string;
} = {}): LastThaliApi {
  return {
    mode: "mock",

    async createListing(input: CreateListingRequest): Promise<Listing> {
      const createdAt = now();
      if (!input.foodType.trim() || !input.address.trim()) {
        throw new ApiError(400, "VALIDATION_ERROR", "Food description and pickup address are required.");
      }
      if (!Number.isInteger(input.quantity) || input.quantity < 1) {
        throw new ApiError(400, "VALIDATION_ERROR", "Quantity must be a whole number >= 1.");
      }
      if (input.sealed !== true || input.veg !== true) {
        throw new ApiError(400, "VALIDATION_ERROR", "Confirm both sealed and vegetarian safety checks.");
      }
      const preparedMs = Date.parse(input.preparedAt);
      const pickupByMs = Date.parse(input.pickupBy);
      const nowMs = Date.parse(createdAt);
      if (!Number.isFinite(preparedMs) || !Number.isFinite(pickupByMs)) {
        throw new ApiError(400, "VALIDATION_ERROR", "Valid prepared time and pickup cutoff are required.");
      }
      if (pickupByMs <= preparedMs) {
        throw new ApiError(400, "VALIDATION_ERROR", "Pickup cutoff must be after prepared time.");
      }
      if (pickupByMs <= nowMs) {
        throw new ApiError(400, "VALIDATION_ERROR", "Pickup cutoff must be in the future.");
      }

      const listing: Listing = {
        id: newId(),
        ...input,
        foodType: input.foodType.trim(),
        address: input.address.trim(),
        gateNote: input.gateNote?.trim() || undefined,
        preparedAt: new Date(preparedMs).toISOString(),
        pickupBy: new Date(pickupByMs).toISOString(),
        remaining: input.quantity,
        status: "open",
        createdAt,
      };

      const existing = readListings(storage);
      writeListings(storage, [listing, ...existing]);
      return listing;
    },

    async listListings(params: {
      status?: ListingStatus;
      lat?: number;
      lng?: number;
    } = {}): Promise<Listing[]> {
      const status = params.status ?? "open";
      const hasCoords =
        typeof params.lat === "number" &&
        Number.isFinite(params.lat) &&
        typeof params.lng === "number" &&
        Number.isFinite(params.lng);

      const items = readListings(storage)
        .filter((item) => item.status === status)
        .map((item) =>
          hasCoords
            ? {
                ...item,
                distanceKm: haversineKm(params.lat!, params.lng!, item.lat, item.lng),
              }
            : { ...item }
        );

      items.sort((a, b) => {
        const diff = Date.parse(a.pickupBy) - Date.parse(b.pickupBy);
        if (diff !== 0) return diff;
        return hasCoords ? (a.distanceKm ?? 0) - (b.distanceKm ?? 0) : 0;
      });
      return items;
    },
  };
}
