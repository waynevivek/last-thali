import type { StorageLike } from "../session";
import { formatIstTimeLabel } from "../formatTime";
import {
  ApiError,
  type CreateListingRequest,
  type DropPickupRequest,
  type DropPickupResponse,
  type LastThaliApi,
  type ListPickupsParams,
  type Listing,
  type ListingDraft,
  type ListingStatus,
  type MediaFormat,
  type ImpactStats,
  type Pickup,
  type PickupDetailResponse,
  type PickupEvent,
  type PickupStatus,
  type ShelterClaimRequest,
  type ShelterClaimResponse,
  type ShelterPickup,
  type VolunteerClaimRequest,
  type VolunteerClaimResponse,
  type VolunteerPickup,
  type UpdatePickupStatusRequest,
  type VoiceJobResponse,
  type VoiceReadyJob,
  type VoiceStartRequest,
  type VoiceStartResponse,
} from "../types";

const LISTINGS_KEY = "last-thali:mock-listings";
const PICKUPS_KEY = "last-thali:mock-pickups";
const EVENTS_KEY = "last-thali:mock-events";
const VOICE_JOBS_KEY = "last-thali:mock-voice-jobs";
const EARTH_RADIUS_KM = 6371;
const MEDIA_FORMATS = new Set<MediaFormat>(["webm", "mp4", "wav", "ogg"]);
const MAX_VOICE_AUDIO_BYTES = 4 * 1024 * 1024;
const STATUS_EVENT_BY_TARGET = {
  EnRoute: "EN_ROUTE",
  PickedUp: "PICKED_UP",
  Delivered: "DELIVERED",
} as const;

function canTransition(
  current: PickupStatus,
  target: UpdatePickupStatusRequest["status"]
): boolean {
  if (target === "EnRoute") return current === "Assigned";
  if (target === "PickedUp") return current === "Assigned" || current === "EnRoute";
  return current === "PickedUp";
}

function calculateImpact(pickups: ShelterPickup[], events: MockEvent[]): ImpactStats {
  const delivered = pickups.filter((pickup) => pickup.status === "Delivered");
  const reroutes = new Set(
    events
      .filter((event) => event.type === "DROPPED" || event.type === "REOPENED_TIMEOUT")
      .map((event) => `${event.pickupId}#${event.sk}`)
  );
  return {
    mealsRescued: delivered.reduce((sum, pickup) => sum + pickup.quantity, 0),
    sheltersServed: new Set(delivered.map((pickup) => pickup.shelterId).filter(Boolean)).size,
    pickupsCompleted: delivered.length,
    reroutes: reroutes.size,
  };
}

function buildTemplateBriefText(pickup: { quantity: number }, listing: Listing | null): string {
  const address = listing?.address?.trim() || "caterer pickup address";
  const gate = listing?.gateNote?.trim() ? ` ${listing.gateNote.trim()}.` : "";
  const cutoff = listing?.pickupBy
    ? ` Cutoff ${formatIstTimeLabel(listing.pickupBy, "unknown")}.`
    : "";
  return (
    `Aapko ${pickup.quantity} sealed veg meals ${address} se lene hain.${gate}\n` +
    `Sealed veg aur prepared-time checklist check karo; shelter par 4-digit code se handoff confirm karo.${cutoff}`
  );
}

type MockEvent = PickupEvent;

interface MockVoiceJobRecord {
  jobId: string;
  catererId: string;
  mediaFormat: MediaFormat;
  polls: number;
  createdAt: string;
  ready?: VoiceReadyJob;
}

function readVoiceJobs(storage: StorageLike): MockVoiceJobRecord[] {
  return readArray<MockVoiceJobRecord>(storage, VOICE_JOBS_KEY);
}

function writeVoiceJobs(storage: StorageLike, jobs: MockVoiceJobRecord[]): void {
  writeArray(storage, VOICE_JOBS_KEY, jobs);
}

function decodedBase64Bytes(cleaned: string): number {
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  return (cleaned.length * 3) / 4 - padding;
}

function buildMockVoiceReady(jobId: string, at: string): VoiceReadyJob {
  const nowMs = Date.parse(at);
  const baseMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const draft: ListingDraft = {
    foodType: "Veg wedding thalis (dal, paneer, roti, rice)",
    quantity: 80,
    preparedAt: new Date(baseMs - 25 * 60_000).toISOString(),
    pickupBy: new Date(baseMs + 85 * 60_000).toISOString(),
    address: "Royal Orchid Lawn, Gate 2, Rohini, Delhi",
    gateNote: "Service Gate 2, ask for banquet supervisor",
    lat: 28.7041,
    lng: 77.1025,
    veg: true,
    sealed: true,
  };
  const confidence = {
    foodType: 0.95,
    quantity: 0.9,
    preparedAt: 0.84,
    pickupBy: 0.62,
    address: 0.93,
    gateNote: 0.51,
    lat: 0.9,
    lng: 0.9,
    veg: 0.98,
    sealed: 0.98,
  };
  return {
    jobId,
    status: "ready",
    transcript:
      "Haan ji, shaadi mein 80 sealed veg thali bachi hain. Rohini Royal Orchid Lawn, Gate 2 se pickup ho jayega.",
    draft,
    confidence,
    lowConfidenceFields: Object.entries(confidence)
      .filter(([, score]) => score < 0.7)
      .map(([field]) => field),
    source: "voice",
  };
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
  const { code: _code, shelterId: _shelterId, ...rest } = pickup;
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
          ? `Too late: ${winner.name} already claimed this pickup, ETA ${formatIstTimeLabel(
              pickup.eta,
              "unknown"
            )}.`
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
        message: `${volunteerName} claimed pickup, ETA ${formatIstTimeLabel(
          eta,
          "unknown"
        )}.`,
        at,
      };
      writeEvents(storage, [...readEvents(storage), event]);

      const listing =
        readListings(storage).find((item) => item.id === pickup.listingId) ?? null;
      const brief = {
        text: buildTemplateBriefText(pickup, listing),
        audioUrl: null,
        cached: true,
      };

      return { pickup: stripCode(pickup), brief };
    },

    async dropPickup(
      pickupId: string,
      input: DropPickupRequest
    ): Promise<DropPickupResponse> {
      const at = now();
      const volunteerId = input.volunteerId?.trim() ?? "";
      if (!volunteerId) {
        throw new ApiError(400, "VALIDATION_ERROR", "volunteerId is required.");
      }

      const pickups = readPickups(storage);
      const pickup = pickups.find((item) => item.id === pickupId);
      if (!pickup) {
        throw new ApiError(404, "NOT_FOUND", "Pickup not found.");
      }

      const droppable =
        pickup.status === "Assigned" || pickup.status === "EnRoute";
      if (!droppable) {
        throw new ApiError(
          409,
          "INVALID_STATUS",
          `Pickup cannot be dropped in status ${pickup.status}.`,
          { status: pickup.status }
        );
      }
      if (pickup.volunteerId !== volunteerId) {
        throw new ApiError(
          409,
          "NOT_OWNER",
          "Only the assigned volunteer can drop this pickup.",
          { status: pickup.status }
        );
      }

      const reason = input.reason?.trim();
      const droppedName = pickup.volunteerName ?? volunteerId;
      // Mirror DynamoDB REMOVE: delete the attributes entirely so a future
      // claim still satisfies attribute_not_exists(volunteerId).
      delete pickup.volunteerId;
      delete pickup.volunteerName;
      delete pickup.eta;
      pickup.status = "Reopened";
      pickup.version = (pickup.version ?? 1) + 1;
      pickup.updatedAt = at;
      writePickups(storage, pickups);

      const event: MockEvent = {
        pickupId: pickup.id,
        sk: `${at}#${newId()}`,
        type: "DROPPED",
        actor: volunteerId,
        message: `${droppedName} dropped pickup${
          reason ? `: ${reason}` : ""
        }. Reopened for the next volunteer.`,
        at,
      };
      writeEvents(storage, [...readEvents(storage), event]);

      return { pickup: stripCode(pickup) };
    },

    async getPickup(
      pickupId: string,
      params: { shelterId?: string } = {}
    ): Promise<PickupDetailResponse> {
      const pickup = readPickups(storage).find((item) => item.id === pickupId);
      if (!pickup) {
        throw new ApiError(404, "NOT_FOUND", "Pickup not found.");
      }
      const scopedShelterId = params.shelterId?.trim();
      const visiblePickup: Pickup =
        scopedShelterId && pickup.shelterId === scopedShelterId
          ? { ...pickup }
          : stripCode(pickup);
      const events = readEvents(storage)
        .filter((event) => event.pickupId === pickupId)
        .sort((a, b) => String(a.sk ?? a.at).localeCompare(String(b.sk ?? b.at)));
      return { pickup: visiblePickup, events };
    },

    async updatePickupStatus(
      pickupId: string,
      input: UpdatePickupStatusRequest
    ): Promise<Pickup> {
      if (
        !input.actorId?.trim() ||
        (input.role !== "volunteer" && input.role !== "shelter") ||
        !Object.hasOwn(STATUS_EVENT_BY_TARGET, input.status)
      ) {
        throw new ApiError(400, "VALIDATION_ERROR", "actorId, role, and target status are required.");
      }

      const pickups = readPickups(storage);
      const pickup = pickups.find((item) => item.id === pickupId);
      if (!pickup) throw new ApiError(404, "NOT_FOUND", "Pickup not found.");

      const actorId = input.actorId.trim();
      const ownsPickup = input.role === "volunteer"
        ? pickup.volunteerId === actorId
        : pickup.shelterId === actorId;
      if (!ownsPickup) {
        throw new ApiError(409, "NOT_OWNER", "Caller does not own this pickup.", {
          status: pickup.status,
        });
      }
      if (!canTransition(pickup.status, input.status)) {
        throw new ApiError(409, "INVALID_TRANSITION", "Pickup status cannot move to that step.", {
          status: pickup.status,
        });
      }
      if (input.status === "Delivered" && input.code !== pickup.code) {
        throw new ApiError(409, "INVALID_CODE", "The delivery code does not match.", {
          status: pickup.status,
        });
      }

      const at = now();
      pickup.status = input.status;
      pickup.updatedAt = at;
      pickup.version = (pickup.version ?? 1) + 1;
      writePickups(storage, pickups);
      writeEvents(storage, [
        ...readEvents(storage),
        {
          pickupId,
          sk: `${at}#${newId()}`,
          type: STATUS_EVENT_BY_TARGET[input.status],
          actor: actorId,
          message: `${input.role === "volunteer" ? "Volunteer" : "Shelter"} marked pickup ${input.status}.`,
          at,
        },
      ]);

      return input.role === "volunteer" ? stripCode(pickup) : pickup;
    },

    async getImpact(): Promise<ImpactStats> {
      return calculateImpact(readPickups(storage), readEvents(storage));
    },

    async startVoiceJob(input: VoiceStartRequest): Promise<VoiceStartResponse> {
      if (!input.transcript && !MEDIA_FORMATS.has(input.mediaFormat!)) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "mediaFormat must be one of: webm, mp4, wav, ogg."
        );
      }
      if (!input.transcript && typeof input.audioBase64 !== "string") {
        throw new ApiError(400, "VALIDATION_ERROR", "audioBase64 is required.");
      }
      const cleaned = (input.audioBase64 ?? "").replace(/\s+/g, "");
      if (
        cleaned.length === 0 ||
        cleaned.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)
      ) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "audioBase64 must be valid base64."
        );
      }
      const bytes = decodedBase64Bytes(cleaned);
      if (bytes <= 0) {
        throw new ApiError(400, "VALIDATION_ERROR", "audioBase64 is required.");
      }
      if (bytes > MAX_VOICE_AUDIO_BYTES) {
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "audioBase64 exceeds the 4 MB decoded limit."
        );
      }
      if (!input.catererId?.trim()) {
        throw new ApiError(400, "VALIDATION_ERROR", "catererId is required.");
      }

      const jobId = newId();
      const record: MockVoiceJobRecord = {
        jobId,
        catererId: input.catererId.trim(),
        mediaFormat: input.mediaFormat!,
        polls: 0,
        createdAt: now(),
      };
      writeVoiceJobs(storage, [record, ...readVoiceJobs(storage)]);
      return { jobId, status: "processing" };
    },

    async getVoiceJob(jobId: string): Promise<VoiceJobResponse> {
      const jobs = readVoiceJobs(storage);
      const index = jobs.findIndex((job) => job.jobId === jobId);
      if (index === -1) {
        throw new ApiError(404, "NOT_FOUND", "Voice job not found.");
      }

      const job = jobs[index];
      if (job.ready) return job.ready;

      job.polls += 1;
      if (job.polls === 1) {
        writeVoiceJobs(storage, jobs);
        return { jobId, status: "processing", stage: "transcribing" };
      }
      if (job.polls === 2) {
        writeVoiceJobs(storage, jobs);
        return { jobId, status: "processing", stage: "drafting" };
      }

      job.ready = buildMockVoiceReady(jobId, now());
      writeVoiceJobs(storage, jobs);
      return job.ready;
    },
  };
}
