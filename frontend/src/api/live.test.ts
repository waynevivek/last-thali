import { afterEach, describe, expect, it, vi } from "vitest";
import { createLiveApi } from "./live";
import { ApiError } from "../types";

function response(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("live handoff and impact API (Issue #7)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("posts volunteer status updates and reads persisted impact totals", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(200, {
        pickup: { id: "pickup-1", status: "EnRoute" },
      }))
      .mockResolvedValueOnce(response(200, {
        mealsRescued: 24,
        sheltersServed: 1,
        pickupsCompleted: 1,
        reroutes: 2,
      }));
    vi.stubGlobal("fetch", fetchMock);
    const api = createLiveApi("https://api.last-thali.example/");

    const pickup = await api.updatePickupStatus("pickup/1", {
      actorId: "volunteer-priya",
      role: "volunteer",
      status: "EnRoute",
    });
    const impact = await api.getImpact();

    expect(pickup.status).toBe("EnRoute");
    expect(impact).toEqual({
      mealsRescued: 24,
      sheltersServed: 1,
      pickupsCompleted: 1,
      reroutes: 2,
    });
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.last-thali.example/pickups/pickup%2F1/status"
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      actorId: "volunteer-priya",
      role: "volunteer",
      status: "EnRoute",
    });
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.last-thali.example/impact");
  });

  it("surfaces the live INVALID_CODE conflict as an ApiError", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      response(409, { error: "INVALID_CODE", status: "PickedUp" })
    );
    vi.stubGlobal("fetch", fetchMock);
    const api = createLiveApi("https://api.last-thali.example");

    let error: ApiError | undefined;
    try {
      await api.updatePickupStatus("pickup-1", {
        actorId: "volunteer-priya",
        role: "volunteer",
        status: "Delivered",
        code: "9999",
      });
    } catch (err) {
      error = err as ApiError;
    }

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      code: "INVALID_CODE",
      details: { error: "INVALID_CODE", status: "PickedUp" },
    });
  });
});
