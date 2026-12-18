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

async function expectApiError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return err as ApiError;
  }
  throw new Error("Expected API call to fail");
}

async function seedPickup(storage: StorageLike) {
  let seq = 0;
  const api = createMockApi({
    storage,
    now: () => NOW,
    newId: () => `id-${String(++seq).padStart(3, "0")}`,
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

describe("frontend mock dropout re-route and timeline (Ticket #6)", () => {
  it("drops by owner, clears volunteer fields, logs DROPPED, and lets a second volunteer re-claim", async () => {
    const storage = memoryStorage();
    const { api, pickup } = await seedPickup(storage);
    await api.claimPickup(pickup.id, PRIYA);

    const dropped = await api.dropPickup(pickup.id, {
      volunteerId: PRIYA.volunteerId,
      reason: "Flat tyre",
    });

    expect(dropped.pickup.status).toBe("Reopened");
    expect(dropped.pickup.version).toBe(3);
    expect("volunteerId" in dropped.pickup).toBe(false);
    expect("volunteerName" in dropped.pickup).toBe(false);
    expect("eta" in dropped.pickup).toBe(false);
    expect("code" in dropped.pickup).toBe(false);
    expect(JSON.stringify(dropped)).not.toContain(CODE);

    const stored = JSON.parse(
      storage.getItem("last-thali:mock-pickups") ?? "[]"
    ) as ShelterPickup[];
    expect("volunteerId" in stored[0]).toBe(false);
    expect("volunteerName" in stored[0]).toBe(false);
    expect("eta" in stored[0]).toBe(false);

    const detail = await api.getPickup(pickup.id);
    expect(detail.pickup.status).toBe("Reopened");
    expect("code" in detail.pickup).toBe(false);
    expect(JSON.stringify(detail)).not.toContain(CODE);
    expect(detail.events.map((event) => event.type)).toEqual([
      "SHELTER_CLAIMED",
      "VOLUNTEER_CLAIMED",
      "DROPPED",
    ]);
    expect(detail.events[2].actor).toBe(PRIYA.volunteerId);
    expect(detail.events[2].message).toContain("Flat tyre");

    const shelterDetail = await api.getPickup(pickup.id, {
      shelterId: "shelter-asha",
    });
    expect((shelterDetail.pickup as ShelterPickup).code).toBe(CODE);
    const otherShelterDetail = await api.getPickup(pickup.id, {
      shelterId: "shelter-roti",
    });
    expect("code" in otherShelterDetail.pickup).toBe(false);

    const secondClaim = await api.claimPickup(pickup.id, ARJUN);
    expect(secondClaim.pickup.status).toBe("Assigned");
    expect(secondClaim.pickup.volunteerId).toBe(ARJUN.volunteerId);
    expect(secondClaim.pickup.version).toBe(4);
    expect("code" in secondClaim.pickup).toBe(false);
    expect(JSON.stringify(secondClaim)).not.toContain(CODE);

    const finalDetail = await api.getPickup(pickup.id);
    expect(finalDetail.events.map((event) => event.type)).toEqual([
      "SHELTER_CLAIMED",
      "VOLUNTEER_CLAIMED",
      "DROPPED",
      "VOLUNTEER_CLAIMED",
    ]);
  });

  it("allows drop from EnRoute and rejects non-owner / invalid states", async () => {
    const storage = memoryStorage();
    const { api, pickup } = await seedPickup(storage);

    const unownedErr = await expectApiError(
      api.dropPickup(pickup.id, { volunteerId: PRIYA.volunteerId })
    );
    expect(unownedErr.status).toBe(409);
    expect(unownedErr.code).toBe("INVALID_STATUS");
    expect(unownedErr.details).toMatchObject({ status: "ShelterClaimed" });

    await api.claimPickup(pickup.id, PRIYA);
    const notOwnerErr = await expectApiError(
      api.dropPickup(pickup.id, { volunteerId: ARJUN.volunteerId })
    );
    expect(notOwnerErr.status).toBe(409);
    expect(notOwnerErr.code).toBe("NOT_OWNER");
    expect(notOwnerErr.details).toMatchObject({ status: "Assigned" });

    const badPayload = await expectApiError(
      api.dropPickup(pickup.id, { volunteerId: " " })
    );
    expect(badPayload.status).toBe(400);

    const missing = await expectApiError(
      api.dropPickup("nope", { volunteerId: PRIYA.volunteerId })
    );
    expect(missing.status).toBe(404);

    const stored = JSON.parse(
      storage.getItem("last-thali:mock-pickups") ?? "[]"
    ) as ShelterPickup[];
    stored[0].status = "EnRoute";
    storage.setItem("last-thali:mock-pickups", JSON.stringify(stored));

    const dropped = await api.dropPickup(pickup.id, {
      volunteerId: PRIYA.volunteerId,
    });
    expect(dropped.pickup.status).toBe("Reopened");
  });

  it("returns timeline events and 404 for unknown pickups", async () => {
    const storage = memoryStorage();
    const { api, pickup } = await seedPickup(storage);

    const missing = await expectApiError(api.getPickup("unknown"));
    expect(missing.status).toBe(404);

    const detail = await api.getPickup(pickup.id);
    expect(detail.events).toHaveLength(1);
    expect(detail.events[0].type).toBe("SHELTER_CLAIMED");
    expect("code" in detail.pickup).toBe(false);
    const mine = (await api.listPickups({
      volunteerId: "volunteer-nobody",
    })) as VolunteerPickup[];
    expect(mine).toHaveLength(0);
  });
});
