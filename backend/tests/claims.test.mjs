import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";

function createInMemoryStore() {
  const listings = new Map();
  const pickups = new Map();
  const events = [];

  return {
    listings,
    pickups,
    events,

    async getListing(id) {
      const item = listings.get(id);
      return item ? structuredClone(item) : null;
    },

    async putListing(item) {
      listings.set(item.id, structuredClone(item));
      return item;
    },

    async listListingsByStatus(status) {
      return [...listings.values()]
        .filter((item) => item.status === status)
        .map((item) => structuredClone(item));
    },

    // Mirrors the DynamoDB conditional UpdateItem contract. The check and
    // mutation happen synchronously before returning, so concurrent callers
    // are serialized exactly like a conditional write.
    async reserveListingStock({ id, quantity, now, pickup, event }) {
      const listing = listings.get(id);
      if (!listing) return { ok: false, reason: "NOT_FOUND" };

      const expired =
        listing.status !== "open" || Date.parse(listing.pickupBy) <= Date.parse(now);
      if (expired) {
        return {
          ok: false,
          reason: "LISTING_EXPIRED",
          listing: structuredClone(listing),
        };
      }
      if (listing.remaining < quantity) {
        return {
          ok: false,
          reason: "INSUFFICIENT_STOCK",
          listing: structuredClone(listing),
        };
      }

      listing.remaining -= quantity;
      if (listing.remaining === 0) listing.status = "claimed";
      pickups.set(pickup.id, structuredClone(pickup));
      events.push(structuredClone(event));
      return { ok: true, listing: structuredClone(listing) };
    },

    async putPickup(item) {
      pickups.set(item.id, structuredClone(item));
      return item;
    },

    async listPickups({ listingId, shelterId, volunteerId, status } = {}) {
      return [...pickups.values()]
        .filter((p) => !listingId || p.listingId === listingId)
        .filter((p) => !shelterId || p.shelterId === shelterId)
        .filter((p) => !volunteerId || p.volunteerId === volunteerId)
        .filter((p) => !status || p.status === status)
        .map((p) => structuredClone(p));
    },

    async putEvent(item) {
      events.push(structuredClone(item));
      return item;
    },
  };
}

function makeListing(overrides = {}) {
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

describe("LastThali shelter stock reservation (Ticket #3)", () => {
  const NOW = "2026-12-18T17:10:00.000Z";

  function makeApp({ now = () => NOW, codes = ["0427"] } = {}) {
    let seq = 0;
    let codeIdx = 0;
    const store = createInMemoryStore();
    const app = createApp({
      store,
      now,
      newId: () => `id-${++seq}`,
      newCode: () => codes[codeIdx++ % codes.length],
    });
    return { app, store };
  }

  async function seedListing(app, overrides = {}) {
    const res = await app.handle({
      method: "POST",
      path: "/listings",
      body: makeListing(overrides),
    });
    assert.equal(res.status, 201);
    return res.body;
  }

  async function postClaim(app, listingId, body) {
    return app.handle({
      method: "POST",
      path: `/listings/${listingId}/claims`,
      body,
    });
  }

  it("reserves stock atomically, creates a ShelterClaimed pickup with a 4-digit code, and logs an event", async () => {
    const { app, store } = makeApp();
    const listing = await seedListing(app);

    const res = await postClaim(app, listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 50,
    });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.listing, {
      id: listing.id,
      remaining: 30,
      status: "open",
    });
    assert.match(res.body.pickup.code, /^[0-9]{4}$/);
    assert.equal(res.body.pickup.code, "0427");
    assert.equal(res.body.pickup.status, "ShelterClaimed");
    assert.equal(res.body.pickup.shelterId, "shelter-asha");
    assert.equal(res.body.pickup.shelterName, "Asha Night Shelter");
    assert.equal(res.body.pickup.quantity, 50);
    assert.equal(res.body.pickup.listingId, listing.id);
    assert.equal(res.body.pickup.version, 1);

    const storedListing = store.listings.get(listing.id);
    assert.equal(storedListing.remaining, 30);
    assert.equal(storedListing.status, "open");

    assert.equal(store.pickups.size, 1);
    assert.equal(store.events.length, 1);
    assert.equal(store.events[0].type, "SHELTER_CLAIMED");
    assert.equal(store.events[0].pickupId, res.body.pickup.id);
    assert.equal(store.events[0].actor, "shelter-asha");
    assert.equal(store.events[0].at, NOW);
    assert.match(store.events[0].sk, new RegExp(`^${NOW}#`));
  });

  it("marks the listing claimed when the last meal is reserved", async () => {
    const { app, store } = makeApp();
    const listing = await seedListing(app, { quantity: 25 });

    const res = await postClaim(app, listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 25,
    });

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.listing, {
      id: listing.id,
      remaining: 0,
      status: "claimed",
    });
    assert.equal(store.listings.get(listing.id).status, "claimed");

    const openFeed = await app.handle({
      method: "GET",
      path: "/listings",
      query: { status: "open" },
    });
    assert.equal(openFeed.body.listings.length, 0);

    const extra = await postClaim(app, listing.id, {
      shelterId: "shelter-roti",
      shelterName: "Roti Bank Delhi",
      quantity: 1,
    });
    assert.equal(extra.status, 409);
    assert.equal(extra.body.error, "LISTING_EXPIRED");
  });

  it("returns 409 INSUFFICIENT_STOCK without reducing stock or creating a pickup", async () => {
    const { app, store } = makeApp();
    const listing = await seedListing(app);

    await postClaim(app, listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 60,
    });

    const res = await postClaim(app, listing.id, {
      shelterId: "shelter-roti",
      shelterName: "Roti Bank Delhi",
      quantity: 30,
    });

    assert.equal(res.status, 409);
    assert.equal(res.body.error, "INSUFFICIENT_STOCK");
    assert.equal(res.body.remaining, 20);
    assert.equal(res.body.requested, 30);
    assert.equal(res.body.status, "open");

    assert.equal(store.listings.get(listing.id).remaining, 20);
    assert.equal(store.pickups.size, 1);
    assert.equal(store.events.length, 1);
  });

  it("returns 409 LISTING_EXPIRED once pickupBy has passed", async () => {
    let clock = NOW;
    const { app, store } = makeApp({ now: () => clock });
    const listing = await seedListing(app);

    clock = "2026-12-18T18:45:00.000Z"; // exactly at pickupBy
    const res = await postClaim(app, listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 10,
    });

    assert.equal(res.status, 409);
    assert.equal(res.body.error, "LISTING_EXPIRED");
    assert.equal(res.body.remaining, 80);
    assert.equal(res.body.requested, 10);
    assert.equal(store.listings.get(listing.id).remaining, 80);
    assert.equal(store.pickups.size, 0);
  });

  it("never lets remaining go negative under concurrent claims", async () => {
    const { app, store } = makeApp({
      codes: ["1111", "2222", "3333", "4444", "5555"],
    });
    const listing = await seedListing(app, { quantity: 100 });

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        postClaim(app, listing.id, {
          shelterId: `shelter-${i}`,
          shelterName: `Shelter ${i}`,
          quantity: 30,
        })
      )
    );

    const ok = results.filter((r) => r.status === 200);
    const conflicts = results.filter((r) => r.status === 409);

    assert.equal(ok.length, 3);
    assert.equal(conflicts.length, 2);
    for (const conflict of conflicts) {
      assert.equal(conflict.body.error, "INSUFFICIENT_STOCK");
      assert.ok(conflict.body.remaining >= 0);
      assert.equal(conflict.body.remaining < conflict.body.requested, true);
    }

    const stored = store.listings.get(listing.id);
    assert.equal(stored.remaining, 10);
    assert.equal(stored.status, "open");
    assert.equal(store.pickups.size, 3);
    assert.equal(store.events.length, 3);
    assert.equal(
      store.events.every((e) => e.type === "SHELTER_CLAIMED"),
      true
    );
  });

  it("closes the listing exactly once when concurrent claims exhaust stock", async () => {
    const { app, store } = makeApp();
    const listing = await seedListing(app, { quantity: 50 });

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        postClaim(app, listing.id, {
          shelterId: `shelter-${i}`,
          shelterName: `Shelter ${i}`,
          quantity: 10,
        })
      )
    );

    assert.equal(results.filter((r) => r.status === 200).length, 5);
    assert.equal(results.filter((r) => r.status === 409).length, 5);

    const stored = store.listings.get(listing.id);
    assert.equal(stored.remaining, 0);
    assert.equal(stored.status, "claimed");
    assert.equal(store.pickups.size, 5);
  });

  it("validates claim payloads and returns 404 for unknown listings", async () => {
    const { app } = makeApp();
    const listing = await seedListing(app);

    for (const body of [
      { shelterId: "shelter-asha", shelterName: "Asha", quantity: 0 },
      { shelterId: "shelter-asha", shelterName: "Asha", quantity: 1.5 },
      { shelterId: "", shelterName: "Asha", quantity: 5 },
      { shelterId: "shelter-asha", quantity: 5 },
    ]) {
      const res = await postClaim(app, listing.id, body);
      assert.equal(res.status, 400);
      assert.equal(res.body.error, "VALIDATION_ERROR");
    }

    const missing = await postClaim(app, "nope", {
      shelterId: "shelter-asha",
      shelterName: "Asha",
      quantity: 5,
    });
    assert.equal(missing.status, 404);
  });

  it("GET /pickups exposes code only to the owning shelter and restores active pickups", async () => {
    const { app } = makeApp({ codes: ["1357", "2468"] });
    const listing = await seedListing(app);

    const ashaClaim = await postClaim(app, listing.id, {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity: 30,
    });
    const rotiClaim = await postClaim(app, listing.id, {
      shelterId: "shelter-roti",
      shelterName: "Roti Bank Delhi",
      quantity: 20,
    });
    assert.equal(ashaClaim.status, 200);
    assert.equal(rotiClaim.status, 200);

    // Owning shelter sees its pickup with the code.
    const ashaList = await app.handle({
      method: "GET",
      path: "/pickups",
      query: { shelterId: "shelter-asha" },
    });
    assert.equal(ashaList.status, 200);
    assert.equal(ashaList.body.pickups.length, 1);
    assert.equal(ashaList.body.pickups[0].shelterId, "shelter-asha");
    assert.equal(ashaList.body.pickups[0].code, "1357");

    // Shelter-scoped to a different id returns only that shelter's pickup.
    const rotiList = await app.handle({
      method: "GET",
      path: "/pickups",
      query: { shelterId: "shelter-roti" },
    });
    assert.equal(rotiList.body.pickups.length, 1);
    assert.equal(rotiList.body.pickups[0].code, "2468");

    // Unscoped (e.g. volunteer view) sees all pickups with every code stripped.
    const unscoped = await app.handle({
      method: "GET",
      path: "/pickups",
      query: {},
    });
    assert.equal(unscoped.body.pickups.length, 2);
    for (const pickup of unscoped.body.pickups) {
      assert.equal("code" in pickup, false);
      assert.equal("shelterId" in pickup, false);
    }

    // Explicit shelterId for a non-owner never unlocks someone else's code.
    const freshClaim = await postClaim(app, listing.id, {
      shelterId: "shelter-basera",
      shelterName: "Rain Basera #4",
      quantity: 10,
    });
    assert.equal(freshClaim.status, 200);
    const foreign = await app.handle({
      method: "GET",
      path: "/pickups",
      query: { shelterId: "shelter-asha" },
    });
    assert.equal(foreign.body.pickups.length, 1);
    assert.equal(foreign.body.pickups[0].shelterId, "shelter-asha");
    assert.equal(foreign.body.pickups[0].code, "1357");

    const filteredByListing = await app.handle({
      method: "GET",
      path: "/pickups",
      query: { listingId: listing.id, shelterId: "shelter-basera" },
    });
    assert.equal(filteredByListing.body.pickups.length, 1);
    assert.equal(filteredByListing.body.pickups[0].shelterId, "shelter-basera");

    const invalidStatus = await app.handle({
      method: "GET",
      path: "/pickups",
      query: { status: "Bogus" },
    });
    assert.equal(invalidStatus.status, 400);
  });
});
