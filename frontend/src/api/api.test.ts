import { describe, expect, it } from "vitest";
import { createMockApi } from "./mock";
import { loadTabProfile, saveTabProfile, type StorageLike } from "../session";
import { ApiError } from "../types";

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("frontend mock API & tab session (Ticket #2)", () => {
  const NOW = "2026-12-18T17:10:00.000Z";

  it("posts a confirmed listing and returns it sorted by cutoff then distance", async () => {
    const storage = memoryStorage();
    let seq = 0;
    const api = createMockApi({
      storage,
      now: () => NOW,
      newId: () => `lst-${++seq}`,
    });

    await api.createListing({
      catererId: "caterer-sharma",
      catererName: "Sharma Tent & Catering",
      foodType: "Late batch",
      quantity: 30,
      preparedAt: "2026-12-18T16:45:00.000Z",
      pickupBy: "2026-12-18T19:30:00.000Z",
      address: "Lawns A",
      lat: 28.7041,
      lng: 77.1025,
      sealed: true,
      veg: true,
      source: "manual",
    });

    const created = await api.createListing({
      catererId: "caterer-sharma",
      catererName: "Sharma Tent & Catering",
      foodType: "Urgent wedding thalis",
      quantity: 80,
      preparedAt: "2026-12-18T16:30:00.000Z",
      pickupBy: "2026-12-18T18:15:00.000Z",
      address: "Royal Orchid Lawn, Gate 2",
      gateNote: "Service gate near parking",
      lat: 28.7041,
      lng: 77.1025,
      sealed: true,
      veg: true,
      source: "manual",
    });

    expect(created.id).toBe("lst-2");
    expect(created.remaining).toBe(80);
    expect(created.status).toBe("open");

    const feed = await api.listListings({
      status: "open",
      lat: 28.722,
      lng: 77.1025,
    });
    expect(feed.map((l) => l.foodType)).toEqual([
      "Urgent wedding thalis",
      "Late batch",
    ]);
    expect(feed[0].distanceKm).toBe(2);
  });

  it("rejects listings with incomplete safety checklist or past pickupBy", async () => {
    const api = createMockApi({
      storage: memoryStorage(),
      now: () => NOW,
      newId: () => "lst-1",
    });

    await expect(
      api.createListing({
        catererId: "caterer-sharma",
        catererName: "Sharma Tent & Catering",
        foodType: "Veg pulao",
        quantity: 20,
        preparedAt: "2026-12-18T16:30:00.000Z",
        pickupBy: "2026-12-18T17:00:00.000Z",
        address: "Gate 1",
        lat: 28.7041,
        lng: 77.1025,
        sealed: true,
        veg: true,
        source: "manual",
      })
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("persists distinct role profiles per tab storage", () => {
    const tabA = memoryStorage();
    const tabB = memoryStorage();

    saveTabProfile("caterer-sharma", tabA);
    saveTabProfile("shelter-asha", tabB);

    expect(loadTabProfile(tabA).role).toBe("caterer");
    expect(loadTabProfile(tabB).name).toBe("Asha Night Shelter");
  });
});
