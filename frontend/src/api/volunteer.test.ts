import { describe, expect, it } from "vitest";
import { createMockApi } from "./mock";
import type { StorageLike } from "../session";
import {
  ApiError,
  type CreateListingRequest,
  type ShelterPickup,
  type VolunteerPickup,
} from "../types";

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

const NOW = "2026-12-18T17:10:00.000Z";
const ETA = "2026-12-18T17:35:00.000Z";
const CODE = "0427";

const LISTING: CreateListingRequest = {
  catererId: "caterer-sharma",
  catererName: "Sharma Tent & Catering",
  foodType: "Veg wedding thalis",
  quantity: 80,
  preparedAt: "2026-12-18T16:30:00.000Z",
  pickupBy: "2026-12-18T18:45:00.000Z",
  address: "Royal Orchid Lawn, Gate 2, Rohini",
  gateNote: "Ask for Ramesh at service gate",
  lat: 28.7041,
  lng: 77.1025,
  sealed: true,
  veg: true,
  source: "manual",
};

const PRIYA = {
  volunteerId: "volunteer-priya",
  volunteerName: "Priya",
  eta: ETA,
};

const ARJUN = {
  volunteerId: "volunteer-arjun",
  volunteerName: "Arjun",
  eta: "2026-12-18T17:45:00.000Z",
};

async function claimError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return err as ApiError;
  }
  throw new Error("Expected claim to fail");
}

async function seedPickup(storage: StorageLike) {
  let seq = 0;
  const api = createMockApi({
    storage,
    now: () => NOW,
    newId: () => `id-${++seq}`,
    newCode: () => CODE,
  });
  const listing = await api.createListing(LISTING);
  const claim = await api.claimListingStock(listing.id, {
    shelterId: "shelter-asha",
    shelterName: "Asha Night Shelter",
    quantity: 30,
  });
  return { api, listing, pickup: claim.pickup };
}

describe("frontend mock volunteer claims (Ticket #4)", () => {
  it("lets one volunteer win, strips code, and returns the cached template brief", async () => {
    const storage = memoryStorage();
    const { api, listing, pickup } = await seedPickup(storage);

    const res = await api.claimPickup(pickup.id, PRIYA);

    expect(res.pickup.status).toBe("Assigned");
    expect(res.pickup.volunteerId).toBe("volunteer-priya");
    expect(res.pickup.volunteerName).toBe("Priya");
    expect(res.pickup.eta).toBe(ETA);
    expect(res.pickup.version).toBe(2);
    expect("code" in res.pickup).toBe(false);
    expect("shelterId" in res.pickup).toBe(false);
    expect(JSON.stringify(res.pickup)).not.toContain(CODE);

    expect(res.brief.cached).toBe(true);
    expect(res.brief.audioUrl).toBeNull();
    expect(res.brief.text).toContain("30 sealed veg meals");
    expect(res.brief.text).toContain(listing.address);
    expect(res.brief.text).toContain("Ask for Ramesh");
    expect(res.brief.text).toContain("4-digit code");
    expect(JSON.stringify(res.brief)).not.toContain(CODE);

    // Owning shelter still reads its code; volunteer-scoped feeds never see it.
    const shelterList = await api.listPickups({ shelterId: "shelter-asha" });
    expect((shelterList[0] as ShelterPickup).code).toBe(CODE);

    const mine = await api.listPickups({ volunteerId: "volunteer-priya" });
    expect(mine).toHaveLength(1);
    expect(mine[0].status).toBe("Assigned");
    expect("code" in mine[0]).toBe(false);
    expect("shelterId" in mine[0]).toBe(false);

    const unscoped = await api.listPickups();
    expect(unscoped).toHaveLength(1);
    expect("code" in unscoped[0]).toBe(false);
    expect("shelterId" in unscoped[0]).toBe(false);
    expect(JSON.stringify(unscoped)).not.toContain(CODE);
  });

  it("returns 409 ALREADY_CLAIMED with winner name and ETA to losers", async () => {
    const storage = memoryStorage();
    const { api, pickup } = await seedPickup(storage);

    await api.claimPickup(pickup.id, PRIYA);
    const err = await claimError(api.claimPickup(pickup.id, ARJUN));

    expect(err.status).toBe(409);
    expect(err.code).toBe("ALREADY_CLAIMED");
    expect(err.details).toMatchObject({
      winner: { volunteerId: "volunteer-priya", name: "Priya" },
      eta: ETA,
      status: "Assigned",
    });
    expect(err.message).toMatch(/Too late: Priya/);
    expect(JSON.stringify(err.details)).not.toContain(CODE);
  });

  it("produces exactly one winner under concurrent claims", async () => {
    const storage = memoryStorage();
    const { api, pickup } = await seedPickup(storage);

    const results = await Promise.allSettled([
      api.claimPickup(pickup.id, PRIYA),
      api.claimPickup(pickup.id, ARJUN),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const winner = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof api.claimPickup>>>).value;
    const loser = (rejected[0] as PromiseRejectedResult).reason as ApiError;
    expect(loser).toBeInstanceOf(ApiError);
    expect(loser.status).toBe(409);
    expect(loser.code).toBe("ALREADY_CLAIMED");
    expect((loser.details as { winner: { name: string } }).winner.name).toBe(
      winner.pickup.volunteerName
    );

    const stored = await api.listPickups();
    expect(stored[0].version).toBe(2);
    expect(stored[0].status).toBe("Assigned");
    expect("code" in stored[0]).toBe(false);
  });

  it("returns 409 INVALID_STATUS, validates payloads, and 404s unknown pickups", async () => {
    const storage = memoryStorage();
    const { api, pickup } = await seedPickup(storage);

    // Force the pickup into an expired state in storage.
    const stored = JSON.parse(storage.getItem("last-thali:mock-pickups") ?? "[]") as ShelterPickup[];
    stored[0].status = "Expired";
    storage.setItem("last-thali:mock-pickups", JSON.stringify(stored));

    const expired = await claimError(api.claimPickup(pickup.id, PRIYA));
    expect(expired.status).toBe(409);
    expect(expired.code).toBe("INVALID_STATUS");
    expect(expired.details).toMatchObject({
      winner: null,
      eta: null,
      status: "Expired",
    });

    const badEta = await claimError(
      api.claimPickup(pickup.id, { ...PRIYA, eta: "tomorrow" })
    );
    expect(badEta.status).toBe(400);
    expect(badEta.code).toBe("VALIDATION_ERROR");

    const missingName = await claimError(
      api.claimPickup(pickup.id, { ...PRIYA, volunteerName: " " })
    );
    expect(missingName.status).toBe(400);

    const missing = await claimError(api.claimPickup("nope", PRIYA));
    expect(missing.status).toBe(404);
  });

  it("restores an active claimed pickup per volunteer after refresh", async () => {
    const storage = memoryStorage();
    const { api, pickup } = await seedPickup(storage);

    await api.claimPickup(pickup.id, PRIYA);

    // Fresh client instance simulates a tab refresh reading localStorage.
    const refreshed = createMockApi({ storage, now: () => NOW });
    const mine = (await refreshed.listPickups({
      volunteerId: "volunteer-priya",
    })) as VolunteerPickup[];
    expect(mine).toHaveLength(1);
    expect(mine[0].id).toBe(pickup.id);
    expect(mine[0].status).toBe("Assigned");
    expect("code" in mine[0]).toBe(false);
  });
});
