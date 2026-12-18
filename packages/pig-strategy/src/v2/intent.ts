import {
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  type CardCode,
} from '@card-platform/pig-domain';
import type { V2ParameterValues } from './parameters';
import type { V2PolicyObservation } from './policy';
import { partnerSeat } from './plans';

export const V2_PARTNER_INTENT_VERSION = '2026-12-18' as const;

export interface V2PartnerIntentHypothesis {
  readonly hypothesisId: string;
  readonly confidence: number;
  readonly publicBasis: string;
  readonly evidence: readonly string[];
  readonly contradictions: readonly string[];
}

const LIT_PLAN: Readonly<Record<number, string>> = Object.freeze({
  [PIG]: 'OWN_PIG_EXIT',
  [SHEEP]: 'OWN_SHEEP_CASH',
  [TRANSFORMER]: 'OWN_TRANSFORMER_SELL',
  [HEART_A]: 'OWN_FULL_RED_PLAY',
});

const KEY_CARD_NAMES: Readonly<Record<number, string>> = Object.freeze({
  [PIG]: 'PIG',
  [SHEEP]: 'SHEEP',
  [TRANSFORMER]: 'TRANSFORMER',
  [HEART_A]: 'HEART_A',
});

function isResolved(observation: V2PolicyObservation, card: CardCode): boolean {
  if (observation.playedCards.some((play) => play.card === card)) return true;
  return SEATS.some((seat) => observation.capturedCards[seat].includes(card));
}

/**
 * Deterministic partner-intent belief from public facts only. The partner's
 * lit cards are the strongest public evidence; everything else falls back to a
 * registered UNKNOWN_ROUTE prior. Confidence is a belief weight, not a score
 * and not a substitute for hidden hands.
 */
export function inferPartnerIntent(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): readonly V2PartnerIntentHypothesis[] {
  const partner = partnerSeat(observation.seat);
  const weights: Array<{
    hypothesisId: string;
    weight: number;
    evidence: string[];
    contradictions: string[];
  }> = [];
  for (const light of observation.revealedLights) {
    if (light.seat !== partner) continue;
    const planId = LIT_PLAN[light.card];
    if (planId === undefined) continue;
    const name = KEY_CARD_NAMES[light.card] ?? String(light.card);
    if (isResolved(observation, light.card)) {
      continue;
    }
    weights.push({
      hypothesisId: planId,
      weight: parameters['intent.litEvidenceWeight'],
      evidence: [`PARTNER_LIT:${name}`],
      contradictions: [],
    });
  }
  weights.push({
    hypothesisId: 'UNKNOWN_ROUTE',
    weight: parameters['intent.unknownPrior'],
    evidence: ['NO_STRONG_PUBLIC_ROUTE'],
    contradictions: [],
  });
  const total = weights.reduce((sum, entry) => sum + entry.weight, 0);
  const maxHypotheses = Math.max(1, Math.floor(parameters['intent.maxHypotheses']));
  return weights
    .map((entry) => ({
      hypothesisId: entry.hypothesisId,
      confidence: total <= 0 ? 0 : entry.weight / total,
      publicBasis: `partner=${partner};evidence=${entry.evidence.join('|')}`,
      evidence: [...entry.evidence],
      contradictions: [...entry.contradictions],
    }))
    .sort((left, right) => {
      if (left.confidence !== right.confidence) {
        return right.confidence - left.confidence;
      }
      return left.hypothesisId < right.hypothesisId ? -1 : 1;
    })
    .slice(0, maxHypotheses);
}

export function primaryPartnerIntent(
  intents: readonly V2PartnerIntentHypothesis[],
): V2PartnerIntentHypothesis | undefined {
  return intents[0];
}

