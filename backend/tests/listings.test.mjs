import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";

function createInMemoryStore() {
  const listings = new Map();
  return {
    listings,
    async putListing(item) {
      listings.set(item.id, structuredClone(item));
      return item;
    },
    async listListingsByStatus(status) {
      return [...listings.values()]
        .filter((item) => item.status === status)
        .map((item) => structuredClone(item));
    },
  };
}

function makeValidListing(overrides = {}) {
  return {
    catererId: "caterer-sharma",
    catererName: "Sharma Tent & Catering",
    foodType: "Veg thali (dal, paneer, roti, rice)",
    quantity: 80,
    preparedAt: "2026-12-18T16:30:00.000Z",
    pickupBy: "2026-12-18T18:45:00.000Z",
    address: "Royal Orchid Lawn, Gate 2, Rohini",
    gateNote: "Ask for Ramesh at service gate",
    lat: 28.7041,
    lng: 77.1025,
    sealed: true,
    veg: true,
    source: "manual",
    ...overrides,
  };
}

describe("LastThali listings API (Ticket #2)", () => {
  const NOW = "2026-12-18T17:10:00.000Z";

  function makeApp() {
    let seq = 0;
    const store = createInMemoryStore();
    const app = createApp({
      store,
      now: () => NOW,
      newId: () => `lst-${++seq}`,
    });
    return { app, store };
  }

  it("creates a confirmed listing with remaining=quantity and status=open", async () => {
    const { app, store } = makeApp();
    const res = await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing(),
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.id, "lst-1");
    assert.equal(res.body.remaining, 80);
    assert.equal(res.body.quantity, 80);
    assert.equal(res.body.status, "open");
    assert.equal(res.body.createdAt, NOW);
    assert.equal(store.listings.size, 1);
  });

  it("rejects listing when safety checklist is incomplete (sealed=false)", async () => {
    const { app, store } = makeApp();
    const res = await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing({ sealed: false }),
    });

    assert.equal(res.status, 400);
    assert.equal(res.body.error, "VALIDATION_ERROR");
    assert.match(res.body.message, /sealed/i);
    assert.equal(store.listings.size, 0);
  });

  it("rejects listing when veg is not confirmed true", async () => {
    const { app } = makeApp();
    const res = await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing({ veg: false }),
    });

    assert.equal(res.status, 400);
    assert.equal(res.body.error, "VALIDATION_ERROR");
    assert.match(res.body.message, /veg/i);
  });

  it("rejects missing preparedAt and pickupBy in the past or before preparedAt", async () => {
    const { app } = makeApp();

    const noPrepared = await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing({ preparedAt: "" }),
    });
    assert.equal(noPrepared.status, 400);

    const pastPickup = await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing({ pickupBy: "2026-12-18T17:00:00.000Z" }),
    });
    assert.equal(pastPickup.status, 400);

    const invertedWindow = await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing({
        preparedAt: "2026-12-18T19:00:00.000Z",
        pickupBy: "2026-12-18T18:30:00.000Z",
      }),
    });
    assert.equal(invertedWindow.status, 400);
  });

  it("sorts open listings by pickupBy ascending, breaking ties by Haversine distance", async () => {
    const { app } = makeApp();
    // Same earliest cutoff, farther (approx 11 km north)
    await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing({
        foodType: "Far earliest",
        pickupBy: "2026-12-18T18:00:00.000Z",
        lat: 28.8041,
        lng: 77.1025,
      }),
    });
    // Later cutoff
    await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing({
        foodType: "Later listing",
        pickupBy: "2026-12-18T19:00:00.000Z",
        lat: 28.7041,
        lng: 77.1025,
      }),
    });
    // Same earliest cutoff, closer (approx 2 km away)
    await app.handle({
      method: "POST",
      path: "/listings",
      body: makeValidListing({
        foodType: "Close earliest",
        pickupBy: "2026-12-18T18:00:00.000Z",
        lat: 28.722,
        lng: 77.1025,
      }),
    });

    const res = await app.handle({
      method: "GET",
      path: "/listings",
      query: { status: "open", lat: "28.7041", lng: "77.1025" },
    });

    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.listings.map((l) => l.foodType),
      ["Close earliest", "Far earliest", "Later listing"]
    );
    assert.equal(res.body.listings[0].distanceKm, 2);
    assert.equal(res.body.listings[1].distanceKm, 11.1);
  });

  it("defaults GET /listings status to open and returns 404 on unknown routes", async () => {
    const { app } = makeApp();
    await app.handle({ method: "POST", path: "/listings", body: makeValidListing() });

    const listRes = await app.handle({ method: "GET", path: "/listings", query: {} });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.listings.length, 1);
    assert.equal(listRes.body.listings[0].distanceKm, undefined);

    const missing = await app.handle({ method: "GET", path: "/nope", query: {} });
    assert.equal(missing.status, 404);
  });
});
