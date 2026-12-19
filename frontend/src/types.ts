export type Role = "caterer" | "shelter" | "volunteer";

export type ListingStatus = "open" | "claimed" | "expired";
export type ListingSource = "voice" | "sample" | "manual";

export interface DemoProfile {
  id: string;
  role: Role;
  name: string;
  subtitle: string;
  address: string;
  lat: number;
  lng: number;
}

export interface CreateListingRequest {
  catererId: string;
  catererName: string;
  foodType: string;
  quantity: number;
  preparedAt: string;
  pickupBy: string;
  address: string;
  gateNote?: string;
  lat: number;
  lng: number;
  sealed: true;
  veg: true;
  source: ListingSource;
  transcriptKey?: string;
}

export interface Listing {
  id: string;
  catererId: string;
  catererName: string;
  foodType: string;
  quantity: number;
  remaining: number;
  preparedAt: string;
  pickupBy: string;
  address: string;
  gateNote?: string;
  lat: number;
  lng: number;
  sealed: boolean;
  veg: boolean;
  status: ListingStatus;
  source: ListingSource;
  transcriptKey?: string;
  distanceKm?: number;
  createdAt: string;
}

export type PickupStatus =
  | "ShelterClaimed"
  | "Assigned"
  | "EnRoute"
  | "PickedUp"
  | "Delivered"
  | "Reopened"
  | "Expired";

export interface ShelterClaimRequest {
  shelterId: string;
  shelterName: string;
  quantity: number;
}

export interface BasePickup {
  id: string;
  listingId: string;
  shelterName: string;
  quantity: number;
  volunteerId?: string | null;
  volunteerName?: string | null;
  eta?: string | null;
  status: PickupStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ShelterPickup extends BasePickup {
  shelterId: string;
  code: string;
}

/** Volunteer-facing pickup shape: never carries the 4-digit delivery code. */
export type VolunteerPickup = Omit<BasePickup, "code" | "shelterId">;

export type Pickup = ShelterPickup | VolunteerPickup;

export interface ListPickupsParams {
  listingId?: string;
  shelterId?: string;
  volunteerId?: string;
  status?: PickupStatus;
}

export interface ShelterClaimResponse {
  pickup: ShelterPickup;
  listing: {
    id: string;
    remaining: number;
    status: ListingStatus;
  };
}

export interface VolunteerClaimRequest {
  volunteerId: string;
  volunteerName: string;
  eta: string;
}

export interface DropPickupRequest {
  volunteerId: string;
  reason?: string;
}

export type PickupEventType =
  | "SHELTER_CLAIMED"
  | "VOLUNTEER_CLAIMED"
  | "EN_ROUTE"
  | "PICKED_UP"
  | "DELIVERED"
  | "DROPPED"
  | "REOPENED_TIMEOUT"
  | "EXPIRED";

export interface PickupEvent {
  pickupId: string;
  sk: string;
  type: PickupEventType;
  actor: string;
  message: string;
  at: string;
}

export interface DropPickupResponse {
  pickup: VolunteerPickup;
}

export interface PickupDetailResponse {
  pickup: Pickup;
  events: PickupEvent[];
}

export interface PickupBrief {
  text: string;
  audioUrl?: string | null;
  cached: boolean;
}

export interface VolunteerClaimResponse {
  pickup: VolunteerPickup;
  brief: PickupBrief;
}

export interface UpdatePickupStatusRequest {
  actorId: string;
  role: "volunteer" | "shelter";
  status: "EnRoute" | "PickedUp" | "Delivered";
  code?: string;
}

export interface ImpactStats {
  mealsRescued: number;
  sheltersServed: number;
  pickupsCompleted: number;
  reroutes: number;
}

export interface ClaimConflictDetails {
  error: "ALREADY_CLAIMED" | "INVALID_STATUS" | string;
  winner: { volunteerId: string; name: string } | null;
  eta: string | null;
  status: PickupStatus;
  message?: string;
}

export type MediaFormat = "webm" | "mp4" | "wav" | "ogg";

export interface VoiceStartRequest {
  audioBase64?: string;
  mediaFormat?: MediaFormat;
  transcript?: string;
  catererId: string;
}

export interface VoiceStartResponse {
  jobId: string;
  status: "processing";
}

export interface ListingDraft {
  foodType: string;
  quantity: number;
  preparedAt: string;
  pickupBy: string;
  address: string;
  gateNote?: string;
  lat: number;
  lng: number;
  veg: boolean;
  sealed: boolean;
}

export interface VoiceProcessingJob {
  jobId: string;
  status: "processing";
  stage: "transcribing" | "drafting";
}

export interface VoiceReadyJob {
  jobId: string;
  status: "ready";
  transcript: string;
  draft: ListingDraft;
  confidence: Record<string, number>;
  lowConfidenceFields: string[];
  source: "voice";
}

export interface VoiceFailedJob {
  jobId: string;
  status: "failed";
  error: "TRANSCRIBE_FAILED" | "BEDROCK_FAILED" | "TIMEOUT";
  message: string;
}

export type VoiceJobResponse =
  | VoiceProcessingJob
  | VoiceReadyJob
  | VoiceFailedJob;

export interface SampleVoiceDraft {
  jobId: string;
  status: "ready";
  transcript: string;
  draft: ListingDraft;
  confidence: Record<string, number>;
  lowConfidenceFields: string[];
  source: "sample";
  tag: "Sample demo draft";
}

export interface ApiErrorBody {
  error: string;
  message?: string;
  remaining?: number;
  requested?: number;
  status?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface LastThaliApi {
  readonly mode: "mock" | "live";
  createListing(input: CreateListingRequest): Promise<Listing>;
  listListings(params?: {
    status?: ListingStatus;
    lat?: number;
    lng?: number;
  }): Promise<Listing[]>;
  claimListingStock(
    listingId: string,
    input: ShelterClaimRequest
  ): Promise<ShelterClaimResponse>;
  listPickups(params?: ListPickupsParams): Promise<Pickup[]>;
  claimPickup(
    pickupId: string,
    input: VolunteerClaimRequest
  ): Promise<VolunteerClaimResponse>;
  dropPickup(
    pickupId: string,
    input: DropPickupRequest
  ): Promise<DropPickupResponse>;
  getPickup(
    pickupId: string,
    params?: { shelterId?: string }
  ): Promise<PickupDetailResponse>;
  updatePickupStatus(
    pickupId: string,
    input: UpdatePickupStatusRequest
  ): Promise<Pickup>;
  getImpact(): Promise<ImpactStats>;
  startVoiceJob(input: VoiceStartRequest): Promise<VoiceStartResponse>;
  getVoiceJob(jobId: string): Promise<VoiceJobResponse>;
}
