import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDynamoStore } from "../src/store.mjs";

function transactionError(codes) {
  const error = new Error(
    `Transaction cancelled, please refer cancellation reasons for specific reasons [${codes.join(", ")}]`
  );
  error.name = "TransactionCanceledException";
  return error;
}

function makeStore({ transactionError: failure, listing, pickup } = {}) {
  const sent = [];
  const client = {
    async send(command) {
      sent.push(command);
      if (command.constructor.name === "TransactWriteCommand" && failure) {
        throw failure;
      }
      if (command.constructor.name === "GetCommand") {
        if (command.input.TableName === "Listings") return { Item: listing ?? null };
        return { Item: pickup ?? null };
      }
      if (command.constructor.name === "UpdateCommand") {
        return { Attributes: { ...listing, status: "claimed" } };
      }
      return {};
    },
  };
  return {
    sent,
    store: createDynamoStore({
      listingsTable: "Listings",
      pickupsTable: "Pickups",
      eventsTable: "Events",
      client,
    }),
  };
}

const event = {
  pickupId: "pickup-1",
  sk: "2026-12-18T17:10:00.000Z#event-1",
  type: "SHELTER_CLAIMED",
  actor: "shelter-asha",
  message: "Asha reserved 20 meals.",
  at: "2026-12-18T17:10:00.000Z",
};

describe("DynamoDB handoff transaction writes", () => {
  it("atomically reserves stock and creates the pickup and shelter event", async () => {
    const listing = { id: "listing-1", remaining: 50, status: "open" };
    const { store, sent } = makeStore({ listing });
    const pickup = { id: "pickup-1", listingId: listing.id, status: "ShelterClaimed" };

    const result = await store.reserveListingStock({
      id: listing.id,
      quantity: 20,
      now: "2026-12-18T17:10:00.000Z",
      pickup,
      event,
    });

    assert.equal(result.ok, true);
    const command = sent.find((item) => item.constructor.name === "TransactWriteCommand");
    assert.ok(command);
    assert.equal(command.input.TransactItems.length, 3);
    assert.match(command.input.TransactItems[0].Update.ConditionExpression, /remaining >= :qty/);
    assert.equal(command.input.TransactItems[1].Put.TableName, "Pickups");
    assert.deepEqual(command.input.TransactItems[1].Put.Item, pickup);
    assert.equal(command.input.TransactItems[2].Put.TableName, "Events");
    assert.equal(command.input.TransactItems[2].Put.Item.type, "SHELTER_CLAIMED");
  });

  it("distinguishes insufficient stock from an expired listing on transaction condition failure", async () => {
    const now = "2026-12-18T17:10:00.000Z";
    const { store: openStore } = makeStore({
      transactionError: transactionError(["ConditionalCheckFailed", "None", "None"]),
      listing: { id: "listing-1", remaining: 5, status: "open", pickupBy: "2026-12-18T18:00:00.000Z" },
    });
    const common = { id: "listing-1", quantity: 20, now, pickup: {}, event };
    assert.equal((await openStore.reserveListingStock(common)).reason, "INSUFFICIENT_STOCK");

    const { store: closedStore } = makeStore({
      transactionError: transactionError(["ConditionalCheckFailed", "None", "None"]),
      listing: { id: "listing-1", remaining: 5, status: "claimed", pickupBy: "2026-12-18T18:00:00.000Z" },
    });
    assert.equal((await closedStore.reserveListingStock(common)).reason, "LISTING_EXPIRED");
  });

  it("does not misclassify pickup or event Put conflicts as stock conflicts", async () => {
    const { store } = makeStore({
      transactionError: transactionError(["None", "ConditionalCheckFailed", "None"]),
      listing: { id: "listing-1", remaining: 50, status: "open" },
    });
    await assert.rejects(
      store.reserveListingStock({ id: "listing-1", quantity: 20, now: "now", pickup: {}, event }),
      { name: "TransactionCanceledException" }
    );
  });

  it("atomically claims a pickup and appends VOLUNTEER_CLAIMED", async () => {
    const pickup = { id: "pickup-1", status: "Assigned", volunteerId: "volunteer-priya" };
    const { store, sent } = makeStore({ pickup });
    const result = await store.claimPickup({
      id: pickup.id,
      volunteerId: "volunteer-priya",
      volunteerName: "Priya",
      eta: "2026-12-18T17:35:00.000Z",
      now: "2026-12-18T17:10:00.000Z",
      event: { ...event, type: "VOLUNTEER_CLAIMED" },
    });
    assert.equal(result.ok, true);
    const command = sent.find((item) => item.constructor.name === "TransactWriteCommand");
    assert.equal(command.input.TransactItems.length, 2);
    assert.match(command.input.TransactItems[0].Update.ConditionExpression, /attribute_not_exists\(volunteerId\)/);
    assert.equal(command.input.TransactItems[1].Put.Item.type, "VOLUNTEER_CLAIMED");
  });

  it("atomically drops and removes volunteer fields with its event", async () => {
    const pickup = { id: "pickup-1", status: "Reopened" };
    const { store, sent } = makeStore({ pickup });
    const result = await store.dropPickup({
      id: pickup.id,
      volunteerId: "volunteer-priya",
      now: "2026-12-18T17:10:00.000Z",
      event: { ...event, type: "DROPPED" },
    });
    assert.equal(result.ok, true);
    const command = sent.find((item) => item.constructor.name === "TransactWriteCommand");
    assert.equal(command.input.TransactItems.length, 2);
    assert.match(command.input.TransactItems[0].Update.UpdateExpression, /REMOVE volunteerId, volunteerName, eta/);
    assert.equal(command.input.TransactItems[1].Put.Item.type, "DROPPED");
  });
});
