/**
 * Sweep-line historical capacity & slot-overlap audit.
 * Uses half-open intervals [start, end), processing releases before acquisitions at identical timestamps.
 */
export function auditHistoricalCapacity(offers, capacityLimit) {
  const riderEvents = new Map();
  const slotEvents = new Map();

  for (const o of offers) {
    const startMs = new Date(o.created_at).getTime();
    const endMs = o.resolved_at ? new Date(o.resolved_at).getTime() : Number.POSITIVE_INFINITY;

    if (!riderEvents.has(o.rider_id)) riderEvents.set(o.rider_id, []);
    riderEvents.get(o.rider_id).push({ t: startMs, delta: 1 });
    if (Number.isFinite(endMs)) {
      riderEvents.get(o.rider_id).push({ t: endMs, delta: -1 });
    }

    const slotKey = `${o.rider_id}:${o.slot_index}`;
    if (!slotEvents.has(slotKey)) slotEvents.set(slotKey, []);
    slotEvents.get(slotKey).push({ t: startMs, delta: 1 });
    if (Number.isFinite(endMs)) {
      slotEvents.get(slotKey).push({ t: endMs, delta: -1 });
    }
  }

  let maxConcurrentPerRider = 0;
  let capacityViolations = 0;
  for (const events of riderEvents.values()) {
    events.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.delta - b.delta));
    let cur = 0;
    for (const ev of events) {
      cur += ev.delta;
      if (cur > maxConcurrentPerRider) maxConcurrentPerRider = cur;
      if (cur > capacityLimit) capacityViolations++;
    }
  }

  let overlappingSlotReservations = 0;
  for (const events of slotEvents.values()) {
    events.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.delta - b.delta));
    let cur = 0;
    for (const ev of events) {
      cur += ev.delta;
      if (cur > 1) overlappingSlotReservations++;
    }
  }

  return {
    maxConcurrentPerRider,
    capacityViolations,
    overlappingSlotReservations,
  };
}

export async function runDatabaseIntegrityAudit(pool, orderIds, riderIds, capacityLimit) {
  if (orderIds.length === 0) {
    throw new Error('Cannot audit empty orderIds');
  }

  const { rows: orderStats } = await pool.query(
    `SELECT
       COUNT(*)::int AS total_orders,
       COUNT(*) FILTER (WHERE status = 'DELIVERED')::int AS delivered_orders,
       COUNT(*) FILTER (WHERE status = 'DELIVERED' AND payment_status != 'SUCCEEDED')::int AS delivered_unpaid
     FROM orders
     WHERE id = ANY($1::uuid[])`,
    [orderIds],
  );

  const { rows: dupPayments } = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM (
       SELECT order_id FROM payment_events
       WHERE order_id = ANY($1::uuid[]) AND status = 'SUCCEEDED'
       GROUP BY order_id HAVING COUNT(*) > 1
     ) t`,
    [orderIds],
  );

  const { rows: doubleAssignments } = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM (
       SELECT order_id FROM rider_offers
       WHERE order_id = ANY($1::uuid[]) AND accepted_at IS NOT NULL
       GROUP BY order_id HAVING COUNT(*) > 1
     ) t`,
    [orderIds],
  );

  const { rows: lateAccepts } = await pool.query(
    `SELECT COUNT(*)::int AS cnt
     FROM rider_offers
     WHERE order_id = ANY($1::uuid[]) AND accepted_at IS NOT NULL AND accepted_at >= expires_at`,
    [orderIds],
  );

  const { rows: leakedOffers } = await pool.query(
    `SELECT COUNT(*)::int AS cnt
     FROM rider_offers ro
     JOIN orders o ON o.id = ro.order_id
     WHERE o.id = ANY($1::uuid[]) AND o.status = 'DELIVERED' AND ro.status IN ('PENDING', 'ACCEPTED')`,
    [orderIds],
  );

  const { rows: activeJobs } = await pool.query(
    `SELECT COUNT(*)::int AS cnt
     FROM dispatch_jobs dj
     JOIN orders o ON o.id = dj.order_id
     WHERE o.id = ANY($1::uuid[]) AND o.status = 'DELIVERED' AND dj.status = 'PENDING'`,
    [orderIds],
  );

  const { rows: offerRows } = await pool.query(
    `SELECT
       ro.order_id,
       ro.rider_id,
       ro.slot_id AS slot_index,
       ro.status,
       ro.accepted_at,
       ro.expires_at,
       ro.created_at,
       COALESCE(
         CASE WHEN ro.status IN ('EXPIRED', 'REJECTED') THEN ro.expires_at ELSE NULL END,
         CASE WHEN ro.status IN ('COMPLETED', 'CANCELLED') THEN o.updated_at ELSE NULL END
       ) AS resolved_at
     FROM rider_offers ro
     JOIN orders o ON o.id = ro.order_id
     WHERE ro.order_id = ANY($1::uuid[])`,
    [orderIds],
  );

  const { rows: locationRows } = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM rider_locations WHERE rider_id = ANY($1::uuid[])`,
    [riderIds],
  );

  const { rows: dbStageLatencies } = await pool.query(
    `SELECT
       EXTRACT(EPOCH FROM (MIN(ro.created_at) - MIN(ev.created_at))) * 1000 AS ready_to_first_offer_ms,
       EXTRACT(EPOCH FROM (MIN(ro.accepted_at) - MIN(ev.created_at))) * 1000 AS ready_to_assign_ms
     FROM orders o
     JOIN order_events ev ON ev.order_id = o.id AND ev.event_type = 'ORDER_READY'
     JOIN rider_offers ro ON ro.order_id = o.id
     WHERE o.id = ANY($1::uuid[])
     GROUP BY o.id`,
    [orderIds],
  );

  const { rows: dispatchStats } = await pool.query(
    `SELECT
       COALESCE(SUM(retry_count), 0)::int AS total_retries
     FROM dispatch_jobs
     WHERE order_id = ANY($1::uuid[])`,
    [orderIds],
  );

  const offerCounts = {
    totalOffersCreated: offerRows.length,
    pendingOffers: offerRows.filter((r) => r.status === 'PENDING').length,
    acceptedOffers: offerRows.filter((r) => r.status === 'ACCEPTED').length,
    completedOffers: offerRows.filter((r) => r.status === 'COMPLETED').length,
    expiredOffers: offerRows.filter((r) => r.status === 'EXPIRED').length,
    rejectedOffers: offerRows.filter((r) => r.status === 'REJECTED').length,
    cancelledOffers: offerRows.filter((r) => r.status === 'CANCELLED').length,
    historicallyAcceptedOffers: offerRows.filter((r) => r.accepted_at !== null).length,
  };

  const assignedSlotCounts = new Map();
  for (const r of offerRows) {
    if (r.accepted_at !== null) {
      const k = `${r.rider_id}:${r.slot_index}`;
      assignedSlotCounts.set(k, (assignedSlotCounts.get(k) ?? 0) + 1);
    }
  }
  const distinctSlotsEverAssigned = assignedSlotCounts.size;
  const distinctSlotsReused = [...assignedSlotCounts.values()].filter((c) => c > 1).length;
  const totalAssignmentReuseOperations = [...assignedSlotCounts.values()].reduce(
    (sum, c) => sum + Math.max(c - 1, 0),
    0,
  );
  const maximumAssignmentsOnOneSlot =
    assignedSlotCounts.size > 0 ? Math.max(...assignedSlotCounts.values()) : 0;

  const readyToFirstOfferMs = dbStageLatencies
    .map((r) => Number(r.ready_to_first_offer_ms))
    .filter((n) => Number.isFinite(n) && n >= 0);

  const capacityAudit = auditHistoricalCapacity(offerRows, capacityLimit);
  const stats = orderStats[0];

  return {
    totalOrders: stats.total_orders,
    deliveredOrders: stats.delivered_orders,
    deliveredUnpaid: stats.delivered_unpaid,
    duplicatePayments: dupPayments[0].cnt,
    doubleAssignments: doubleAssignments[0].cnt,
    lateAcceptances: lateAccepts[0].cnt,
    leakedOffersOnDelivered: leakedOffers[0].cnt,
    activeJobsOnDelivered: activeJobs[0].cnt,
    riderLocationRows: locationRows[0].cnt,
    dispatchRetries: dispatchStats[0].total_retries,
    ...offerCounts,
    distinctSlotsEverAssigned,
    distinctSlotsReused,
    totalAssignmentReuseOperations,
    maximumAssignmentsOnOneSlot,
    readyToFirstOfferMs,
    ...capacityAudit,
  };
}
