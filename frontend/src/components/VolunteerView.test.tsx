// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DEMO_PROFILES } from "../profiles";
import type {
  LastThaliApi,
  Pickup,
  PickupDetailResponse,
  PickupEvent,
  VolunteerPickup,
} from "../types";
import { VolunteerView } from "./VolunteerView";

const PRIYA = DEMO_PROFILES.find((profile) => profile.id === "volunteer-priya")!;

function activePickup(): VolunteerPickup {
  return {
    id: "pickup-1",
    listingId: "listing-1",
    shelterId: "shelter-asha",
    shelterName: "Asha Night Shelter",
    quantity: 30,
    volunteerId: "volunteer-priya",
    volunteerName: "Priya",
    eta: "2026-12-18T17:35:00.000Z",
    status: "Assigned",
    version: 2,
    createdAt: "2026-12-18T17:10:00.000Z",
    updatedAt: "2026-12-18T17:10:00.000Z",
  };
}

function reopenedPickup(): VolunteerPickup {
  return {
    id: "pickup-1",
    listingId: "listing-1",
    shelterId: "shelter-asha",
    shelterName: "Asha Night Shelter",
    quantity: 30,
    status: "Reopened",
    version: 3,
    createdAt: "2026-12-18T17:10:00.000Z",
    updatedAt: "2026-12-18T17:10:00.000Z",
  };
}

const EVENTS: PickupEvent[] = [
  {
    pickupId: "pickup-1",
    sk: "2026-12-18T17:05:00.000Z#a",
    type: "SHELTER_CLAIMED",
    actor: "shelter-asha",
    message: "Asha Night Shelter reserved 30 meals.",
    at: "2026-12-18T17:05:00.000Z",
  },
  {
    pickupId: "pickup-1",
    sk: "2026-12-18T17:10:00.000Z#b",
    type: "VOLUNTEER_CLAIMED",
    actor: "volunteer-priya",
    message: "Priya claimed pickup.",
    at: "2026-12-18T17:10:00.000Z",
  },
];

function makeApi(overrides: Partial<LastThaliApi> = {}): LastThaliApi {
  return {
    mode: "mock",
    createListing: async () => {
      throw new Error("not used in this test");
    },
    listListings: async () => [],
    claimListingStock: async () => {
      throw new Error("not used in this test");
    },
    listPickups: async (params = {}) => {
      const pickup = state.dropped ? reopenedPickup() : activePickup();
      if (params.volunteerId) {
        return params.volunteerId === "volunteer-priya" ? [pickup] : [];
      }
      return [pickup] as Pickup[];
    },
    claimPickup: async () => {
      throw new Error("not used in this test");
    },
    dropPickup: vi.fn(async () => {
      state.dropped = true;
      return { pickup: reopenedPickup() };
    }),
    getPickup: vi.fn(
      async (): Promise<PickupDetailResponse> => ({
        pickup: state.dropped ? reopenedPickup() : activePickup(),
        events: EVENTS,
      })
    ),
    updatePickupStatus: async () => {
      throw new Error("not used in this test");
    },
    getImpact: async () => ({
      mealsRescued: 0,
      sheltersServed: 0,
      pickupsCompleted: 0,
      reroutes: 0,
    }),
    startVoiceJob: async () => {
      throw new Error("not used in this test");
    },
    getVoiceJob: async () => {
      throw new Error("not used in this test");
    },
    ...overrides,
  };
}

const state = { dropped: false };

describe("VolunteerView dropout and timeline UI (Ticket #6)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    state.dropped = false;
  });

  it("shows the Events timeline from GET /pickups/{id} and drops an active pickup", async () => {
    const api = makeApi();
    render(
      <VolunteerView
        api={api}
        profile={PRIYA}
        openListingCount={0}
        onImpactChanged={() => undefined}
      />
    );

    expect(await screen.findByText("Your active pickup")).toBeTruthy();
    expect(api.getPickup).toHaveBeenCalledWith("pickup-1", undefined);
    expect(await screen.findByText("Timeline")).toBeTruthy();
    expect(
      screen.getByText("Asha Night Shelter reserved 30 meals.")
    ).toBeTruthy();
    expect(screen.getByText("Priya claimed pickup.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Drop pickup" }));

    await waitFor(() => {
      expect(api.dropPickup).toHaveBeenCalledWith("pickup-1", {
        volunteerId: "volunteer-priya",
      });
    });
    expect(
      await screen.findByText(
        "Pickup dropped and reopened. The next volunteer will be nudged."
      )
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText("Your active pickup")).toBeNull();
    });
  });
});
