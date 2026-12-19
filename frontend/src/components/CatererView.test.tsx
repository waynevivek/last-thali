// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEMO_PROFILES } from "../profiles";
import type { LastThaliApi, VoiceJobResponse } from "../types";
import { CatererView } from "./CatererView";

vi.mock("../voice/useVoiceRecorder", () => ({
  useVoiceRecorder: (options: {
    onComplete: (recording: {
      base64: string;
      mediaFormat: "webm";
      mimeType: string;
      durationMs: number;
    }) => void;
  }) => ({
    status: "idle",
    error: null,
    remainingSeconds: 15,
    start: async () => {
      options.onComplete({
        base64: "b3BhcXVlLWF1ZGlv",
        mediaFormat: "webm",
        mimeType: "audio/webm",
        durationMs: 15_000,
      });
    },
    stop: vi.fn(),
    cancel: vi.fn(),
  }),
}));

function makeApi(): LastThaliApi {
  return {
    mode: "mock",
    createListing: async () => {
      throw new Error("not used in this test");
    },
    listListings: async () => [],
    claimListingStock: async () => {
      throw new Error("not used in this test");
    },
    listPickups: async () => [],
    claimPickup: async () => {
      throw new Error("not used in this test");
    },
    dropPickup: async () => {
      throw new Error("not used in this test");
    },
    getPickup: async () => {
      throw new Error("not used in this test");
    },
    updatePickupStatus: async () => {
      throw new Error("not used in this test");
    },
    getImpact: async () => ({
      mealsRescued: 0,
      sheltersServed: 0,
      pickupsCompleted: 0,
      reroutes: 0,
    }),
    startVoiceJob: vi.fn(async () => ({
      jobId: "job-1",
      status: "processing" as const,
    })),
    getVoiceJob: vi.fn(
      async (): Promise<VoiceJobResponse> => ({
        jobId: "job-1",
        status: "processing",
        stage: "transcribing",
      })
    ),
  };
}

describe("CatererView voice fallback UI (Ticket #8)", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("shows sample note at 20s, tags it Sample demo draft, keeps checklist gating, and times out at 35s", async () => {
    vi.useFakeTimers();
    const api = makeApi();
    render(
      <CatererView
        api={api}
        profile={DEMO_PROFILES[0]}
        onCreated={vi.fn()}
      />
    );

    expect(
      screen.queryByRole("button", { name: "Use sample note" })
    ).toBeNull();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /Record 15s voice note/i })
      );
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText("Uploading")).toBeTruthy();
    expect(screen.getByText("Transcribing")).toBeTruthy();
    expect(screen.getByText("Drafting")).toBeTruthy();
    expect(vi.mocked(api.startVoiceJob)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.startVoiceJob)).toHaveBeenCalledWith({
      audioBase64: "b3BhcXVlLWF1ZGlv",
      mediaFormat: "webm",
      catererId: "caterer-sharma",
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(19_000);
    });
    expect(
      screen.queryByRole("button", { name: "Use sample note" })
    ).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const sampleButton = screen.getByRole("button", {
      name: "Use sample note",
    });
    const callsAt20s = vi.mocked(api.getVoiceJob).mock.calls.length;

    fireEvent.click(sampleButton);
    expect(screen.getAllByText("Sample demo draft").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/edit any field and complete the human safety/i)
    ).toBeTruthy();

    // Sample draft is editable but still gated by the human safety checklist.
    const gateInput = screen.getByLabelText(
      /Gate \/ landmark note/i
    ) as HTMLInputElement;
    fireEvent.change(gateInput, { target: { value: "Gate 3, ask for Ramesh" } });
    expect(gateInput.value).toBe("Gate 3, ask for Ramesh");
    const postButton = screen.getByRole("button", {
      name: /Confirm & post listing/i,
    }) as HTMLButtonElement;
    expect(postButton.disabled).toBe(true);

    // Polling keeps running after choosing the sample with the live job.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(vi.mocked(api.getVoiceJob).mock.calls.length).toBeGreaterThan(
      callsAt20s
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(13_000);
    });
    expect(screen.getByText(/timed out after 35s/i)).toBeTruthy();
    const callsAtTimeout = vi.mocked(api.getVoiceJob).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(vi.mocked(api.getVoiceJob).mock.calls.length).toBe(callsAtTimeout);

    // Typed/manual fallback is one tap away at all times.
    fireEvent.click(screen.getByRole("tab", { name: "Type manually" }));
    expect(screen.queryByText(/timed out after 35s/i)).toBeNull();
    expect(screen.getByLabelText(/Food description/i)).toBeTruthy();
  });
});
