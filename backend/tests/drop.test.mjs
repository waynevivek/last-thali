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

    async getPickup(id) {
      const item = pickups.get(id);
      return item ? structuredClone(item) : null;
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

    async claimPickup({ id, volunteerId, volunteerName, eta, now, event }) {
      const pickup = pickups.get(id);
      if (!pickup) return { ok: false, reason: "NOT_FOUND" };

      const claimable =
        pickup.status === "ShelterClaimed" || pickup.status === "Reopened";
      const alreadyClaimed =
        typeof pickup.volunteerId === "string" && pickup.volunteerId.length > 0;

      if (!claimable || alreadyClaimed) {
        return {
          ok: false,
          reason: alreadyClaimed ? "ALREADY_CLAIMED" : "INVALID_STATUS",
          pickup: structuredClone(pickup),
        };
      }

      pickup.volunteerId = volunteerId;
      pickup.volunteerName = volunteerName;
      pickup.eta = eta;
      pickup.status = "Assigned";
      pickup.version = (pickup.version ?? 1) + 1;
      pickup.updatedAt = now;
      events.push(structuredClone(event));
      return { ok: true, pickup: structuredClone(pickup) };
    },

    // Mirrors DynamoDB's conditional UpdateItem:
    // volunteerId = :volunteerId AND #status IN (:assigned, :enRoute)
    // REMOVE volunteerId, volunteerName, eta
    // SET #status = :reopened, version = version + :one, updatedAt = :now
    async dropPickup({ id, volunteerId, now, event }) {
      const pickup = pickups.get(id);
      if (!pickup) return { ok: false, reason: "NOT_FOUND" };

      const droppable =
        pickup.status === "Assigned" || pickup.status === "EnRoute";
      if (!droppable) {
        return {
          ok: false,
          reason: "INVALID_STATUS",
          pickup: structuredClone(pickup),
        };
      }
      if (pickup.volunteerId !== volunteerId) {
        return {
          ok: false,
          reason: "NOT_OWNER",
          pickup: structuredClone(pickup),
        };
      }

      delete pickup.volunteerId;
      delete pickup.volunteerName;
      delete pickup.eta;
      pickup.status = "Reopened";
      pickup.version = (pickup.version ?? 1) + 1;
      pickup.updatedAt = now;
      events.push(structuredClone(event));
      return { ok: true, pickup: structuredClone(pickup) };
    },

    async putEvent(item) {
      events.push(structuredClone(item));
      return item;
    },

    async listEvents(pickupId) {
      return events
        .filter((event) => event.pickupId === pickupId)
        .map((event) => structuredClone(event));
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

const NOW = "2026-12-18T17:10:00.000Z";
const ETA = "2026-12-18T17:35:00.000Z";
const CODE = "0427";

const PRIYA = {
  volunteerId: "volunteer-priya",
  volunteerName: "Priya",
  eta: ETA,
};

const ARJUN = {
  volunteerId: "volunteer-arjun",
  volunteerName: "Arjun",
  eta: "2026-12-18T17:45:00.000Z",
};

function makeApp(options = {}) {
  let seq = 0;
  const store = createInMemoryStore();
  const logs = [];
  const warnings = [];
  const logger = {
    log: (...args) => logs.push(args),
    warn: (...args) => warnings.push(args),
  };
  const app = createApp({
    store,
    now: () => NOW,
    newId: () => `id-${++seq}`,
    newCode: () => CODE,
    env: {},
    logger,
    ...options,
  });
  return { app, store, logs, warnings, logger };
}

async function seedPickup(app, quantity = 30) {
  const listingRes = await app.handle({
    method: "POST",
    path: "/listings",
    body: makeListing(),
  });
  assert.equal(listingRes.status, 201);

  const claimRes = await app.handle({
    method: "POST",
    path: `/listings/${listingRes.body.id}/claims`,
    body: {
      shelterId: "shelter-asha",
      shelterName: "Asha Night Shelter",
      quantity,
    },
  });
  assert.equal(claimRes.status, 200);
  return { listing: listingRes.body, pickup: claimRes.body.pickup };
}

function postVolunteerClaim(app, pickupId, body) {
  return app.handle({
    method: "POST",
    path: `/pickups/${pickupId}/claim`,
    body,
  });
}

function postDrop(app, pickupId, body) {
  return app.handle({
    method: "POST",
    path: `/pickups/${pickupId}/drop`,
    body,
  });
}

describe("LastThali dropout re-route and timeline (Ticket #6)", () => {
  it("drops a pickup, clears volunteer fields, logs DROPPED, and lets a second volunteer re-claim", async () => {
    const { app, store, logs } = makeApp();
    const { pickup } = await seedPickup(app);

    const claimOne = await postVolunteerClaim(app, pickup.id, PRIYA);
    assert.equal(claimOne.status, 200);
    assert.equal(claimOne.body.pickup.status, "Assigned");

    const drop = await postDrop(app, pickup.id, {
      volunteerId: PRIYA.volunteerId,
      reason: "Flat tyre",
    });

    assert.equal(drop.status, 200);
    assert.equal(drop.body.pickup.status, "Reopened");
    assert.equal(drop.body.pickup.version, 3);
    assert.equal(drop.body.pickup.updatedAt, NOW);
    for (const field of ["volunteerId", "volunteerName", "eta"]) {
      assert.equal(field in drop.body.pickup, false);
      assert.equal(field in store.pickups.get(pickup.id), false);
    }
    assert.equal("code" in drop.body.pickup, false);
    assert.equal("shelterId" in drop.body.pickup, false);
    assert.equal(JSON.stringify(drop.body).includes(CODE), false);

    // DROPPED event is appended with the dropping volunteer as actor.
    const droppedEvents = store.events.filter((e) => e.type === "DROPPED");
    assert.equal(droppedEvents.length, 1);
    assert.equal(droppedEvents[0].pickupId, pickup.id);
    assert.equal(droppedEvents[0].actor, PRIYA.volunteerId);
    assert.equal(droppedEvents[0].at, NOW);
    assert.match(droppedEvents[0].message, /Flat tyre/);
    assert.match(droppedEvents[0].sk, new RegExp(`^${NOW}#`));

    // Console fallback nudge chooses the next deterministic volunteer.
    assert.equal(logs.length, 1);
    const nudgeLog = logs[0].join(" ");
    assert.match(nudgeLog, /volunteer-arjun/);
    assert.match(nudgeLog, /Arjun/);
    assert.match(nudgeLog, /30 meals/);
    assert.match(nudgeLog, /Cutoff 12:15 AM IST\./);
    assert.equal(nudgeLog.includes("2026-12-18T18:45:00.000Z"), false);
    assert.equal(nudgeLog.includes(CODE), false);

    // The crucial re-claim: Arjun succeeds because volunteerId was removed.
    const claimTwo = await postVolunteerClaim(app, pickup.id, ARJUN);
    assert.equal(claimTwo.status, 200);
    assert.equal(claimTwo.body.pickup.status, "Assigned");
    assert.equal(claimTwo.body.pickup.volunteerId, ARJUN.volunteerId);
    assert.equal(claimTwo.body.pickup.volunteerName, "Arjun");
    assert.equal(claimTwo.body.pickup.version, 4);
    assert.equal("code" in claimTwo.body.pickup, false);
    assert.equal(JSON.stringify(claimTwo.body).includes(CODE), false);

    // GET /pickups/{id} returns chronological events and hides code from volunteers.
    const detail = await app.handle({
      method: "GET",
      path: `/pickups/${pickup.id}`,
      query: {},
    });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.pickup.id, pickup.id);
    assert.equal(detail.body.pickup.status, "Assigned");
    assert.equal("code" in detail.body.pickup, false);
    assert.equal(JSON.stringify(detail.body).includes(CODE), false);
    assert.deepEqual(
      detail.body.events.map((e) => e.type),
      ["SHELTER_CLAIMED", "VOLUNTEER_CLAIMED", "DROPPED", "VOLUNTEER_CLAIMED"]
    );
    assert.deepEqual(
      detail.body.events.map((e) => e.actor),
      ["shelter-asha", "volunteer-priya", "volunteer-priya", "volunteer-arjun"]
    );
  });

  it("also allows dropping from EnRoute", async () => {
    const { app, store } = makeApp();
    const { pickup } = await seedPickup(app);
    await postVolunteerClaim(app, pickup.id, PRIYA);

    const stored = store.pickups.get(pickup.id);
    stored.status = "EnRoute";
    stored.updatedAt = NOW;

    const res = await postDrop(app, pickup.id, {
      volunteerId: PRIYA.volunteerId,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.pickup.status, "Reopened");
    assert.equal("volunteerId" in store.pickups.get(pickup.id), false);
  });

  it("returns 409 NOT_OWNER and 409 INVALID_STATUS without mutating or logging events", async () => {
    const { app, store, logs } = makeApp();
    const { pickup } = await seedPickup(app);

    // ShelterClaimed (no volunteer) cannot be dropped.
    const unowned = await postDrop(app, pickup.id, {
      volunteerId: PRIYA.volunteerId,
    });
    assert.equal(unowned.status, 409);
    assert.equal(unowned.body.error, "INVALID_STATUS");
    assert.equal(unowned.body.status, "ShelterClaimed");

    await postVolunteerClaim(app, pickup.id, PRIYA);

    // A different volunteer cannot drop Priya's pickup.
    const notOwner = await postDrop(app, pickup.id, {
      volunteerId: ARJUN.volunteerId,
    });
    assert.equal(notOwner.status, 409);
    assert.equal(notOwner.body.error, "NOT_OWNER");
    assert.equal(notOwner.body.status, "Assigned");
    assert.equal(store.pickups.get(pickup.id).volunteerId, PRIYA.volunteerId);
    assert.equal(store.pickups.get(pickup.id).status, "Assigned");
    assert.equal(
      store.events.filter((e) => e.type === "DROPPED").length,
      0
    );
    assert.equal(logs.length, 0);

    // Once dropped and reopened, dropping again is invalid status.
    await postDrop(app, pickup.id, { volunteerId: PRIYA.volunteerId });
    const again = await postDrop(app, pickup.id, {
      volunteerId: PRIYA.volunteerId,
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "INVALID_STATUS");
    assert.equal(again.body.status, "Reopened");
  });

  it("validates drop payloads and returns 404 for unknown pickups", async () => {
    const { app } = makeApp();
    const { pickup } = await seedPickup(app);

    for (const body of [undefined, {}, { volunteerId: " " }, { volunteerId: 42 }]) {
      const res = await postDrop(app, pickup.id, body);
      assert.equal(res.status, 400);
      assert.equal(res.body.error, "VALIDATION_ERROR");
    }

    const missing = await postDrop(app, "does-not-exist", {
      volunteerId: PRIYA.volunteerId,
    });
    assert.equal(missing.status, 404);
  });

  it("sends a deterministic Telegram nudge when bot env vars are set and never fails the drop", async () => {
    const calls = [];
    const { app, logs } = makeApp({
      env: {
        TELEGRAM_BOT_TOKEN: "123:abc",
        TELEGRAM_CHAT_ID: "-100999",
      },
      telegramFetch: (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({ ok: true, status: 200 });
      },
    });
    const { pickup } = await seedPickup(app);
    await postVolunteerClaim(app, pickup.id, PRIYA);

    const res = await postDrop(app, pickup.id, {
      volunteerId: PRIYA.volunteerId,
    });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /api\.telegram\.org\/bot123:abc\/sendMessage$/);
    assert.equal(calls[0].init.method, "POST");
    const payload = JSON.parse(calls[0].init.body);
    assert.equal(payload.chat_id, "-100999");
    assert.match(payload.text, /Arjun/);
    assert.equal(payload.text.includes(CODE), false);
    assert.equal(logs.length, 0);

    // A failing Telegram call also never fails the drop.
    const failing = makeApp({
      env: { TELEGRAM_BOT_TOKEN: "tok", TELEGRAM_CHAT_ID: "chat" },
      telegramFetch: () => Promise.reject(new Error("telegram down")),
    });
    const seeded = await seedPickup(failing.app);
    await postVolunteerClaim(failing.app, seeded.pickup.id, PRIYA);
    const failedDrop = await postDrop(failing.app, seeded.pickup.id, {
      volunteerId: PRIYA.volunteerId,
    });
    assert.equal(failedDrop.status, 200);
    assert.equal(failedDrop.body.pickup.status, "Reopened");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(failing.warnings.length >= 1, true);
  });

  it("logs cleanly to console when Telegram credentials are unset", async () => {
    let fetchCalled = false;
    const { app, logs, warnings } = makeApp({
      env: {},
      telegramFetch: () => {
        fetchCalled = true;
        return Promise.resolve({ ok: true, status: 200 });
      },
    });
    const { pickup } = await seedPickup(app);
    await postVolunteerClaim(app, pickup.id, PRIYA);

    const res = await postDrop(app, pickup.id, {
      volunteerId: PRIYA.volunteerId,
    });
    assert.equal(res.status, 200);
    assert.equal(fetchCalled, false);
    assert.equal(warnings.length, 0);
    assert.equal(logs.length, 1);
    assert.equal(logs[0][0], "[LastThali nudge]");
    const payload = JSON.parse(logs[0][1]);
    assert.equal(payload.channel, "console");
    assert.equal(payload.pickupId, pickup.id);
    assert.equal(payload.volunteerId, "volunteer-arjun");
    assert.equal(payload.volunteerName, "Arjun");
    assert.match(payload.text, /Pehle claim karne wala jeetega/);
  });

  it("serves GET /pickups/{id} with owning-shelter code access only and 404s unknown pickups", async () => {
    const { app } = makeApp();
    const { pickup } = await seedPickup(app);
    await postVolunteerClaim(app, pickup.id, PRIYA);
    await postDrop(app, pickup.id, { volunteerId: PRIYA.volunteerId });

    const shelterView = await app.handle({
      method: "GET",
      path: `/pickups/${pickup.id}`,
      query: { shelterId: "shelter-asha" },
    });
    assert.equal(shelterView.status, 200);
    assert.equal(shelterView.body.pickup.code, CODE);
    assert.equal(shelterView.body.events.length, 3);

    const otherShelterView = await app.handle({
      method: "GET",
      path: `/pickups/${pickup.id}`,
      query: { shelterId: "shelter-roti" },
    });
    assert.equal(otherShelterView.status, 200);
    assert.equal("code" in otherShelterView.body.pickup, false);
    assert.equal("shelterId" in otherShelterView.body.pickup, false);

    const volunteerView = await app.handle({
      method: "GET",
      path: `/pickups/${pickup.id}`,
      query: {},
    });
    assert.equal(volunteerView.status, 200);
    assert.equal("code" in volunteerView.body.pickup, false);
    assert.equal("shelterId" in volunteerView.body.pickup, false);
    assert.equal(JSON.stringify(volunteerView.body).includes(CODE), false);

    const missing = await app.handle({
      method: "GET",
      path: "/pickups/unknown-id",
      query: {},
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "NOT_FOUND");
  });
});
