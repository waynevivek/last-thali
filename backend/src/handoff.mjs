const STATUS_PATH = /^\/pickups\/([^/]+)\/status$/;

const EVENT_BY_STATUS = {
  EnRoute: "EN_ROUTE",
  PickedUp: "PICKED_UP",
  Delivered: "DELIVERED",
};

function json(status, body) {
  return { status, body };
}

function stripCode(pickup) {
  const { code: _code, shelterId: _shelterId, ...rest } = pickup;
  return rest;
}

function ownsPickup(pickup, role, actorId) {
  return role === "volunteer"
    ? pickup.volunteerId === actorId
    : pickup.shelterId === actorId;
}

function canTransition(current, target) {
  if (target === "EnRoute") return current === "Assigned";
  if (target === "PickedUp") {
    return current === "Assigned" || current === "EnRoute";
  }
  if (target === "Delivered") return current === "PickedUp";
  return false;
}

function transitionConflict(error, status) {
  // These envelopes intentionally contain no pickup fields, especially `code`.
  return json(409, { error, status });
}

export function createHandoffController({ store, now, newId }) {
  async function updateStatus(pickupId, body) {
    const request =
      body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const actorId =
      typeof request.actorId === "string" ? request.actorId.trim() : "";
    const role = request.role;
    const target = request.status;

    if (
      !actorId ||
      (role !== "volunteer" && role !== "shelter") ||
      !Object.hasOwn(EVENT_BY_STATUS, target)
    ) {
      return json(400, {
        error: "VALIDATION_ERROR",
        message: "actorId, a supported role, and a target status are required.",
      });
    }

    const current = await store.getPickup(pickupId);
    if (!current) {
      return json(404, { error: "NOT_FOUND", message: "Pickup not found." });
    }
    if (!ownsPickup(current, role, actorId)) {
      return transitionConflict("NOT_OWNER", current.status);
    }
    if (!canTransition(current.status, target)) {
      return transitionConflict("INVALID_TRANSITION", current.status);
    }

    const at = now();
    const event = {
      pickupId,
      sk: `${at}#${newId()}`,
      type: EVENT_BY_STATUS[target],
      actor: actorId,
      message: `${role === "volunteer" ? "Volunteer" : "Shelter"} marked pickup ${target}.`,
      at,
    };

    const result = await store.transitionPickupStatus({
      id: pickupId,
      actorId,
      role,
      status: target,
      // Missing and malformed codes still take the conditional update path;
      // they cannot match a stored 4-digit code and are reported as INVALID_CODE.
      code: typeof request.code === "string" ? request.code : "",
      now: at,
      event,
    });

    if (!result.ok) {
      const latest = result.pickup ?? (await store.getPickup(pickupId));
      if (!latest) {
        return json(404, { error: "NOT_FOUND", message: "Pickup not found." });
      }
      if (!ownsPickup(latest, role, actorId)) {
        return transitionConflict("NOT_OWNER", latest.status);
      }
      if (!canTransition(latest.status, target)) {
        return transitionConflict("INVALID_TRANSITION", latest.status);
      }
      if (target === "Delivered" && latest.status === "PickedUp") {
        return transitionConflict("INVALID_CODE", latest.status);
      }
      return transitionConflict("INVALID_TRANSITION", latest.status);
    }

    const pickup = role === "volunteer" ? stripCode(result.pickup) : result.pickup;
    return json(200, { pickup });
  }

  async function getImpact() {
    const [pickups, events] = await Promise.all([
      store.listPickups(),
      store.listEvents(),
    ]);
    const delivered = pickups.filter((pickup) => pickup.status === "Delivered");
    const rerouteEvents = events.filter(
      (event) => event.type === "DROPPED" || event.type === "REOPENED_TIMEOUT"
    );
    const uniqueReroutes = new Set(
      rerouteEvents.map((event) => `${event.pickupId}#${event.sk}`)
    );

    return json(200, {
      mealsRescued: delivered.reduce(
        (total, pickup) => total + (Number.isFinite(pickup.quantity) ? pickup.quantity : 0),
        0
      ),
      sheltersServed: new Set(
        delivered.map((pickup) => pickup.shelterId).filter(Boolean)
      ).size,
      pickupsCompleted: delivered.length,
      reroutes: uniqueReroutes.size,
    });
  }

  return { updateStatus, getImpact };
}

export function matchStatusPath(path) {
  return STATUS_PATH.exec(path);
}
