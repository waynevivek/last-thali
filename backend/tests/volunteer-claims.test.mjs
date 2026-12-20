import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";
import { createAwsBriefWriter } from "../src/briefAws.mjs";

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

    // Mirrors DynamoDB's conditional UpdateItem:
    // attribute_not_exists(volunteerId) AND #status IN (:shelterClaimed, :reopened).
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

describe("LastThali volunteer claim race (Ticket #4)", () => {
  const NOW = "2026-12-18T17:10:00.000Z";
  const ETA = "2026-12-18T17:35:00.000Z";
  const CODE = "0427";

  function makeApp(options = {}) {
    let seq = 0;
    const store = createInMemoryStore();
    const app = createApp({
      store,
      now: () => NOW,
      newId: () => `id-${++seq}`,
      newCode: () => CODE,
      ...options,
    });
    return { app, store };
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

  async function postVolunteerClaim(app, pickupId, body) {
    return app.handle({
      method: "POST",
      path: `/pickups/${pickupId}/claim`,
      body,
    });
  }

  const PRIYA = {
    volunteerId: "volunteer-priya",
    volunteerName: "Priya",
    eta: ETA,
  };

  it("lets a volunteer win, strips code, logs an event, and returns the cached fallback brief", async () => {
    const { app, store } = makeApp();
    const { listing, pickup } = await seedPickup(app);

    // New pickups must not store volunteerId (not even null) so the DynamoDB
    // condition attribute_not_exists(volunteerId) succeeds.
    const before = store.pickups.get(pickup.id);
    assert.equal("volunteerId" in before, false);
    assert.equal("volunteerName" in before, false);
    assert.equal("eta" in before, false);
    assert.equal(before.version, 1);

    const res = await postVolunteerClaim(app, pickup.id, PRIYA);

    assert.equal(res.status, 200);
    assert.equal(res.body.pickup.status, "Assigned");
    assert.equal(res.body.pickup.volunteerId, "volunteer-priya");
    assert.equal(res.body.pickup.volunteerName, "Priya");
    assert.equal(res.body.pickup.eta, ETA);
    assert.equal(res.body.pickup.version, 2);
    assert.equal(res.body.pickup.updatedAt, NOW);
    assert.equal("code" in res.body.pickup, false);
    assert.equal("shelterId" in res.body.pickup, false);
    assert.equal(JSON.stringify(res.body.pickup).includes(CODE), false);

    assert.equal(res.body.brief.cached, true);
    assert.equal(res.body.brief.audioUrl, null);
    assert.match(res.body.brief.text, /30 sealed veg meals/);
    assert.match(res.body.brief.text, /Royal Orchid Lawn/);
    assert.match(res.body.brief.text, /Ask for Ramesh/);
    assert.match(res.body.brief.text, /Cutoff 12:15 AM IST\./);
    assert.match(res.body.brief.text, /4-digit code/);
    assert.equal(res.body.brief.text.includes("2026-12-18T18:45:00.000Z"), false);
    assert.equal(JSON.stringify(res.body.brief).includes(CODE), false);

    // Server still stores the code and appended the VOLUNTEER_CLAIMED event.
    assert.equal(store.pickups.get(pickup.id).code, CODE);
    const volunteerEvents = store.events.filter(
      (e) => e.type === "VOLUNTEER_CLAIMED"
    );
    assert.equal(volunteerEvents.length, 1);
    assert.equal(volunteerEvents[0].pickupId, pickup.id);
    assert.equal(volunteerEvents[0].actor, "volunteer-priya");
    assert.equal(volunteerEvents[0].at, NOW);
    assert.match(volunteerEvents[0].sk, new RegExp(`^${NOW}#`));
    assert.match(volunteerEvents[0].message, /ETA 11:05 PM IST\./);
    assert.equal(volunteerEvents[0].message.includes(ETA), false);
    assert.equal(store.events.length, 2);

    // Owning shelter can still see its code after the volunteer claims.
    const shelterList = await app.handle({
      method: "GET",
      path: "/pickups",
      query: { shelterId: "shelter-asha" },
    });
    assert.equal(shelterList.body.pickups[0].code, CODE);
    assert.equal(listing.id, shelterList.body.pickups[0].listingId);
  });

  it("selects exactly one winner under contention and returns winner + ETA to losers", async () => {
    const { app, store } = makeApp();
    const { pickup } = await seedPickup(app);

    const contenders = ["Priya", "Arjun", "Neha", "Kabir", "Ravi"].map(
      (name) => ({
        volunteerId: `volunteer-${name.toLowerCase()}`,
        volunteerName: name,
        eta: ETA,
      })
    );

    const results = await Promise.all(
      contenders.map((body) => postVolunteerClaim(app, pickup.id, body))
    );

    const wins = results.filter((r) => r.status === 200);
    const losses = results.filter((r) => r.status === 409);
    assert.equal(wins.length, 1);
    assert.equal(losses.length, 4);

    const winner = wins[0].body.pickup;
    assert.equal(winner.status, "Assigned");
    assert.equal("code" in winner, false);
    assert.equal(JSON.stringify(wins[0].body).includes(CODE), false);

    for (const loss of losses) {
      assert.equal(loss.body.error, "ALREADY_CLAIMED");
      assert.deepEqual(loss.body.winner, {
        volunteerId: winner.volunteerId,
        name: winner.volunteerName,
      });
      assert.equal(loss.body.eta, ETA);
      assert.equal(loss.body.status, "Assigned");
      assert.match(loss.body.message, /Too late:/);
      assert.match(loss.body.message, /ETA 11:05 PM IST\./);
      assert.equal(loss.body.message.includes(ETA), false);
      assert.match(loss.body.message, new RegExp(winner.volunteerName));
      assert.equal("code" in loss.body, false);
      assert.equal(JSON.stringify(loss.body).includes(CODE), false);
    }

    assert.equal(store.pickups.get(pickup.id).version, 2);
    assert.equal(
      store.events.filter((e) => e.type === "VOLUNTEER_CLAIMED").length,
      1
    );
  });

  it("returns 409 INVALID_STATUS with a null winner when pickup is not claimable", async () => {
    const { app, store } = makeApp();
    const { pickup } = await seedPickup(app);
    const stored = store.pickups.get(pickup.id);
    stored.status = "Expired";
    delete stored.volunteerId;

    const res = await postVolunteerClaim(app, pickup.id, PRIYA);

    assert.equal(res.status, 409);
    assert.equal(res.body.error, "INVALID_STATUS");
    assert.equal(res.body.winner, null);
    assert.equal(res.body.eta, null);
    assert.equal(res.body.status, "Expired");
    assert.equal(store.events.length, 1);
    assert.equal(store.pickups.get(pickup.id).version, 1);
  });

  it("validates claim payloads and returns 404 for unknown pickups", async () => {
    const { app } = makeApp();
    const { pickup } = await seedPickup(app);

    for (const body of [
      { volunteerName: "Priya", eta: ETA },
      { volunteerId: "volunteer-priya", eta: ETA },
      { volunteerId: " ", volunteerName: "Priya", eta: ETA },
      { volunteerId: "volunteer-priya", volunteerName: "Priya" },
      {
        volunteerId: "volunteer-priya",
        volunteerName: "Priya",
        eta: "tomorrow",
      },
    ]) {
      const res = await postVolunteerClaim(app, pickup.id, body);
      assert.equal(res.status, 400);
      assert.equal(res.body.error, "VALIDATION_ERROR");
    }

    const missing = await postVolunteerClaim(app, "nope", PRIYA);
    assert.equal(missing.status, 404);
  });

  it("falls back to the cached template brief when live brief generation errors or exceeds the cap", async () => {
    // Throwing writer
    const throwing = makeApp({
      briefWriter: async () => {
        throw new Error("Bedrock unavailable");
      },
    });
    const s1 = await seedPickup(throwing.app);
    const errorRes = await postVolunteerClaim(throwing.app, s1.pickup.id, PRIYA);
    assert.equal(errorRes.status, 200);
    assert.equal(errorRes.body.brief.cached, true);
    assert.equal(errorRes.body.brief.audioUrl, null);

    // Slow writer that never resolves: must return inside the cap.
    const slow = makeApp({
      briefWriter: () => new Promise(() => {}),
      briefTimeoutMs: 20,
    });
    const s2 = await seedPickup(slow.app);
    const startedAt = Date.now();
    const timeoutRes = await postVolunteerClaim(slow.app, s2.pickup.id, PRIYA);
    const elapsed = Date.now() - startedAt;
    assert.equal(timeoutRes.status, 200);
    assert.equal(timeoutRes.body.brief.cached, true);
    assert.match(timeoutRes.body.brief.text, /sealed veg meals/);
    assert.ok(elapsed < 1000, `expected fast fallback, took ${elapsed}ms`);

    // Invalid writer output also falls back.
    const empty = makeApp({
      briefWriter: async () => ({ text: "  ", audioUrl: "" }),
    });
    const s3 = await seedPickup(empty.app);
    const emptyRes = await postVolunteerClaim(empty.app, s3.pickup.id, PRIYA);
    assert.equal(emptyRes.body.brief.cached, true);
  });

  it("returns a typed fallback brief with a null audio URL when fallback signing fails", async () => {
    const { app } = makeApp({
      briefWriter: async () => {
        throw new Error("Bedrock unavailable");
      },
      fallbackAudioUrl: async () => {
        throw new Error("S3 signing unavailable");
      },
    });
    const { pickup } = await seedPickup(app);

    const response = await postVolunteerClaim(app, pickup.id, PRIYA);

    assert.equal(response.status, 200);
    assert.equal(response.body.brief.cached, true);
    assert.equal(response.body.brief.audioUrl, null);
    assert.match(response.body.brief.text, /sealed veg meals/);
  });

  it("uses live brief output when the writer succeeds and never hands it the code", async () => {
    let received = null;
    const { app } = makeApp({
      briefWriter: async ({ pickup, listing }) => {
        received = { pickup, listing };
        return {
          text: "Live Hinglish brief",
          audioUrl: "https://cdn.example/briefs/pickup-1.mp3",
        };
      },
    });
    const { pickup } = await seedPickup(app);

    const res = await postVolunteerClaim(app, pickup.id, PRIYA);

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.brief, {
      text: "Live Hinglish brief",
      audioUrl: "https://cdn.example/briefs/pickup-1.mp3",
      cached: false,
    });
    assert.equal("code" in received.pickup, false);
    assert.equal(JSON.stringify(received.pickup).includes(CODE), false);
    assert.equal(received.listing.address, "Royal Orchid Lawn, Gate 2, Rohini");
  });

  it("returns a cached 200 brief on Polly, S3, or bucket configuration errors", async () => {
    for (const failingService of ["polly", "s3", "bucket"]) {
      const briefWriter = createAwsBriefWriter({
        bucket: failingService === "bucket" ? "" : "last-thali-audio",
        bedrockClient: {
          async send() {
            return {
              output: {
                message: {
                  content: [
                    {
                      text:
                        "Gate 2 par aaiye; cutoff 12:15 AM IST hai.\n" +
                        "Sealed veg boxes check karein aur code confirm karein.",
                    },
                  ],
                },
              },
            };
          },
        },
        pollyClient: {
          async send() {
            if (failingService === "polly") {
              throw new Error("Polly unavailable");
            }
            return { AudioStream: Buffer.from("mp3") };
          },
        },
        s3Client: {
          async send() {
            if (failingService === "s3") throw new Error("S3 unavailable");
            return {};
          },
        },
        signGetObjectUrl: async (_client, command) =>
          `https://audio.example/${command.input.Key}`,
      });
      const { app } = makeApp({
        briefWriter,
        fallbackAudioUrl: briefWriter.fallbackAudioUrl,
      });
      const { pickup } = await seedPickup(app);

      const response = await postVolunteerClaim(app, pickup.id, PRIYA);

      assert.equal(response.status, 200, `${failingService} failure must not lose a claim`);
      assert.equal(response.body.brief.cached, true);
      if (failingService === "bucket") {
        assert.equal(response.body.brief.audioUrl, null);
      } else {
        assert.match(response.body.brief.audioUrl, /pickup-brief-fallback\.mp3$/);
      }
      assert.match(response.body.brief.text, /sealed veg meals/);
    }
  });

  it("still returns live Polly audio for the deterministic brief when Bedrock fails", async () => {
    let pollyCalls = 0;
    const briefWriter = createAwsBriefWriter({
      bucket: "last-thali-audio",
      bedrockClient: {
        async send() {
          throw new Error("Operation not allowed");
        },
      },
      pollyClient: {
        async send() {
          pollyCalls += 1;
          return { AudioStream: Buffer.from("mp3") };
        },
      },
      s3Client: { async send() { return {}; } },
      signGetObjectUrl: async (_client, command) =>
        `https://audio.example/${command.input.Key}`,
    });
    const { app } = makeApp({
      briefWriter,
      fallbackAudioUrl: briefWriter.fallbackAudioUrl,
    });
    const { pickup } = await seedPickup(app);

    const response = await postVolunteerClaim(app, pickup.id, PRIYA);

    assert.equal(response.status, 200);
    assert.equal(pollyCalls, 1);
    assert.equal(response.body.brief.cached, false);
    assert.match(response.body.brief.audioUrl, /\/briefs\/.+\.mp3$/);
    assert.equal(
      response.body.brief.audioUrl.includes("pickup-brief-fallback"),
      false
    );
    assert.match(response.body.brief.text, /Cutoff 12:15 AM IST\./);
    assert.equal(
      response.body.brief.text.includes("2026-12-18T18:45:00.000Z"),
      false
    );
  });

  it("returns a cached brief at the default 4-second cap and aborts the live writer", async () => {
    let writerTimer;
    let wasAborted = false;
    const { app } = makeApp({
      briefWriter: ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            wasAborted = true;
          });
          writerTimer = setTimeout(
            () =>
              resolve({
                text: "A late brief.\nToo late to use.",
                audioUrl: "https://audio.example/late.mp3",
              }),
            10_000
          );
        }),
    });
    const { pickup } = await seedPickup(app);
    const startedAt = Date.now();

    const response = await postVolunteerClaim(app, pickup.id, PRIYA);
    const elapsed = Date.now() - startedAt;
    clearTimeout(writerTimer);

    assert.equal(response.status, 200);
    assert.equal(response.body.brief.cached, true);
    assert.equal(wasAborted, true);
    assert.ok(elapsed < 4_800, `expected the 4s cap, took ${elapsed}ms`);
  });

  it("never leaks code in GET /pickups volunteer-scoped responses", async () => {
    const { app } = makeApp();
    const { pickup } = await seedPickup(app);
    await postVolunteerClaim(app, pickup.id, PRIYA);

    for (const query of [
      { volunteerId: "volunteer-priya" },
      {},
      { status: "Assigned" },
    ]) {
      const res = await app.handle({ method: "GET", path: "/pickups", query });
      assert.equal(res.status, 200);
      assert.equal(res.body.pickups.length, 1);
      assert.equal("code" in res.body.pickups[0], false);
      assert.equal("shelterId" in res.body.pickups[0], false);
      assert.equal(JSON.stringify(res.body).includes(CODE), false);
    }
  });
});
