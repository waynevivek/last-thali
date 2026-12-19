// Shared DynamoDB UpdateItem clauses for pickup dropout writes. Keeping them
// as constants makes the exact conditional contract easy to test without AWS.
export const DROP_PICKUP_CONDITION =
  "volunteerId = :volunteerId AND #status IN (:assigned, :enRoute)";

export const DROP_PICKUP_UPDATE =
  "SET #status = :reopened, version = version + :one, updatedAt = :now REMOVE volunteerId, volunteerName, eta";

// Watchdog timeout reopen reuses the exact drop cleanup (REMOVE volunteerId,
// volunteerName, eta) and additionally guards against stale scans by checking
// that the observed ETA is still past the grace cutoff.
export const WATCHDOG_REOPEN_PICKUP_CONDITION =
  `${DROP_PICKUP_CONDITION} AND eta <= :cutoff`;

export const WATCHDOG_REOPEN_PICKUP_UPDATE = DROP_PICKUP_UPDATE;

// Only open listings past pickupBy may be expired; claimed/expired rows are safe.
export const EXPIRE_LISTING_CONDITION =
  "#status = :open AND pickupBy <= :now";

// Never overwrite Delivered or already-Expired pickups.
export const EXPIRE_PICKUP_CONDITION =
  "#status IN (:shelterClaimed, :assigned, :enRoute, :pickedUp, :reopened)";
