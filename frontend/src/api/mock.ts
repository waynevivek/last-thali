import type { StorageLike } from "../session";
import {
  ApiError,
  type CreateListingRequest,
  type LastThaliApi,
  type ListPickupsParams,
  type Listing,
  type ListingStatus,
  type Pickup,
  type PickupStatus,
  type ShelterClaimRequest,
  type ShelterClaimResponse,
  type ShelterPickup,
  type VolunteerClaimRequest,
  type VolunteerClaimResponse,
  type VolunteerPickup,
} from "../types";

const LISTINGS_KEY = "last-thali:mock-listings";
const PICKUPS_KEY = "last-thali:mock-pickups";
const EVENTS_KEY = "last-thali:mock-events";
const EARTH_RADIUS_KM = 6371;
const FALLBACK_BRIEF_AUDIO_URL =
  "https://last-thali-audio.s3.ap-south-1.amazonaws.com/briefs/pickup-brief-fallback.mp3";

function buildTemplateBriefText(pickup: { quantity: number }, listing: Listing | null): string {
  const address = listing?.address?.trim() || "caterer pickup address";
  const gate = listing?.gateNote?.trim() ? ` ${listing.gateNote.trim()}.` : "";
  const cutoff = listing?.pickupBy ? ` Cutoff ${listing.pickupBy}.` : "";
  return (
    `Aapko ${pickup.quantity} sealed veg meals ${address} se lene hain.${gate}\n` +
    `Sealed boxes check karo aur shelter par 4-digit code se handoff confirm karo.${cutoff}`
  );
}

interface MockEvent {
  pickupId: string;
  sk: string;
  type: string;
  actor: string;
  message: string;
  at: string;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}

function readArray<T>(storage: StorageLike, key: string): T[] {
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeArray<T>(storage: StorageLike, key: string, items: T[]): void {
  try {
    storage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage quota / privacy errors in mock mode.
  }
}

function readListings(storage: StorageLike): Listing[] {
  return readArray<Listing>(storage, LISTINGS_KEY);
}

function writeListings(storage: StorageLike, listings: Listing[]): void {
  writeArray(storage, LISTINGS_KEY, listings);
}

function readPickups(storage: StorageLike): ShelterPickup[] {
  return readArray<ShelterPickup>(storage, PICKUPS_KEY);
}

function writePickups(storage: StorageLike, pickups: ShelterPickup[]): void {
  writeArray(storage, PICKUPS_KEY, pickups);
}

function readEvents(storage: StorageLike): MockEvent[] {
  return readArray<MockEvent>(storage, EVENTS_KEY);
}

function writeEvents(storage: StorageLike, events: MockEvent[]): void {
  writeArray(storage, EVENTS_KEY, events);
}

function stripCode(pickup: ShelterPickup): VolunteerPickup {
  const { code: _code, ...rest } = pickup;
  return rest;
}

export function createMockApi({
  storage = window.localStorage,
  now = () => new Date().toISOString(),
  newId = () => crypto.randomUUID(),
  newCode = () => String(Math.floor(Math.random() * 10000)).padStart(4, "0"),
}: {
  storage?: StorageLike;
  now?: () => string;
  newId?: () => string;
  newCode?: () => string;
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

    async claimListingStock(
      listingId: string,
      input: ShelterClaimRequest
    ): Promise<ShelterClaimResponse> {
      const at = now();
      const shelterId = input.shelterId?.trim() ?? "";
      const shelterName = input.shelterName?.trim() ?? "";

      if (!shelterId || !shelterName) {
        throw new ApiError(400, "VALIDATION_ERROR", "shelterId and shelterName are required.");
      }
      if (!Number.isInteger(input.quantity) || input.quantity < 1) {
        throw new ApiError(400, "VALIDATION_ERROR", "Quantity must be a whole number >= 1.");
      }

      const listings = readListings(storage);
      const listing = listings.find((item) => item.id === listingId);
      if (!listing) {
        throw new ApiError(404, "NOT_FOUND", "Listing not found.");
      }

      const expired =
        listing.status !== "open" || Date.parse(listing.pickupBy) <= Date.parse(at);
      if (expired) {
        throw new ApiError(
          409,
          "LISTING_EXPIRED",
          "This listing is closed or past its pickup cutoff.",
          {
            remaining: listing.remaining,
            requested: input.quantity,
            status: listing.status,
          }
        );
      }

      if (listing.remaining < input.quantity) {
        throw new ApiError(
          409,
          "INSUFFICIENT_STOCK",
          `Only ${listing.remaining} meals left; you requested ${input.quantity}.`,
          {
            remaining: listing.remaining,
            requested: input.quantity,
            status: listing.status,
          }
        );
      }

      // Same conditional semantics as DynamoDB: check, then mutate only on success.
      listing.remaining -= input.quantity;
      if (listing.remaining === 0) {
        listing.status = "claimed";
      }
      writeListings(storage, listings);

      // Omit volunteerId/volunteerName/eta (not null) so the claim condition
      // mirrors DynamoDB's attribute_not_exists(volunteerId).
      const pickup: ShelterPickup = {
        id: newId(),
        listingId: listing.id,
        shelterId,
        shelterName,
        quantity: input.quantity,
        status: "ShelterClaimed",
        version: 1,
        code: newCode(),
        createdAt: at,
        updatedAt: at,
      };
      writePickups(storage, [pickup, ...readPickups(storage)]);

      const event: MockEvent = {
        pickupId: pickup.id,
        sk: `${at}#${newId()}`,
        type: "SHELTER_CLAIMED",
        actor: shelterId,
        message: `${shelterName} reserved ${input.quantity} meals (${listing.foodType}).`,
        at,
      };
      writeEvents(storage, [...readEvents(storage), event]);

      return {
        pickup,
        listing: {
          id: listing.id,
          remaining: listing.remaining,
          status: listing.status,
        },
      };
    },

    async listPickups(params: ListPickupsParams = {}): Promise<Pickup[]> {
      const scopedShelterId = params.shelterId?.trim() || null;
      const filtered = readPickups(storage)
        .filter((p) => !params.listingId || p.listingId === params.listingId)
        .filter((p) => !params.shelterId || p.shelterId === params.shelterId)
        .filter((p) => !params.volunteerId || p.volunteerId === params.volunteerId)
        .filter((p) => !params.status || p.status === (params.status as PickupStatus));

      return filtered
        .map((pickup) =>
          scopedShelterId && pickup.shelterId === scopedShelterId
            ? { ...pickup }
            : stripCode(pickup)
        )
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },

    async claimPickup(
      pickupId: string,
      input: VolunteerClaimRequest
    ): Promise<VolunteerClaimResponse> {
      const at = now();
      const volunteerId = input.volunteerId?.trim() ?? "";
      const volunteerName = input.volunteerName?.trim() ?? "";
      const etaMs = Date.parse(input.eta ?? "");

      if (!volunteerId || !volunteerName) {
        throw new ApiError(400, "VALIDATION_ERROR", "volunteerId and volunteerName are required.");
      }
      if (!Number.isFinite(etaMs)) {
        throw new ApiError(400, "VALIDATION_ERROR", "eta must be an ISO-8601 timestamp.");
      }
      const eta = new Date(etaMs).toISOString();

      const pickups = readPickups(storage);
      const pickup = pickups.find((item) => item.id === pickupId);
      if (!pickup) {
        throw new ApiError(404, "NOT_FOUND", "Pickup not found.");
      }

      const claimable =
        pickup.status === "ShelterClaimed" || pickup.status === "Reopened";
      const alreadyClaimed =
        typeof pickup.volunteerId === "string" && pickup.volunteerId.length > 0;

      if (!claimable || alreadyClaimed) {
        const winner = alreadyClaimed
          ? {
              volunteerId: pickup.volunteerId as string,
              name: pickup.volunteerName ?? "",
            }
          : null;
        const message = winner
          ? `Too late: ${winner.name} already claimed this pickup, ETA ${
              pickup.eta ?? "unknown"
            }.`
          : `Pickup cannot be claimed in status ${pickup.status}.`;
        throw new ApiError(
          409,
          alreadyClaimed ? "ALREADY_CLAIMED" : "INVALID_STATUS",
          message,
          {
            winner,
            eta: pickup.eta ?? null,
            status: pickup.status,
          }
        );
      }

      // Same conditional semantics as DynamoDB: mutate only when the claim wins.
      pickup.volunteerId = volunteerId;
      pickup.volunteerName = volunteerName;
      pickup.eta = eta;
      pickup.status = "Assigned";
      pickup.version = (pickup.version ?? 1) + 1;
      pickup.updatedAt = at;
      writePickups(storage, pickups);

      const event: MockEvent = {
        pickupId: pickup.id,
        sk: `${at}#${newId()}`,
        type: "VOLUNTEER_CLAIMED",
        actor: volunteerId,
        message: `${volunteerName} claimed pickup, ETA ${eta}.`,
        at,
      };
      writeEvents(storage, [...readEvents(storage), event]);

      const listing =
        readListings(storage).find((item) => item.id === pickup.listingId) ?? null;
      const brief = {
        text: buildTemplateBriefText(pickup, listing),
        audioUrl: FALLBACK_BRIEF_AUDIO_URL,
        cached: true,
      };

      return { pickup: stripCode(pickup), brief };
    },
  };
}
