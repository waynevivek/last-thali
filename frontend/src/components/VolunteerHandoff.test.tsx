// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMockApi } from "../api/mock";
import { DEMO_PROFILES } from "../profiles";
import type { StorageLike } from "../session";
import { VolunteerView } from "./VolunteerView";

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe("VolunteerView handoff controls (Issue #7)", () => {
  afterEach(() => cleanup());

  it("walks through trip, pickup, and code-confirmed delivery with inline code errors", async () => {
    const storage = memoryStorage();
    let seq = 0;
    const api = createMockApi({
      storage,
      now: () => "2026-12-18T17:10:00.000Z",
      newId: () => `ui-${++seq}`,
      newCode: () => "0427",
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
    await api.claimListingStock(listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 12,
    });
    const onImpactChanged = vi.fn();

    render(
      <VolunteerView
        api={api}
        profile={DEMO_PROFILES.find((profile) => profile.id === "volunteer-priya")!}
        openListingCount={0}
        onImpactChanged={onImpactChanged}
      />
    );

    fireEvent.click(await screen.findByRole("button", { name: "Claim pickup" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start trip" }));
    await screen.findByRole("button", { name: "Picked up" });
    fireEvent.click(screen.getByRole("button", { name: "Picked up" }));

    const codeInput = await screen.findByRole("textbox", { name: "4-digit delivery code" });
    fireEvent.change(codeInput, { target: { value: "9999" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm delivered" }));
    expect((await screen.findByRole("alert")).textContent).toContain("INVALID_CODE");

    fireEvent.change(codeInput, { target: { value: "0427" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm delivered" }));
    expect(await screen.findByText(/Delivery confirmed/)).toBeTruthy();
    expect(onImpactChanged).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "4-digit delivery code" })).toBeNull());
    expect(screen.queryByText("0427")).toBeNull();
  });
});
