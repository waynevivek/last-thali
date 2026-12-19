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

const LISTING: CreateListingRequest = {
  catererId: "caterer-sharma",
  catererName: "Sharma Tent & Catering",
  foodType: "Veg wedding thalis",
  quantity: 80,
  preparedAt: "2026-12-18T16:30:00.000Z",
  pickupBy: "2026-12-18T18:45:00.000Z",
  address: "Royal Orchid Lawn, Gate 2, Rohini",
  gateNote: "Service gate near parking",
  lat: 28.7041,
  lng: 77.1025,
  sealed: true,
  veg: true,
  source: "manual",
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

describe("frontend mock shelter claims (Ticket #3)", () => {
  it("reserves stock, returns a 4-digit code, and restores the pickup after refresh", async () => {
    const storage = memoryStorage();
    let seq = 0;
    const api = createMockApi({
      storage,
      now: () => NOW,
      newId: () => `id-${++seq}`,
      newCode: () => "0427",
    });

    const listing = await api.createListing(LISTING);

    const claim = await api.claimListingStock(listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 50,
    });

    expect(claim.listing).toEqual({ id: listing.id, remaining: 30, status: "open" });
    expect(claim.pickup.code).toBe("0427");
    expect(claim.pickup.status).toBe("ShelterClaimed");
    expect(claim.pickup.shelterId).toBe("shelter-asha");
    expect(claim.pickup.quantity).toBe(50);

    const feed = await api.listListings({ status: "open" });
    expect(feed[0].remaining).toBe(30);

    // A fresh instance simulates a tab refresh reading from storage.
    const refreshed = createMockApi({ storage, now: () => NOW });
    const mine = await refreshed.listPickups({ shelterId: "shelter-asha" });
    expect(mine).toHaveLength(1);
    expect((mine[0] as ShelterPickup).code).toBe("0427");
  });

  it("throws 409 INSUFFICIENT_STOCK with remaining/requested and leaves stock unchanged", async () => {
    const storage = memoryStorage();
    let seq = 0;
    const api = createMockApi({
      storage,
      now: () => NOW,
      newId: () => `id-${++seq}`,
      newCode: () => "1111",
    });
    const listing = await api.createListing(LISTING);

    await api.claimListingStock(listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 60,
    });

    const err = await claimError(
      api.claimListingStock(listing.id, {
        shelterId: "shelter-roti",
        shelterName: "Roti Bank Delhi",
        quantity: 30,
      })
    );

    expect(err.status).toBe(409);
    expect(err.code).toBe("INSUFFICIENT_STOCK");
    expect(err.details).toMatchObject({
      remaining: 20,
      requested: 30,
      status: "open",
    });

    const feed = await api.listListings({ status: "open" });
    expect(feed[0].remaining).toBe(20);
    expect(await api.listPickups()).toHaveLength(1);
  });

  it("closes the listing at zero and returns 409 LISTING_EXPIRED after cutoff", async () => {
    const storage = memoryStorage();
    let seq = 0;
    let clock = NOW;
    const api = createMockApi({
      storage,
      now: () => clock,
      newId: () => `id-${++seq}`,
      newCode: () => "7777",
    });

    const exhausted = await api.createListing({ ...LISTING, quantity: 25 });
    const done = await api.claimListingStock(exhausted.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 25,
    });
    expect(done.listing).toEqual({
      id: exhausted.id,
      remaining: 0,
      status: "claimed",
    });
    expect(await api.listListings({ status: "open" })).toHaveLength(0);

    const again = await claimError(
      api.claimListingStock(exhausted.id, {
        shelterId: "shelter-roti",
        shelterName: "Roti Bank Delhi",
        quantity: 1,
      })
    );
    expect(again.status).toBe(409);
    expect(again.code).toBe("LISTING_EXPIRED");

    const late = await api.createListing(LISTING);
    clock = "2026-12-18T18:45:00.000Z";
    const expired = await claimError(
      api.claimListingStock(late.id, {
        shelterId: "shelter-asha",
        shelterName: "Asha Night Shelter",
        quantity: 5,
      })
    );
    expect(expired.status).toBe(409);
    expect(expired.code).toBe("LISTING_EXPIRED");
    expect(expired.details).toMatchObject({
      remaining: 80,
      requested: 5,
      status: "open",
    });
  });

  it("never leaks code outside the owning shelter scope", async () => {
    const storage = memoryStorage();
    let seq = 0;
    let code = 0;
    const api = createMockApi({
      storage,
      now: () => NOW,
      newId: () => `id-${++seq}`,
      newCode: () => ["1357", "2468"][code++ % 2],
    });
    const listing = await api.createListing(LISTING);

    await api.claimListingStock(listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 30,
    });
    await api.claimListingStock(listing.id, {
      shelterId: "shelter-roti",
      shelterName: "Roti Bank Delhi",
      quantity: 20,
    });

    const asha = await api.listPickups({ shelterId: "shelter-asha" });
    expect(asha).toHaveLength(1);
    expect((asha[0] as ShelterPickup).shelterId).toBe("shelter-asha");
    expect((asha[0] as ShelterPickup).code).toBe("1357");

    // Different shelter scope cannot see Asha's reservation or code.
    const outsider = await api.listPickups({ shelterId: "shelter-basera" });
    expect(outsider).toHaveLength(0);

    // Unscoped (volunteer-facing) responses omit every code.
    const unscoped = await api.listPickups();
    expect(unscoped).toHaveLength(2);
    for (const pickup of unscoped) {
      expect("code" in pickup).toBe(false);
      expect("shelterId" in pickup).toBe(false);
    }

    // Listing/status filters still work.
    const byListing = await api.listPickups({
      listingId: listing.id,
      shelterId: "shelter-roti",
      status: "ShelterClaimed",
    });
    expect(byListing).toHaveLength(1);
    expect(byListing[0].shelterName).toBe("Roti Bank Delhi");
  });
});
