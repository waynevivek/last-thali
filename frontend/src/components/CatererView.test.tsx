// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
    sessionStorage.clear();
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

  it("makes live browser speech the primary voice action and demotes the Transcribe recorder", async () => {
    const api = makeApi();
    vi.mocked(api.startVoiceJob).mockResolvedValueOnce({
      jobId: "job-live",
      status: "processing",
    });
    vi.mocked(api.getVoiceJob).mockResolvedValueOnce({
      jobId: "job-live",
      status: "ready",
      transcript: "80 veg thali pickup by 7 pm at Gate 2",
      draft: {
        foodType: "Veg thali",
        quantity: 80,
        preparedAt: "2026-12-18T16:30:00.000Z",
        pickupBy: "2026-12-18T18:45:00.000Z",
        address: "Gate 2",
        gateNote: "Ask for Ramesh",
        lat: 28.7041,
        lng: 77.1025,
        veg: true,
        sealed: true,
      },
      confidence: { foodType: 0.9, quantity: 0.9 },
      lowConfidenceFields: [],
      source: "voice",
    });

    const recognitions: FakeSpeechRecognition[] = [];
    class FakeSpeechRecognition {
      lang = "";
      interimResults = false;
      onresult:
        | ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void)
        | null = null;
      onerror: (() => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        recognitions.push(this);
      }
      stop() {}
    }
    const speechWindow = window as unknown as {
      SpeechRecognition?: new () => FakeSpeechRecognition;
      webkitSpeechRecognition?: new () => FakeSpeechRecognition;
    };
    const originalSpeech = speechWindow.SpeechRecognition;
    const originalWebkit = speechWindow.webkitSpeechRecognition;
    speechWindow.SpeechRecognition = FakeSpeechRecognition;
    delete speechWindow.webkitSpeechRecognition;

    try {
      render(
        <CatererView
          api={api}
          profile={DEMO_PROFILES[0]}
          onCreated={vi.fn()}
        />
      );

      const liveButton = screen.getByRole("button", {
        name: /Speak live \(Hinglish\)/i,
      });
      expect(liveButton.className).toContain("btn-primary");
      expect(
        screen.getByText(
          "Requires AWS Transcribe — blocked on Starter accounts"
        )
      ).toBeTruthy();
      const recordButton = screen.getByRole("button", {
        name: /Record 15s voice note/i,
      });
      expect(recordButton.className).toContain("btn-secondary");

      fireEvent.click(liveButton);
      expect(recognitions[0]?.lang).toBe("hi-IN");

      await act(async () => {
        recognitions[0]?.onresult?.({
          results: [[{ transcript: "80 veg thali pickup by 7 pm at Gate 2" }]],
        });
        await Promise.resolve();
      });

      expect(api.startVoiceJob).toHaveBeenCalledWith({
        transcript: "80 veg thali pickup by 7 pm at Gate 2",
        catererId: "caterer-sharma",
      });
      expect(api.startVoiceJob).not.toHaveBeenCalledWith(
        expect.objectContaining({ audioBase64: expect.any(String) })
      );
      await waitFor(() =>
        expect(
          screen.getByText("80 veg thali pickup by 7 pm at Gate 2")
        ).toBeTruthy()
      );
    } finally {
      if (originalSpeech) speechWindow.SpeechRecognition = originalSpeech;
      else delete speechWindow.SpeechRecognition;
      if (originalWebkit) speechWindow.webkitSpeechRecognition = originalWebkit;
      else delete speechWindow.webkitSpeechRecognition;
    }
  });

  it("persists and restores caterer fields, safety checks, and listing source by profile", async () => {
    const profile = DEMO_PROFILES[0];
    const key = `last-thali:caterer-draft:${profile.id}`;
    const api = makeApi();
    const first = render(
      <CatererView api={api} profile={profile} onCreated={vi.fn()} />
    );
    fireEvent.click(screen.getByRole("tab", { name: "Type manually" }));
    fireEvent.change(screen.getByLabelText(/Food description/i), {
      target: { value: "Fresh dal thalis" },
    });
    fireEvent.change(screen.getByLabelText(/Meals available/i), {
      target: { value: "42" },
    });
    fireEvent.click(screen.getByLabelText(/sealed containers/i));
    fireEvent.click(screen.getByLabelText(/vegetarian food confirmed/i));

    const stored = JSON.parse(sessionStorage.getItem(key) ?? "null");
    expect(stored.fields.foodType).toBe("Fresh dal thalis");
    expect(stored.fields.quantity).toBe("42");
    expect(stored.checklist).toEqual({ sealed: true, veg: true });
    expect(stored.listingSource).toBe("manual");

    first.unmount();
    render(<CatererView api={api} profile={profile} onCreated={vi.fn()} />);
    expect(screen.getByText("Restored draft")).toBeTruthy();
    expect((screen.getByLabelText(/Food description/i) as HTMLInputElement).value).toBe(
      "Fresh dal thalis"
    );
    expect((screen.getByLabelText(/Meals available/i) as HTMLInputElement).value).toBe(
      "42"
    );
    expect((screen.getByLabelText(/sealed containers/i) as HTMLInputElement).checked).toBe(
      true
    );
    expect((screen.getByLabelText(/vegetarian food confirmed/i) as HTMLInputElement).checked).toBe(
      true
    );
  });

  it("blocks synchronous duplicate listing submissions", async () => {
    const api = makeApi();
    api.createListing = vi.fn(async (request) => ({
      id: "listing-created",
      ...request,
      remaining: request.quantity,
      status: "open",
      createdAt: new Date().toISOString(),
    }));
    const profile = DEMO_PROFILES[0];
    const { container } = render(
      <CatererView api={api} profile={profile} onCreated={vi.fn()} />
    );
    fireEvent.click(screen.getByLabelText(/sealed containers/i));
    fireEvent.click(screen.getByLabelText(/vegetarian food confirmed/i));
    const form = container.querySelector("form");
    expect(form).toBeTruthy();
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(api.createListing).toHaveBeenCalledTimes(1));
  });
});
