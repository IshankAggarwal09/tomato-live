import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { OrderStatus } from '../orders/orders.types.js';
import { isSupportedOrderQuestion, selectToolsDeterministically } from './support.fallback.js';
import type { SupportAiProvider } from './support.provider.js';
import { fetchOrderAuthorization, fetchSupportOrderRecord } from './support.repository.js';
import { ALLOWED_SUPPORT_TOOLS, executeSupportTool } from './support.tools.js';
import type {
  DelayReason,
  SupportAskResponse,
  SupportMode,
  SupportToolName,
} from './support.types.js';
import { emptyToolArgsSchema } from './support.validation.js';

function renderGroundedAnswer(params: {
  question: string;
  status: OrderStatus;
  paymentStatus: string;
  riderAssigned: boolean;
  etaSeconds: number | null;
  distanceMeters: number | null;
  riderOnline: boolean;
  delayReason: DelayReason;
  delayExplanation: string;
  timelineEvents?: Array<{ event_type: string; order_version: number; created_at: string }>;
}): string {
  if (!isSupportedOrderQuestion(params.question)) {
    return (
      `I can help with your order status, live rider ETA and distance, order timeline, and delay reasons. ` +
      `Your order is currently ${params.status}.`
    );
  }

  const parts: string[] = [
    `Your order is currently ${params.status} (payment: ${params.paymentStatus}).`,
  ];

  if (params.status === 'DELIVERED') {
    parts.push('It has been delivered.');
  } else if (params.status === 'CANCELLED') {
    parts.push('This order was cancelled.');
  } else {
    if (params.riderAssigned) {
      if (params.etaSeconds !== null) {
        const mins = Math.max(1, Math.round(params.etaSeconds / 60));
        const distPart =
          params.distanceMeters !== null ? ` (${Math.round(params.distanceMeters)}m away)` : '';
        parts.push(`Estimated delivery in ~${mins} min${distPart}.`);
      } else if (!params.riderOnline) {
        parts.push('A rider is assigned, but their live location is currently offline.');
      }
    } else {
      parts.push('No rider has been assigned yet.');
    }

    if (params.delayReason !== 'NO_DELAY' && params.delayExplanation) {
      parts.push(params.delayExplanation);
    } else if (/\b(late|delay|why|slow|kyu|der)\b/i.test(params.question)) {
      parts.push('No current operational delay is evidenced.');
    }
  }

  if (params.timelineEvents && params.timelineEvents.length > 0) {
    const summary = params.timelineEvents
      .map((e) => `${e.event_type}@${e.created_at}`)
      .join(' -> ');
    parts.push(`Timeline: ${summary}.`);
  }

  return parts.join(' ');
}

export async function askSupport(params: {
  orderId: string;
  question: string;
  actorId: string;
  role: 'CUSTOMER' | 'ADMIN';
  requestId: string;
  pool: Pool;
  config: Env;
  provider: SupportAiProvider | null;
}): Promise<SupportAskResponse> {
  const { orderId, question, actorId, role, requestId, pool, config, provider } = params;

  // Verify resource existence & ownership BEFORE contacting Groq (no transaction held)
  const authRecord = await fetchOrderAuthorization(pool, orderId);
  if (!authRecord) {
    throw new NotFoundError('Order not found.');
  }
  if (role === 'CUSTOMER' && authRecord.customer_id !== actorId) {
    throw new ForbiddenError('You do not have permission to access this order.');
  }

  let mode: SupportMode = 'fallback';
  let fallbackReason: string | undefined;
  let providerLatencyMs: number | undefined;
  let providerSelectedTools: SupportToolName[] = [];

  if (provider) {
    try {
      const aiResult = await provider.selectTools(question);
      providerLatencyMs = aiResult.latencyMs;
      if (aiResult.toolCalls.length > 0) {
        const validCalls: SupportToolName[] = [];
        for (const tc of aiResult.toolCalls.slice(0, 4)) {
          if (!ALLOWED_SUPPORT_TOOLS.has(tc.name as SupportToolName)) {
            throw new Error(`Disallowed tool: ${tc.name}`);
          }
          emptyToolArgsSchema.parse(tc.args);
          const toolName = tc.name as SupportToolName;
          if (!validCalls.includes(toolName)) {
            validCalls.push(toolName);
          }
        }
        providerSelectedTools = validCalls;
        mode = 'ai';
      } else {
        fallbackReason = 'empty_tool_selection';
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'provider_error';
      fallbackReason = msg.includes('429') ? 'rate_limited' : 'provider_unavailable';
    }
  } else {
    fallbackReason = config.AI_SUPPORT_ENABLED ? 'missing_api_key' : 'ai_disabled';
  }

  const selectedTools =
    mode === 'ai' ? providerSelectedTools : selectToolsDeterministically(question);

  // Fetch fresh consistent order record after provider call
  const orderRecord = await fetchSupportOrderRecord(pool, orderId);
  if (!orderRecord) {
    throw new NotFoundError('Order not found.');
  }
  if (role === 'CUSTOMER' && orderRecord.customer_id !== actorId) {
    throw new ForbiddenError('You do not have permission to access this order.');
  }

  const toolsToExecute = new Set<SupportToolName>(selectedTools);
  toolsToExecute.add('get_order_status');
  toolsToExecute.add('get_rider_tracking');
  toolsToExecute.add('classify_delay_reason');

  const toolsUsed: SupportToolName[] = [];
  let etaSeconds: number | null = null;
  let distanceMeters: number | null = null;
  let riderOnline = false;
  let delayReason: DelayReason = 'NO_DELAY';
  let delayExplanation = '';
  let delayEvidence: Record<string, unknown> = {};
  let timelineEvents:
    Array<{ event_type: string; order_version: number; created_at: string }> | undefined;

  for (const toolName of toolsToExecute) {
    const executed = await executeSupportTool(toolName, {}, orderId, pool, config);
    toolsUsed.push(executed.name);
    if (executed.name === 'get_rider_tracking') {
      etaSeconds = (executed.result.eta_seconds as number | null) ?? null;
      distanceMeters = (executed.result.distance_meters as number | null) ?? null;
      riderOnline = Boolean(executed.result.rider_online);
    } else if (executed.name === 'classify_delay_reason') {
      delayReason = executed.result.delay_reason as DelayReason;
      delayExplanation = String(executed.result.explanation ?? '');
      delayEvidence = (executed.result.evidence as Record<string, unknown>) ?? {};
    } else if (executed.name === 'get_order_timeline') {
      timelineEvents = Array.isArray(executed.result.events)
        ? (executed.result.events as Array<{
            event_type: string;
            order_version: number;
            created_at: string;
          }>)
        : undefined;
    }
  }

  const answer = renderGroundedAnswer({
    question,
    status: orderRecord.status,
    paymentStatus: orderRecord.payment_status,
    riderAssigned: Boolean(orderRecord.assigned_rider_id),
    etaSeconds,
    distanceMeters,
    riderOnline,
    delayReason,
    delayExplanation,
    timelineEvents,
  });

  logger.info(
    {
      request_id: requestId,
      mode,
      provider_selected_tools: providerSelectedTools,
      tools_used: toolsUsed,
      provider_latency_ms: providerLatencyMs,
      fallback_reason: fallbackReason,
      delay_reason: delayReason,
    },
    'Processed support ask request',
  );

  const response: SupportAskResponse = {
    order_id: orderId,
    answer,
    status: orderRecord.status,
    eta_seconds: etaSeconds,
    delay_reason: delayReason,
    tools_used: toolsUsed,
    mode,
  };

  if (role === 'ADMIN') {
    response.evidence = delayEvidence;
  }

  return response;
}
