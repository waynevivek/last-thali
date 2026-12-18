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

export interface ApiErrorBody {
  error: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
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
}
