// Shared DynamoDB UpdateItem clauses for pickup dropout writes. Keeping them
// as constants makes the exact conditional contract easy to test without AWS.
export const DROP_PICKUP_CONDITION =
  "volunteerId = :volunteerId AND #status IN (:assigned, :enRoute)";

export const DROP_PICKUP_UPDATE =
  "SET #status = :reopened, version = version + :one, updatedAt = :now REMOVE volunteerId, volunteerName, eta";
