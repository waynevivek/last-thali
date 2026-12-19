import {
  ApiError,
  type ApiErrorBody,
  type CreateListingRequest,
  type DropPickupRequest,
  type DropPickupResponse,
  type ImpactStats,
  type LastThaliApi,
  type ListPickupsParams,
  type Listing,
  type ListingStatus,
  type Pickup,
  type PickupDetailResponse,
  type ShelterClaimRequest,
  type ShelterClaimResponse,
  type VolunteerClaimRequest,
  type VolunteerClaimResponse,
  type UpdatePickupStatusRequest,
  type VoiceJobResponse,
  type VoiceStartRequest,
  type VoiceStartResponse,
} from "../types";

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as Partial<ApiErrorBody>;
    const code = body.error ?? "HTTP_ERROR";
    return new ApiError(
      res.status,
      code,
      body.message ?? code ?? `Request failed (${res.status}).`,
      body as Record<string, unknown>
    );
  } catch {
    return new ApiError(res.status, "HTTP_ERROR", `Request failed (${res.status}).`);
  }
}

export function createLiveApi(baseUrl: string): LastThaliApi {
  const normalizedBase = baseUrl.replace(/\/+$/, "");

  return {
    mode: "live",

    async createListing(input: CreateListingRequest): Promise<Listing> {
      const res = await fetch(`${normalizedBase}/listings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as Listing;
    },

    async listListings(params: {
      status?: ListingStatus;
      lat?: number;
      lng?: number;
    } = {}): Promise<Listing[]> {
      const query = new URLSearchParams();
      query.set("status", params.status ?? "open");
      if (typeof params.lat === "number" && Number.isFinite(params.lat)) {
        query.set("lat", String(params.lat));
      }
      if (typeof params.lng === "number" && Number.isFinite(params.lng)) {
        query.set("lng", String(params.lng));
      }
      const res = await fetch(`${normalizedBase}/listings?${query.toString()}`);
      if (!res.ok) throw await parseError(res);
      const data = (await res.json()) as { listings: Listing[] };
      return data.listings;
    },

    async claimListingStock(
      listingId: string,
      input: ShelterClaimRequest
    ): Promise<ShelterClaimResponse> {
      const res = await fetch(
        `${normalizedBase}/listings/${encodeURIComponent(listingId)}/claims`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        }
      );
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as ShelterClaimResponse;
    },

    async listPickups(params: ListPickupsParams = {}): Promise<Pickup[]> {
      const query = new URLSearchParams();
      if (params.listingId) query.set("listingId", params.listingId);
      if (params.shelterId) query.set("shelterId", params.shelterId);
      if (params.volunteerId) query.set("volunteerId", params.volunteerId);
      if (params.status) query.set("status", params.status);
      const suffix = query.toString() ? `?${query.toString()}` : "";
      const res = await fetch(`${normalizedBase}/pickups${suffix}`);
      if (!res.ok) throw await parseError(res);
      const data = (await res.json()) as { pickups: Pickup[] };
      return data.pickups;
    },

    async claimPickup(
      pickupId: string,
      input: VolunteerClaimRequest
    ): Promise<VolunteerClaimResponse> {
      const res = await fetch(
        `${normalizedBase}/pickups/${encodeURIComponent(pickupId)}/claim`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        }
      );
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as VolunteerClaimResponse;
    },

    async dropPickup(
      pickupId: string,
      input: DropPickupRequest
    ): Promise<DropPickupResponse> {
      const res = await fetch(
        `${normalizedBase}/pickups/${encodeURIComponent(pickupId)}/drop`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        }
      );
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as DropPickupResponse;
    },

    async getPickup(
      pickupId: string,
      params: { shelterId?: string } = {}
    ): Promise<PickupDetailResponse> {
      const query = new URLSearchParams();
      if (params.shelterId) query.set("shelterId", params.shelterId);
      const suffix = query.toString() ? `?${query.toString()}` : "";
      const res = await fetch(
        `${normalizedBase}/pickups/${encodeURIComponent(pickupId)}${suffix}`
      );
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as PickupDetailResponse;
    },

    async updatePickupStatus(
      pickupId: string,
      input: UpdatePickupStatusRequest
    ): Promise<Pickup> {
      const res = await fetch(
        `${normalizedBase}/pickups/${encodeURIComponent(pickupId)}/status`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        }
      );
      if (!res.ok) throw await parseError(res);
      const data = (await res.json()) as { pickup: Pickup };
      return data.pickup;
    },

    async getImpact(): Promise<ImpactStats> {
      const res = await fetch(`${normalizedBase}/impact`);
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as ImpactStats;
    },

    async startVoiceJob(input: VoiceStartRequest): Promise<VoiceStartResponse> {
      const res = await fetch(`${normalizedBase}/voice/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as VoiceStartResponse;
    },

    async getVoiceJob(jobId: string): Promise<VoiceJobResponse> {
      const res = await fetch(
        `${normalizedBase}/voice/${encodeURIComponent(jobId)}`
      );
      if (!res.ok) throw await parseError(res);
      return (await res.json()) as VoiceJobResponse;
    },
  };
}
