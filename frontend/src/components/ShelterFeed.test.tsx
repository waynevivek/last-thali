// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMockApi } from "../api/mock";
import { DEMO_PROFILES } from "../profiles";
import type { StorageLike } from "../session";
import { ShelterFeed } from "./ShelterFeed";

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("ShelterFeed handoff status (Issue #7)", () => {
  afterEach(() => cleanup());

  it("waits for the first reservations response before showing the empty state", async () => {
    const api = createMockApi({ storage: memoryStorage() });
    let resolvePickups!: (items: Awaited<ReturnType<typeof api.listPickups>>) => void;
    api.listPickups = () =>
      new Promise((resolve) => {
        resolvePickups = resolve;
      });
    render(
      <ShelterFeed
        api={api}
        profile={DEMO_PROFILES.find((profile) => profile.id === "shelter-asha")!}
        listings={[]}
        loading={false}
        error={null}
        onRefresh={() => undefined}
        onClaimed={() => undefined}
      />
    );

    expect(screen.queryByText(/No reservations yet/i)).toBeNull();
    resolvePickups([]);
    expect(await screen.findByText(/No reservations yet/i)).toBeTruthy();
  });

  it("shows the owning shelter’s code and refreshes the live pickup status", async () => {
    let codeIndex = 0;
    let idIndex = 0;
    const api = createMockApi({
      storage: memoryStorage(),
      now: () => "2026-12-18T17:10:00.000Z",
      newId: () => `shelter-${++idIndex}`,
      newCode: () => (++codeIndex === 1 ? "0427" : "9999"),
    });
    const listing = await api.createListing({
      catererId: "caterer-sharma",
      catererName: "Sharma Tent & Catering",
      foodType: "Veg wedding thalis",
      quantity: 30,
      preparedAt: "2026-12-18T16:30:00.000Z",
      pickupBy: "2026-12-18T18:45:00.000Z",
      address: "Royal Orchid Lawn, Rohini",
      lat: 28.7041,
      lng: 77.1025,
      sealed: true,
      veg: true,
      source: "manual",
    });
    const asha = await api.claimListingStock(listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 12,
    });
    await api.claimListingStock(listing.id, {
      shelterId: "shelter-roti",
      shelterName: "Roti Bank Delhi",
      quantity: 9,
    });

    render(
      <ShelterFeed
        api={api}
        profile={DEMO_PROFILES.find((profile) => profile.id === "shelter-asha")!}
        listings={[]}
        loading={false}
        error={null}
        onRefresh={() => undefined}
        onClaimed={() => undefined}
      />
    );

    expect(await screen.findByText("0427")).toBeTruthy();
    expect(screen.queryByText("9999")).toBeNull();
    expect(screen.getByText("ShelterClaimed")).toBeTruthy();

    await api.claimPickup(asha.pickup.id, {
      volunteerId: "volunteer-priya",
      volunteerName: "Priya",
      eta: "2026-12-18T17:35:00.000Z",
    });
    await api.updatePickupStatus(asha.pickup.id, {
      actorId: "volunteer-priya",
      role: "volunteer",
      status: "EnRoute",
    });
    const storageEvent = new Event("storage");
    Object.defineProperty(storageEvent, "key", { value: "last-thali:mock-pickups" });
    fireEvent(window, storageEvent);

    expect(await screen.findByText("EnRoute")).toBeTruthy();
    expect(screen.getByText("0427")).toBeTruthy();
  });
});
