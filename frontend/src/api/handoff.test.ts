import { describe, expect, it } from "vitest";
import { createMockApi } from "./mock";
import type { StorageLike } from "../session";
import { ApiError, type CreateListingRequest, type ShelterPickup } from "../types";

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
const CODE = "0427";
const LISTING: CreateListingRequest = {
  catererId: "caterer-sharma",
  catererName: "Sharma Tent & Catering",
  foodType: "Veg wedding thalis",
  quantity: 80,
  preparedAt: "2026-12-18T16:30:00.000Z",
  pickupBy: "2026-12-18T18:45:00.000Z",
  address: "Royal Orchid Lawn, Gate 2, Rohini",
  lat: 28.7041,
  lng: 77.1025,
  sealed: true,
  veg: true,
  source: "manual",
};

async function seedAssigned(storage: StorageLike) {
  let seq = 0;
  const api = createMockApi({
    storage,
    now: () => NOW,
    newId: () => `handoff-${++seq}`,
    newCode: () => CODE,
  });
  const listing = await api.createListing(LISTING);
  const reservation = await api.claimListingStock(listing.id, {
    shelterId: "shelter-asha",
    shelterName: "Asha Night Shelter",
    quantity: 24,
  });
  const claim = await api.claimPickup(reservation.pickup.id, {
    volunteerId: "volunteer-priya",
    volunteerName: "Priya",
    eta: "2026-12-18T17:35:00.000Z",
  });
  return { api, pickup: claim.pickup };
}

describe("mock handoff and impact API (Issue #7)", () => {
  it("requires legal steps and the shelter code, then derives impact from saved data", async () => {
    const storage = memoryStorage();
    const { api, pickup } = await seedAssigned(storage);

    await expect(
      api.updatePickupStatus(pickup.id, {
        actorId: "volunteer-priya",
        role: "volunteer",
        status: "Delivered",
        code: CODE,
      })
    ).rejects.toMatchObject({ status: 409, code: "INVALID_TRANSITION" });

    const enRoute = await api.updatePickupStatus(pickup.id, {
      actorId: "volunteer-priya",
      role: "volunteer",
      status: "EnRoute",
    });
    expect(enRoute.status).toBe("EnRoute");
    expect("code" in enRoute).toBe(false);

    await api.updatePickupStatus(pickup.id, {
      actorId: "volunteer-priya",
      role: "volunteer",
      status: "PickedUp",
    });

    let wrongCode: ApiError | undefined;
    try {
      await api.updatePickupStatus(pickup.id, {
        actorId: "volunteer-priya",
        role: "volunteer",
        status: "Delivered",
        code: "9999",
      });
    } catch (err) {
      wrongCode = err as ApiError;
    }
    expect(wrongCode).toBeInstanceOf(ApiError);
    expect(wrongCode).toMatchObject({ status: 409, code: "INVALID_CODE", details: { status: "PickedUp" } });
    expect(JSON.stringify(wrongCode?.details)).not.toContain(CODE);
    expect((await api.getImpact()).mealsRescued).toBe(0);

    const delivered = await api.updatePickupStatus(pickup.id, {
      actorId: "volunteer-priya",
      role: "volunteer",
      status: "Delivered",
      code: CODE,
    });
    expect(delivered.status).toBe("Delivered");
    expect("code" in delivered).toBe(false);
    expect(JSON.stringify(delivered)).not.toContain(CODE);

    const reroute = {
      pickupId: pickup.id,
      sk: `${NOW}#reroute-1`,
      type: "DROPPED",
      actor: "volunteer-priya",
      message: "Pickup reopened.",
      at: NOW,
    };
    const storedEvents = JSON.parse(storage.getItem("last-thali:mock-events") ?? "[]");
    storage.setItem("last-thali:mock-events", JSON.stringify([...storedEvents, reroute, reroute]));

    expect(await api.getImpact()).toEqual({
      mealsRescued: 24,
      sheltersServed: 1,
      pickupsCompleted: 1,
      reroutes: 1,
    });
    const savedPickup = JSON.parse(storage.getItem("last-thali:mock-pickups") ?? "[]")[0] as ShelterPickup;
    expect(savedPickup.code).toBe(CODE);
  });
});
