import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";
import { createDynamoStore } from "../src/store.mjs";

const NOW = "2026-12-18T17:10:00.000Z";
const ETA = "2026-12-18T17:35:00.000Z";
const CODE = "0427";

function createInMemoryStore() {
  const listings = new Map();
  const pickups = new Map();
  const events = [];

  return {
    listings,
    pickups,
    events,
    async getListing(id) {
      return listings.has(id) ? structuredClone(listings.get(id)) : null;
    },
    async putListing(item) {
      listings.set(item.id, structuredClone(item));
      return item;
    },
    async listListingsByStatus(status) {
      return [...listings.values()].filter((item) => item.status === status);
    },
    async reserveListingStock({ id, quantity, pickup, event }) {
      const listing = listings.get(id);
      if (!listing) return { ok: false, reason: "NOT_FOUND" };
      if (listing.remaining < quantity) {
        return { ok: false, reason: "INSUFFICIENT_STOCK", listing: structuredClone(listing) };
      }
      listing.remaining -= quantity;
      pickups.set(pickup.id, structuredClone(pickup));
      events.push(structuredClone(event));
      return { ok: true, listing: structuredClone(listing) };
    },
    async putPickup(item) {
      pickups.set(item.id, structuredClone(item));
      return item;
    },
    async getPickup(id) {
      return pickups.has(id) ? structuredClone(pickups.get(id)) : null;
    },
    async listPickups({ listingId, shelterId, volunteerId, status } = {}) {
      return [...pickups.values()]
        .filter((item) => !listingId || item.listingId === listingId)
        .filter((item) => !shelterId || item.shelterId === shelterId)
        .filter((item) => !volunteerId || item.volunteerId === volunteerId)
        .filter((item) => !status || item.status === status)
        .map((item) => structuredClone(item));
    },
    async claimPickup({ id, volunteerId, volunteerName, eta, now, event }) {
      const pickup = pickups.get(id);
      if (!pickup) return { ok: false, reason: "NOT_FOUND" };
      if (pickup.status !== "ShelterClaimed") {
        return { ok: false, reason: "INVALID_STATUS", pickup: structuredClone(pickup) };
      }
      pickup.volunteerId = volunteerId;
      pickup.volunteerName = volunteerName;
      pickup.eta = eta;
      pickup.status = "Assigned";
      pickup.version += 1;
      pickup.updatedAt = now;
      events.push(structuredClone(event));
      return { ok: true, pickup: structuredClone(pickup) };
    },
    async putEvent(event) {
      events.push(structuredClone(event));
      return event;
    },
    async listEvents() {
      return structuredClone(events);
    },
    // This synchronous check + mutation models DynamoDB's conditional transaction.
    async transitionPickupStatus({ id, actorId, role, status, code, now, event }) {
      const pickup = pickups.get(id);
      if (!pickup) return { ok: false, pickup: null };
      const owner = role === "volunteer"
        ? pickup.volunteerId === actorId
        : pickup.shelterId === actorId;
      const allowed = status === "EnRoute"
        ? pickup.status === "Assigned"
        : status === "PickedUp"
          ? pickup.status === "Assigned" || pickup.status === "EnRoute"
          : pickup.status === "PickedUp" && pickup.code === code;
      if (!owner || !allowed) return { ok: false, pickup: structuredClone(pickup) };
      pickup.status = status;
      pickup.updatedAt = now;
      pickup.version += 1;
      events.push(structuredClone(event));
      return { ok: true, pickup: structuredClone(pickup) };
    },
  };
}

function makeListing(quantity = 40) {
  return {
    catererId: "caterer-sharma",
    catererName: "Sharma Tent & Catering",
    foodType: "Veg wedding thalis",
    quantity,
    preparedAt: "2026-12-18T16:30:00.000Z",
    pickupBy: "2026-12-18T18:45:00.000Z",
    address: "Royal Orchid Lawn, Rohini",
    lat: 28.7041,
    lng: 77.1025,
    sealed: true,
    veg: true,
    source: "manual",
  };
}

function makeApp() {
  let seq = 0;
  const store = createInMemoryStore();
  const app = createApp({
    store,
    now: () => NOW,
    newId: () => `handoff-${++seq}`,
    newCode: () => CODE,
  });
  return { app, store };
}

async function seedAssigned(app, { shelterId = "shelter-asha", quantity = 20 } = {}) {
  const listingRes = await app.handle({
    method: "POST",
    path: "/listings",
    body: makeListing(),
  });
  assert.equal(listingRes.status, 201);
  const claimRes = await app.handle({
    method: "POST",
    path: `/listings/${listingRes.body.id}/claims`,
    body: { shelterId, shelterName: shelterId, quantity },
  });
  assert.equal(claimRes.status, 200);
  const pickup = claimRes.body.pickup;
  const volunteerClaim = await app.handle({
    method: "POST",
    path: `/pickups/${pickup.id}/claim`,
    body: { volunteerId: "volunteer-priya", volunteerName: "Priya", eta: ETA },
  });
  assert.equal(volunteerClaim.status, 200);
  return pickup;
}

function postStatus(app, pickupId, status, extra = {}) {
  return app.handle({
    method: "POST",
    path: `/pickups/${pickupId}/status`,
    body: {
      actorId: "volunteer-priya",
      role: "volunteer",
      status,
      ...extra,
    },
  });
}

async function advanceToPickedUp(app, pickupId) {
  assert.equal((await postStatus(app, pickupId, "EnRoute")).status, 200);
  assert.equal((await postStatus(app, pickupId, "PickedUp")).status, 200);
}

describe("pickup handoff and impact (Issue #7)", () => {
  it("enforces ownership, legal transitions, and appends one event per valid step", async () => {
    const { app, store } = makeApp();
    const pickup = await seedAssigned(app);

    const jump = await postStatus(app, pickup.id, "Delivered", { code: CODE });
    assert.equal(jump.status, 409);
    assert.deepEqual(jump.body, { error: "INVALID_TRANSITION", status: "Assigned" });
    assert.equal(JSON.stringify(jump.body).includes(CODE), false);

    const notOwner = await app.handle({
      method: "POST",
      path: `/pickups/${pickup.id}/status`,
      body: { actorId: "volunteer-arjun", role: "volunteer", status: "EnRoute" },
    });
    assert.equal(notOwner.status, 409);
    assert.deepEqual(notOwner.body, { error: "NOT_OWNER", status: "Assigned" });

    const enRoute = await postStatus(app, pickup.id, "EnRoute");
    assert.equal(enRoute.status, 200);
    assert.equal(enRoute.body.pickup.status, "EnRoute");
    assert.equal("code" in enRoute.body.pickup, false);
    assert.equal("shelterId" in enRoute.body.pickup, false);

    const duplicate = await postStatus(app, pickup.id, "EnRoute");
    assert.equal(duplicate.status, 409);
    assert.deepEqual(duplicate.body, { error: "INVALID_TRANSITION", status: "EnRoute" });
    assert.equal(JSON.stringify(duplicate.body).includes(CODE), false);

    const pickedUp = await postStatus(app, pickup.id, "PickedUp");
    assert.equal(pickedUp.status, 200);
    assert.equal(pickedUp.body.pickup.status, "PickedUp");
    assert.deepEqual(
      store.events.filter((event) => ["EN_ROUTE", "PICKED_UP"].includes(event.type)).map((event) => event.type),
      ["EN_ROUTE", "PICKED_UP"]
    );
  });

  it("rejects an incorrect code without changing status, returning code, or counting delivery", async () => {
    const { app, store } = makeApp();
    const pickup = await seedAssigned(app);
    await advanceToPickedUp(app, pickup.id);

    const wrong = await postStatus(app, pickup.id, "Delivered", { code: "9999" });
    assert.equal(wrong.status, 409);
    assert.deepEqual(wrong.body, { error: "INVALID_CODE", status: "PickedUp" });
    assert.equal(JSON.stringify(wrong.body).includes(CODE), false);
    assert.equal(store.pickups.get(pickup.id).status, "PickedUp");
    assert.equal(store.events.some((event) => event.type === "DELIVERED"), false);
    assert.deepEqual((await app.handle({ method: "GET", path: "/impact" })).body, {
      mealsRescued: 0,
      sheltersServed: 0,
      pickupsCompleted: 0,
      reroutes: 0,
    });
  });

  it("accepts the correct code once and returns a volunteer-safe response", async () => {
    const { app, store } = makeApp();
    const pickup = await seedAssigned(app);
    await advanceToPickedUp(app, pickup.id);

    const delivered = await postStatus(app, pickup.id, "Delivered", { code: CODE });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.body.pickup.status, "Delivered");
    assert.equal("code" in delivered.body.pickup, false);
    assert.equal("shelterId" in delivered.body.pickup, false);
    assert.equal(JSON.stringify(delivered.body).includes(CODE), false);
    assert.equal(store.events.filter((event) => event.type === "DELIVERED").length, 1);

    const duplicate = await postStatus(app, pickup.id, "Delivered", { code: CODE });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(duplicate.body, { error: "INVALID_TRANSITION", status: "Delivered" });
    assert.equal(JSON.stringify(duplicate.body).includes(CODE), false);
    assert.equal(store.events.filter((event) => event.type === "DELIVERED").length, 1);
  });

  it("calculates impact from completed pickups and unique persisted reroute events", async () => {
    const { app, store } = makeApp();
    const first = await seedAssigned(app, { shelterId: "shelter-asha", quantity: 20 });
    await advanceToPickedUp(app, first.id);
    await postStatus(app, first.id, "Delivered", { code: CODE });

    const second = await seedAssigned(app, { shelterId: "shelter-roti", quantity: 7 });
    await advanceToPickedUp(app, second.id);
    await postStatus(app, second.id, "Delivered", { code: CODE });

    const reroute = {
      pickupId: first.id,
      sk: `${NOW}#reroute-once`,
      type: "DROPPED",
      actor: "volunteer-priya",
      message: "Pickup reopened.",
      at: NOW,
    };
    await store.putEvent(reroute);
    await store.putEvent({ ...reroute, sk: `${NOW}#reroute-twice`, type: "REOPENED_TIMEOUT" });
    // Defensive deduplication also makes a repeated event record count once.
    store.events.push(structuredClone(reroute));

    const result = await app.handle({ method: "GET", path: "/impact" });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
      mealsRescued: 27,
      sheltersServed: 2,
      pickupsCompleted: 2,
      reroutes: 2,
    });
  });

  it("uses the required DynamoDB delivery condition and writes the event in the same transaction", async () => {
    const sent = [];
    const storedPickup = {
      id: "pickup-1",
      shelterId: "shelter-asha",
      volunteerId: "volunteer-priya",
      status: "Delivered",
      code: CODE,
    };
    const store = createDynamoStore({
      listingsTable: "Listings",
      pickupsTable: "Pickups",
      eventsTable: "Events",
      client: {
        async send(command) {
          sent.push(command);
          return command.constructor.name === "GetCommand"
            ? { Item: storedPickup }
            : {};
        },
      },
    });
    const event = {
      pickupId: "pickup-1",
      sk: `${NOW}#event-1`,
      type: "DELIVERED",
      actor: "volunteer-priya",
      message: "Volunteer marked pickup Delivered.",
      at: NOW,
    };

    const result = await store.transitionPickupStatus({
      id: "pickup-1",
      actorId: "volunteer-priya",
      role: "volunteer",
      status: "Delivered",
      code: CODE,
      now: NOW,
      event,
    });

    assert.equal(result.ok, true);
    const transaction = sent[0].input.TransactItems;
    assert.equal(
      transaction[0].Update.ConditionExpression,
      "#status = :pickedUp AND code = :code AND volunteerId = :actorId"
    );
    assert.equal(transaction[0].Update.ExpressionAttributeValues[":code"], CODE);
    assert.deepEqual(transaction[1].Put.Item, event);
  });
});
