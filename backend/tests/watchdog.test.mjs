import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";
import { createDynamoStore } from "../src/store.mjs";
import { createWatchdog, DEFAULT_GRACE_MS } from "../src/watchdog.mjs";
import {
  DROP_PICKUP_CONDITION,
  DROP_PICKUP_UPDATE,
  EXPIRE_LISTING_CONDITION,
  EXPIRE_PICKUP_CONDITION,
  WATCHDOG_REOPEN_PICKUP_CONDITION,
  WATCHDOG_REOPEN_PICKUP_UPDATE,
} from "../src/pickupWrites.mjs";

const NOW = "2026-12-18T18:00:00.000Z";
const FUTURE_CUTOFF = "2026-12-18T18:45:00.000Z";
const PAST_CUTOFF = "2026-12-18T17:59:00.000Z";
const GRACE_MS = 5 * 60 * 1000;
const CODE = "0427";

const PRIYA = { volunteerId: "volunteer-priya", volunteerName: "Priya" };
const ARJUN = { volunteerId: "volunteer-arjun", volunteerName: "Arjun" };

function createInMemoryStore() {
  const listings = new Map();
  const pickups = new Map();
  const events = [];

  const activePickupStatuses = new Set([
    "ShelterClaimed",
    "Assigned",
    "EnRoute",
    "PickedUp",
    "Reopened",
  ]);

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

    async putEvent(item) {
      events.push(structuredClone(item));
      return item;
    },

    async listEvents(pickupId) {
      return events
        .filter((event) => event.pickupId === pickupId)
        .map((event) => structuredClone(event));
    },

    // Mirrors DynamoDB condition "#status = :open AND pickupBy <= :now".
    async expireListing({ id, now }) {
      const listing = listings.get(id);
      if (
        !listing ||
        listing.status !== "open" ||
        !(Date.parse(listing.pickupBy) <= Date.parse(now))
      ) {
        return { ok: false };
      }
      listing.status = "expired";
      return { ok: true };
    },

    // Mirrors TransactWrite conditional update excluding Delivered/Expired.
    async expirePickup({ id, now, event }) {
      const pickup = pickups.get(id);
      if (!pickup || !activePickupStatuses.has(pickup.status)) {
        return { ok: false };
      }
      pickup.status = "Expired";
      pickup.version = (pickup.version ?? 1) + 1;
      pickup.updatedAt = now;
      events.push(structuredClone(event));
      return { ok: true };
    },

    // Mirrors TransactWrite reopen: ownership + status + eta <= cutoff, then
    // REMOVE volunteerId, volunteerName, eta and SET status=Reopened.
    async reopenTimedOutPickup({ id, volunteerId, cutoff, now, event }) {
      const pickup = pickups.get(id);
      if (
        !pickup ||
        pickup.volunteerId !== volunteerId ||
        (pickup.status !== "Assigned" && pickup.status !== "EnRoute") ||
        !(Date.parse(pickup.eta) <= Date.parse(cutoff))
      ) {
        return { ok: false };
      }
      delete pickup.volunteerId;
      delete pickup.volunteerName;
      delete pickup.eta;
      pickup.status = "Reopened";
      pickup.version = (pickup.version ?? 1) + 1;
      pickup.updatedAt = now;
      events.push(structuredClone(event));
      return { ok: true };
    },

    // Mirrors DynamoDB claim condition:
    // attribute_not_exists(volunteerId) AND status IN (ShelterClaimed, Reopened).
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
  };
}

function makeListing(id = "listing-1", overrides = {}) {
  return {
    id,
    catererId: "caterer-sharma",
    catererName: "Sharma Tent & Catering",
    foodType: "Veg thali",
    quantity: 80,
    remaining: 50,
    preparedAt: "2026-12-18T16:30:00.000Z",
    pickupBy: FUTURE_CUTOFF,
    address: "Royal Orchid Lawn, Gate 2, Rohini",
    gateNote: "Ask for Ramesh at service gate",
    lat: 28.7041,
    lng: 77.1025,
    sealed: true,
    veg: true,
    status: "open",
    source: "manual",
    createdAt: "2026-12-18T16:45:00.000Z",
    ...overrides,
  };
}

function makePickup(id, listingId, overrides = {}) {
  return {
    id,
    listingId,
    shelterId: "shelter-asha",
    shelterName: "Asha Night Shelter",
    quantity: 30,
    status: "ShelterClaimed",
    version: 1,
    code: CODE,
    createdAt: "2026-12-18T17:00:00.000Z",
    updatedAt: "2026-12-18T17:00:00.000Z",
    ...overrides,
  };
}

function makeWatchdog({
  store = createInMemoryStore(),
  now = NOW,
  env = {},
  telegramFetch,
  graceMs = GRACE_MS,
} = {}) {
  const logs = [];
  const warnings = [];
  let seq = 0;
  const watchdog = createWatchdog({
    store,
    now: () => now,
    newId: () => `evt-${++seq}`,
    env,
    logger: {
      log: (...args) => logs.push(args),
      warn: (...args) => warnings.push(args),
    },
    ...(telegramFetch ? { telegramFetch } : {}),
    graceMs,
  });
  return { watchdog, store, logs, warnings };
}

describe("LastThali minute watchdog (Ticket #10)", () => {
  it("expires only open listings past pickupBy and leaves claimed/expired/future rows untouched", async () => {
    const store = createInMemoryStore();
    await store.putListing(makeListing("open-past", { pickupBy: PAST_CUTOFF }));
    await store.putListing(makeListing("open-future", { pickupBy: FUTURE_CUTOFF }));
    await store.putListing(
      makeListing("claimed-past", { status: "claimed", pickupBy: PAST_CUTOFF })
    );
    await store.putListing(
      makeListing("expired-past", { status: "expired", pickupBy: PAST_CUTOFF })
    );

    const { watchdog } = makeWatchdog({ store });
    const summary = await watchdog.run();

    assert.equal(summary.expiredListings, 1);
    assert.equal(store.listings.get("open-past").status, "expired");
    assert.equal(store.listings.get("open-future").status, "open");
    assert.equal(store.listings.get("claimed-past").status, "claimed");
    assert.equal(store.listings.get("expired-past").status, "expired");

    // Idempotent on the next minute tick.
    const second = await watchdog.run();
    assert.equal(second.expiredListings, 0);
    assert.equal(store.listings.get("open-past").status, "expired");
    assert.equal(store.listings.get("claimed-past").status, "claimed");
  });

  it("expires undelivered pickups past the listing cutoff with EXPIRED events and preserves Delivered rows", async () => {
    const store = createInMemoryStore();
    await store.putListing(
      makeListing("listing-past", { status: "claimed", pickupBy: PAST_CUTOFF })
    );

    await store.putPickup(
      makePickup("p-shelter-claimed", "listing-past", { status: "ShelterClaimed" })
    );
    await store.putPickup(
      makePickup("p-assigned", "listing-past", {
        status: "Assigned",
        version: 2,
        ...PRIYA,
        eta: "2026-12-18T17:55:00.000Z",
      })
    );
    await store.putPickup(
      makePickup("p-enroute", "listing-past", {
        status: "EnRoute",
        version: 3,
        ...PRIYA,
        eta: "2026-12-18T17:56:00.000Z",
      })
    );
    await store.putPickup(
      makePickup("p-picked-up", "listing-past", {
        status: "PickedUp",
        version: 4,
        ...PRIYA,
        eta: "2026-12-18T17:57:00.000Z",
      })
    );
    await store.putPickup(
      makePickup("p-reopened", "listing-past", { status: "Reopened", version: 5 })
    );
    await store.putPickup(
      makePickup("p-delivered", "listing-past", {
        status: "Delivered",
        version: 6,
        ...PRIYA,
        eta: "2026-12-18T17:40:00.000Z",
      })
    );
    await store.putPickup(
      makePickup("p-already-expired", "listing-past", {
        status: "Expired",
        version: 2,
      })
    );

    const { watchdog, logs } = makeWatchdog({ store });
    const summary = await watchdog.run();

    assert.equal(summary.expiredPickups, 5);
    assert.equal(summary.reopenedPickups, 0);
    for (const id of [
      "p-shelter-claimed",
      "p-assigned",
      "p-enroute",
      "p-picked-up",
      "p-reopened",
    ]) {
      const pickup = store.pickups.get(id);
      assert.equal(pickup.status, "Expired", id);
      assert.equal(pickup.updatedAt, NOW, id);
    }
    assert.equal(store.pickups.get("p-shelter-claimed").version, 2);
    assert.equal(store.pickups.get("p-assigned").version, 3);

    // Delivered and already-Expired records are never overwritten or re-evented.
    assert.equal(store.pickups.get("p-delivered").status, "Delivered");
    assert.equal(store.pickups.get("p-delivered").version, 6);
    assert.equal(store.pickups.get("p-delivered").updatedAt, "2026-12-18T17:00:00.000Z");
    assert.equal(store.pickups.get("p-already-expired").status, "Expired");
    assert.equal(store.pickups.get("p-already-expired").version, 2);

    const expiredEvents = store.events.filter((event) => event.type === "EXPIRED");
    assert.equal(expiredEvents.length, 5);
    for (const event of expiredEvents) {
      assert.equal(event.actor, "watchdog");
      assert.equal(event.at, NOW);
      assert.match(event.sk, new RegExp(`^${NOW}#`));
      assert.match(event.message, /pickup cutoff 11:29 PM IST\./);
      assert.equal(event.message.includes(PAST_CUTOFF), false);
    }
    assert.deepEqual(
      new Set(expiredEvents.map((event) => event.pickupId)),
      new Set([
        "p-shelter-claimed",
        "p-assigned",
        "p-enroute",
        "p-picked-up",
        "p-reopened",
      ])
    );
    assert.equal(logs.length, 0);

    // Second tick appends no duplicate EXPIRED events.
    const second = await watchdog.run();
    assert.equal(second.expiredPickups, 0);
    assert.equal(store.events.length, 5);
  });

  it("reopens overdue Assigned and EnRoute pickups past eta + grace, clears volunteer fields, and allows immediate re-claim", async () => {
    const store = createInMemoryStore();
    await store.putListing(makeListing("listing-1", { pickupBy: FUTURE_CUTOFF }));

    await store.putPickup(
      makePickup("p-assigned", "listing-1", {
        status: "Assigned",
        version: 2,
        ...PRIYA,
        eta: "2026-12-18T17:50:00.000Z",
      })
    );
    await store.putPickup(
      makePickup("p-enroute", "listing-1", {
        status: "EnRoute",
        version: 3,
        ...PRIYA,
        eta: "2026-12-18T17:54:00.000Z",
      })
    );
    await store.putPickup(
      makePickup("p-within-grace", "listing-1", {
        status: "Assigned",
        version: 2,
        ...ARJUN,
        eta: "2026-12-18T17:58:00.000Z",
      })
    );
    await store.putPickup(
      makePickup("p-awaiting-claim", "listing-1", { status: "ShelterClaimed" })
    );
    await store.putPickup(
      makePickup("p-delivered-overdue", "listing-1", {
        status: "Delivered",
        version: 4,
        ...PRIYA,
        eta: "2026-12-18T17:00:00.000Z",
      })
    );

    const { watchdog, logs, warnings } = makeWatchdog({ store });
    const summary = await watchdog.run();

    assert.equal(summary.reopenedPickups, 2);
    assert.equal(summary.expiredPickups, 0);

    for (const [id, expectedVersion] of [
      ["p-assigned", 3],
      ["p-enroute", 4],
    ]) {
      const pickup = store.pickups.get(id);
      assert.equal(pickup.status, "Reopened", id);
      assert.equal(pickup.version, expectedVersion);
      assert.equal(pickup.updatedAt, NOW);
      assert.equal("volunteerId" in pickup, false, id);
      assert.equal("volunteerName" in pickup, false, id);
      assert.equal("eta" in pickup, false, id);
      assert.equal(pickup.code, CODE);
    }

    // Within grace, unclaimed, and Delivered pickups are untouched.
    assert.equal(store.pickups.get("p-within-grace").status, "Assigned");
    assert.equal(store.pickups.get("p-within-grace").volunteerId, ARJUN.volunteerId);
    assert.equal(store.pickups.get("p-awaiting-claim").status, "ShelterClaimed");
    assert.equal(store.pickups.get("p-delivered-overdue").status, "Delivered");
    assert.equal(store.pickups.get("p-delivered-overdue").volunteerId, PRIYA.volunteerId);

    const timeoutEvents = store.events.filter(
      (event) => event.type === "REOPENED_TIMEOUT"
    );
    assert.equal(timeoutEvents.length, 2);
    for (const event of timeoutEvents) {
      assert.equal(event.actor, PRIYA.volunteerId);
      assert.equal(event.at, NOW);
      assert.match(event.sk, new RegExp(`^${NOW}#`));
      assert.match(event.message, /ETA \d{1,2}:\d{2} [AP]M IST \+ grace; reopened/);
      assert.equal(event.message.includes("2026-12-18T17:"), false);
    }

    // Console fallback nudge picks the next deterministic volunteer and hides code.
    assert.equal(logs.length, 2);
    for (const entry of logs) {
      assert.equal(entry[0], "[LastThali nudge]");
      const payload = JSON.parse(entry[1]);
      assert.equal(payload.channel, "console");
      assert.equal(payload.volunteerId, ARJUN.volunteerId);
      assert.equal(payload.volunteerName, "Arjun");
      assert.match(payload.text, /Pehle claim karne wala jeetega/);
      assert.match(payload.text, /Cutoff 12:15 AM IST\./);
      assert.equal(payload.text.includes(FUTURE_CUTOFF), false);
      assert.equal(JSON.stringify(payload).includes(CODE), false);
    }
    assert.equal(warnings.length, 0);

    // Because volunteerId/volunteerName/eta were removed, a new volunteer can
    // immediately win the same re-claim endpoint.
    const app = createApp({
      store,
      now: () => NOW,
      newId: (() => {
        let seq = 0;
        return () => `app-${++seq}`;
      })(),
      newCode: () => CODE,
      env: {},
      logger: { log() {}, warn() {} },
    });
    const reclaim = await app.handle({
      method: "POST",
      path: "/pickups/p-assigned/claim",
      body: {
        volunteerId: ARJUN.volunteerId,
        volunteerName: ARJUN.volunteerName,
        eta: "2026-12-18T18:25:00.000Z",
      },
    });
    assert.equal(reclaim.status, 200);
    assert.equal(reclaim.body.pickup.status, "Assigned");
    assert.equal(reclaim.body.pickup.volunteerId, ARJUN.volunteerId);
    assert.equal(reclaim.body.pickup.version, 4);
    assert.equal("code" in reclaim.body.pickup, false);
    assert.equal(JSON.stringify(reclaim.body).includes(CODE), false);

    // Next watchdog tick sees the fresh claim (future ETA) and leaves it alone.
    const second = await watchdog.run();
    assert.equal(second.reopenedPickups, 0);
    assert.equal(second.expiredPickups, 0);
    assert.equal(store.pickups.get("p-assigned").status, "Assigned");
  });

  it("expires instead of reopening when the listing cutoff has already passed", async () => {
    const store = createInMemoryStore();
    await store.putListing(
      makeListing("listing-past", { status: "claimed", pickupBy: PAST_CUTOFF })
    );
    await store.putPickup(
      makePickup("p-overdue", "listing-past", {
        status: "Assigned",
        version: 2,
        ...PRIYA,
        eta: "2026-12-18T17:00:00.000Z",
      })
    );

    const { watchdog, logs } = makeWatchdog({ store });
    const summary = await watchdog.run();

    assert.equal(summary.expiredPickups, 1);
    assert.equal(summary.reopenedPickups, 0);
    assert.equal(store.pickups.get("p-overdue").status, "Expired");
    assert.deepEqual(
      store.events.map((event) => event.type),
      ["EXPIRED"]
    );
    assert.equal(logs.length, 0);
  });

  it("sends Telegram nudges when configured and never aborts the run on Telegram errors", async () => {
    const store = createInMemoryStore();
    await store.putListing(makeListing("listing-1", { pickupBy: FUTURE_CUTOFF }));
    await store.putPickup(
      makePickup("p-one", "listing-1", {
        status: "Assigned",
        version: 2,
        ...PRIYA,
        eta: "2026-12-18T17:40:00.000Z",
      })
    );
    await store.putPickup(
      makePickup("p-two", "listing-1", {
        status: "EnRoute",
        version: 2,
        ...PRIYA,
        eta: "2026-12-18T17:41:00.000Z",
      })
    );

    const calls = [];
    const success = makeWatchdog({
      store,
      env: { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: "-100999" },
      telegramFetch: (url, init) => {
        calls.push({ url, init });
        return Promise.resolve({ ok: true, status: 200 });
      },
    });
    const summary = await success.watchdog.run();

    assert.equal(summary.reopenedPickups, 2);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.match(call.url, /api\.telegram\.org\/bot123:abc\/sendMessage$/);
      assert.equal(call.init.method, "POST");
      const payload = JSON.parse(call.init.body);
      assert.equal(payload.chat_id, "-100999");
      assert.match(payload.text, /Arjun/);
      assert.equal(payload.text.includes(CODE), false);
    }
    assert.equal(success.logs.length, 0);
    assert.equal(success.warnings.length, 0);

    // Rejecting and synchronously throwing Telegram transports never stop
    // the watchdog from reopening every overdue pickup.
    const store2 = createInMemoryStore();
    await store2.putListing(makeListing("listing-2", { pickupBy: FUTURE_CUTOFF }));
    await store2.putPickup(
      makePickup("p-reject", "listing-2", {
        status: "Assigned",
        version: 2,
        ...PRIYA,
        eta: "2026-12-18T17:40:00.000Z",
      })
    );
    await store2.putPickup(
      makePickup("p-throw", "listing-2", {
        status: "EnRoute",
        version: 2,
        ...PRIYA,
        eta: "2026-12-18T17:41:00.000Z",
      })
    );

    let attempt = 0;
    const failing = makeWatchdog({
      store: store2,
      env: { TELEGRAM_BOT_TOKEN: "tok", TELEGRAM_CHAT_ID: "chat" },
      telegramFetch: () => {
        attempt += 1;
        if (attempt === 1) return Promise.reject(new Error("telegram down"));
        throw new Error("telegram unreachable");
      },
    });
    const failedSummary = await failing.watchdog.run();

    assert.equal(failedSummary.reopenedPickups, 2);
    assert.equal(store2.pickups.get("p-reject").status, "Reopened");
    assert.equal(store2.pickups.get("p-throw").status, "Reopened");
    assert.equal(
      store2.events.filter((event) => event.type === "REOPENED_TIMEOUT").length,
      2
    );
    assert.equal(failing.warnings.length, 2);
    assert.match(
      failing.warnings.map((entry) => entry.join(" ")).join("\n"),
      /Telegram send failed/
    );
  });

  it("uses the drop cleanup clause and DynamoDB conditions that protect Delivered/Expired rows", async () => {
    assert.equal(DEFAULT_GRACE_MS, 10 * 60 * 1000);
    assert.equal(EXPIRE_LISTING_CONDITION, "#status = :open AND pickupBy <= :now");
    assert.equal(
      EXPIRE_PICKUP_CONDITION,
      "#status IN (:shelterClaimed, :assigned, :enRoute, :pickedUp, :reopened)"
    );
    assert.equal(
      EXPIRE_PICKUP_CONDITION.includes("Delivered"),
      false
    );
    assert.equal(EXPIRE_PICKUP_CONDITION.includes("Expired"), false);
    assert.equal(WATCHDOG_REOPEN_PICKUP_UPDATE, DROP_PICKUP_UPDATE);
    assert.match(WATCHDOG_REOPEN_PICKUP_UPDATE, /REMOVE volunteerId, volunteerName, eta/);
    assert.match(WATCHDOG_REOPEN_PICKUP_UPDATE, /SET #status = :reopened/);
    assert.match(WATCHDOG_REOPEN_PICKUP_UPDATE, /version = version \+ :one/);
    assert.match(WATCHDOG_REOPEN_PICKUP_CONDITION, new RegExp(DROP_PICKUP_CONDITION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(WATCHDOG_REOPEN_PICKUP_CONDITION, /eta <= :cutoff/);

    const sent = [];
    const client = {
      async send(command) {
        sent.push(command);
        return {};
      },
    };
    const store = createDynamoStore({
      listingsTable: "Listings",
      pickupsTable: "Pickups",
      eventsTable: "Events",
      client,
    });

    const event = {
      pickupId: "p1",
      sk: `${NOW}#evt`,
      type: "EXPIRED",
      actor: "watchdog",
      message: "expired",
      at: NOW,
    };

    assert.deepEqual(await store.expireListing({ id: "l1", now: NOW }), { ok: true });
    assert.equal(
      sent.at(-1).input.ConditionExpression,
      EXPIRE_LISTING_CONDITION
    );
    assert.equal(sent.at(-1).input.ExpressionAttributeValues[":expired"], "expired");

    assert.deepEqual(await store.expirePickup({ id: "p1", now: NOW, event }), {
      ok: true,
    });
    const expireTx = sent.at(-1).input.TransactItems;
    assert.equal(expireTx.length, 2);
    assert.equal(
      expireTx[0].Update.ConditionExpression,
      EXPIRE_PICKUP_CONDITION
    );
    assert.equal(expireTx[1].Put.Item.type, "EXPIRED");

    assert.deepEqual(
      await store.reopenTimedOutPickup({
        id: "p1",
        volunteerId: PRIYA.volunteerId,
        cutoff: "2026-12-18T17:55:00.000Z",
        now: NOW,
        event: { ...event, type: "REOPENED_TIMEOUT" },
      }),
      { ok: true }
    );
    const reopenTx = sent.at(-1).input.TransactItems;
    assert.equal(reopenTx[0].Update.ConditionExpression, WATCHDOG_REOPEN_PICKUP_CONDITION);
    assert.equal(reopenTx[0].Update.UpdateExpression, DROP_PICKUP_UPDATE);
    assert.equal(reopenTx[0].Update.ExpressionAttributeValues[":cutoff"], "2026-12-18T17:55:00.000Z");
    assert.equal(reopenTx[1].Put.Item.type, "REOPENED_TIMEOUT");

    // A lost condition race is reported as a no-op, not a crash.
    const failingClient = {
      async send() {
        const err = new Error("condition failed");
        err.name = "TransactionCanceledException";
        throw err;
      },
    };
    const failingStore = createDynamoStore({
      listingsTable: "Listings",
      pickupsTable: "Pickups",
      eventsTable: "Events",
      client: failingClient,
    });
    assert.deepEqual(
      await failingStore.expirePickup({ id: "p1", now: NOW, event }),
      { ok: false }
    );
    assert.deepEqual(
      await failingStore.reopenTimedOutPickup({
        id: "p1",
        volunteerId: PRIYA.volunteerId,
        cutoff: "2026-12-18T17:55:00.000Z",
        now: NOW,
        event,
      }),
      { ok: false }
    );
  });
});
