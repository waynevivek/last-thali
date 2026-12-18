import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DROP_PICKUP_CONDITION,
  DROP_PICKUP_UPDATE,
} from "../src/pickupWrites.mjs";

describe("DynamoDB drop write contract (Ticket #6)", () => {
  it("checks ownership + droppable statuses and removes volunteer fields so re-claim passes", () => {
    assert.equal(
      DROP_PICKUP_CONDITION,
      "volunteerId = :volunteerId AND #status IN (:assigned, :enRoute)"
    );
    assert.match(DROP_PICKUP_UPDATE, /REMOVE volunteerId, volunteerName, eta/);
    assert.match(DROP_PICKUP_UPDATE, /SET #status = :reopened/);
    assert.match(DROP_PICKUP_UPDATE, /version = version \+ :one/);
    assert.doesNotMatch(DROP_PICKUP_UPDATE, /volunteerId =/);
  });
});
