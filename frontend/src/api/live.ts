import {
  ApiError,
  type ApiErrorBody,
  type CreateListingRequest,
  type LastThaliApi,
  type Listing,
  type ListingStatus,
} from "../types";

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as Partial<ApiErrorBody>;
    return new ApiError(
      res.status,
      body.error ?? "HTTP_ERROR",
      body.message ?? `Request failed (${res.status}).`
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
  };
}
