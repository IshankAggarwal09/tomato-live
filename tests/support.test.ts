import { describe, it, expect } from 'vitest';
import { classifyOrderDelay } from '../src/modules/support/delayClassifier.js';
import {
  isSupportedOrderQuestion,
  selectToolsDeterministically,
} from '../src/modules/support/support.fallback.js';

describe('delayClassifier', () => {
  const now = new Date('2026-12-25T12:00:00.000Z');
  const minsAgo = (m: number) => new Date(now.getTime() - m * 60_000);

  it('classifies PAYMENT_PENDING when payment_status is not SUCCEEDED', () => {
    const res = classifyOrderDelay({
      status: 'PLACED',
      payment_status: 'PENDING',
      created_at: minsAgo(10),
      paid_at: null,
      accepted_at: null,
      ready_at: null,
      assigned_at: null,
      picked_up_at: null,
      assigned_rider_id: null,
      rider_online: false,
      expired_offers_count: 0,
      now,
    });
    expect(res.delay_reason).toBe('PAYMENT_PENDING');
  });

  it('classifies RESTAURANT_ACCEPTANCE_DELAY, RESTAURANT_PREPARATION_DELAY, RIDER_ASSIGNMENT_DELAY, OFFER_EXPIRED, RIDER_OFFLINE, PICKUP_DELAY, NO_DELAY, and UNKNOWN', () => {
    expect(
      classifyOrderDelay({
        status: 'PLACED',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(10),
        paid_at: minsAgo(5),
        accepted_at: null,
        ready_at: null,
        assigned_at: null,
        picked_up_at: null,
        assigned_rider_id: null,
        rider_online: false,
        expired_offers_count: 0,
        now,
      }).delay_reason,
    ).toBe('RESTAURANT_ACCEPTANCE_DELAY');

    // Delayed payment followed by recent payment confirmation -> NO_DELAY
    expect(
      classifyOrderDelay({
        status: 'PLACED',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(10),
        paid_at: minsAgo(1),
        accepted_at: null,
        ready_at: null,
        assigned_at: null,
        picked_up_at: null,
        assigned_rider_id: null,
        rider_online: false,
        expired_offers_count: 0,
        now,
      }).delay_reason,
    ).toBe('NO_DELAY');

    expect(
      classifyOrderDelay({
        status: 'ACCEPTED',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(20),
        paid_at: minsAgo(19),
        accepted_at: minsAgo(18),
        ready_at: null,
        assigned_at: null,
        picked_up_at: null,
        assigned_rider_id: null,
        rider_online: false,
        expired_offers_count: 0,
        now,
      }).delay_reason,
    ).toBe('RESTAURANT_PREPARATION_DELAY');

    expect(
      classifyOrderDelay({
        status: 'READY',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(10),
        paid_at: minsAgo(9),
        accepted_at: minsAgo(8),
        ready_at: minsAgo(4),
        assigned_at: null,
        picked_up_at: null,
        assigned_rider_id: null,
        rider_online: false,
        expired_offers_count: 0,
        now,
      }).delay_reason,
    ).toBe('RIDER_ASSIGNMENT_DELAY');

    expect(
      classifyOrderDelay({
        status: 'READY',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(10),
        paid_at: minsAgo(9),
        accepted_at: minsAgo(8),
        ready_at: minsAgo(1),
        assigned_at: null,
        picked_up_at: null,
        assigned_rider_id: null,
        rider_online: false,
        expired_offers_count: 1,
        now,
      }).delay_reason,
    ).toBe('OFFER_EXPIRED');

    expect(
      classifyOrderDelay({
        status: 'PICKED_UP',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(15),
        paid_at: minsAgo(14),
        accepted_at: minsAgo(14),
        ready_at: minsAgo(10),
        assigned_at: minsAgo(8),
        picked_up_at: minsAgo(5),
        assigned_rider_id: 'r-1',
        rider_online: false,
        expired_offers_count: 1,
        now,
      }).delay_reason,
    ).toBe('RIDER_OFFLINE');

    expect(
      classifyOrderDelay({
        status: 'READY',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(15),
        paid_at: minsAgo(14),
        accepted_at: minsAgo(14),
        ready_at: minsAgo(10),
        assigned_at: minsAgo(7),
        picked_up_at: null,
        assigned_rider_id: 'r-1',
        rider_online: true,
        expired_offers_count: 0,
        now,
      }).delay_reason,
    ).toBe('PICKUP_DELAY');

    expect(
      classifyOrderDelay({
        status: 'PICKED_UP',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(15),
        paid_at: minsAgo(14),
        accepted_at: minsAgo(14),
        ready_at: minsAgo(10),
        assigned_at: minsAgo(8),
        picked_up_at: minsAgo(2),
        assigned_rider_id: 'r-1',
        rider_online: true,
        expired_offers_count: 1,
        now,
      }).delay_reason,
    ).toBe('NO_DELAY');

    expect(
      classifyOrderDelay({
        status: 'PLACED',
        payment_status: 'SUCCEEDED',
        created_at: minsAgo(10),
        paid_at: null,
        accepted_at: null,
        ready_at: null,
        assigned_at: null,
        picked_up_at: null,
        assigned_rider_id: null,
        rider_online: false,
        expired_offers_count: 0,
        now,
      }).delay_reason,
    ).toBe('UNKNOWN');
  });
});

describe('support.fallback', () => {
  it('recognizes English and Hinglish intents', () => {
    expect(selectToolsDeterministically('Mera order kaha hai?')).toContain('get_rider_tracking');
    expect(selectToolsDeterministically('Itna late kyu ho raha hai?')).toContain(
      'classify_delay_reason',
    );
    expect(isSupportedOrderQuestion('Where is my order?')).toBe(true);
    expect(isSupportedOrderQuestion('Order kab aayega?')).toBe(true);
  });
});
