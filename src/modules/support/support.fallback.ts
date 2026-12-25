import type { SupportToolName } from './support.types.js';

/**
 * Deterministic local intent classifier for English and Hinglish customer questions
 * when GroqCloud is unavailable, disabled, or returns invalid/disallowed tool calls.
 */
export function selectToolsDeterministically(question: string): SupportToolName[] {
  const q = question.toLowerCase();
  const tools = new Set<SupportToolName>(['get_order_status']);

  if (/\b(late|delay|why|slow|taking so long|kyu|itna late|der)\b/.test(q)) {
    tools.add('classify_delay_reason');
    tools.add('get_rider_tracking');
  }

  if (/\b(where|eta|arrive|far|distance|when|location|kaha|kab|aayega|rider)\b/.test(q)) {
    tools.add('get_rider_tracking');
  }

  if (/\b(timeline|history|events|steps)\b/.test(q)) {
    tools.add('get_order_timeline');
  }

  return [...tools];
}

export function isSupportedOrderQuestion(question: string): boolean {
  const q = question.toLowerCase();
  return /\b(order|where|status|accept|ready|prepar|food|rider|assign|pick|far|when|arrive|eta|late|delay|timeline|history|payment|pay|kaha|kab|aayega|kyu|hua)\b/.test(
    q,
  );
}
