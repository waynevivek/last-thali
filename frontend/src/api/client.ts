import type { LastThaliApi } from "../types";
import { createLiveApi } from "./live";
import { createMockApi } from "./mock";

export function createApiClient(): LastThaliApi {
  const mode = import.meta.env.VITE_API_MODE === "live" ? "live" : "mock";
  if (mode === "live") {
    const baseUrl = import.meta.env.VITE_API_BASE_URL ?? "";
    if (!baseUrl) {
      throw new Error("VITE_API_BASE_URL is required when VITE_API_MODE=live.");
    }
    return createLiveApi(baseUrl);
  }
  return createMockApi();
}
