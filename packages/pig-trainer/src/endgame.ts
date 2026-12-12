import {
  KEY_CARDS,
  cardLabel,
  cardSuit,
  type CardCode,
  type TeamValues,
} from '@card-platform/pig-domain';
import {
  clusterBootstrapMean,
  type BootstrapOptions,
  type ClusterBootstrapSummary,
} from './bootstrap';
import {
  runCounterfactualDecision,
  runDealWithTrace,
  type CounterfactualComparison,
  type DealDecisionTrace,
  type DecisionRunOptions,
  type PlayDecisionTraceEntry,
} from './decisionTrace';

export type PlayPosition = 'LEAD' | 'SECOND' | 'THIRD' | 'FOURTH';
export type ScorePressureBand = 'LOW' | 'MEDIUM' | 'HIGH';
export type CardKind = 'KEY_CARD' | 'HEART' | 'SPADE' | 'DIAMOND' | 'CLUB';

export interface EndgameCriteria {
  /** A decision is endgame when the acting seat has at most this many cards. */
  readonly maxHandCards?: number;
}

export const DEFAULT_ENDGAME_MAX_HAND_CARDS = 3;

export interface EndgameObservation extends CounterfactualComparison {
  readonly position: PlayPosition;
  readonly scorePressure: ScorePressureBand;
  readonly handCards: number;
  readonly teamScores: TeamValues;
  readonly chosenKind: CardKind;
  readonly alternativeKind: CardKind;
  readonly keyCardsInHand: readonly CardCode[];
}

export interface EndgameCollectionOptions extends Omit<DecisionRunOptions, 'forcedPlays'> {
  readonly criteria?: EndgameCriteria;
  /** Optional cap on alternatives per decision, useful for a quick smoke run. */
  readonly maxAlternatives?: number;
}

export interface EndgameCollection {
  readonly trace: DealDecisionTrace;
  readonly observations: readonly EndgameObservation[];
}

export interface EndgameGroup {
  readonly dimension: string;
  readonly key: string;
  readonly summary: ClusterBootstrapSummary;
}

export interface EndgameSummaryOptions {
  readonly bootstrap?: BootstrapOptions;
}

export interface EndgameSummary {
  readonly overall: ClusterBootstrapSummary;
  readonly groups: readonly EndgameGroup[];
}

export function cardKind(card: CardCode): CardKind {
  if ((KEY_CARDS as readonly CardCode[]).includes(card)) return 'KEY_CARD';
  const suit = cardSuit(card);
  if (suit === '♥') return 'HEART';
  if (suit === '♠') return 'SPADE';
  if (suit === '♦') return 'DIAMOND';
  return 'CLUB';
}

export function scorePressureBand(teamScores: TeamValues | undefined): ScorePressureBand {
  const peak = Math.max(
    Math.abs(teamScores?.A ?? 0),
    Math.abs(teamScores?.B ?? 0),
  );
  if (peak >= 700) return 'HIGH';
  if (peak >= 300) return 'MEDIUM';
  return 'LOW';
}

export function playPosition(currentTrick: readonly unknown[]): PlayPosition {
  if (currentTrick.length === 0) return 'LEAD';
  if (currentTrick.length === 1) return 'SECOND';
  if (currentTrick.length === 2) return 'THIRD';
  return 'FOURTH';
}

export function isEndgameDecision(
  decision: PlayDecisionTraceEntry,
  criteria: EndgameCriteria = {},
): boolean {
  const maxHandCards = criteria.maxHandCards ?? DEFAULT_ENDGAME_MAX_HAND_CARDS;
  if (!Number.isSafeInteger(maxHandCards) || maxHandCards < 1) {
    throw new RangeError('maxHandCards must be a positive integer');
  }
  return decision.hand.length <= maxHandCards;
}

function observationFor(
  comparison: CounterfactualComparison,
  decision: PlayDecisionTraceEntry,
): EndgameObservation {
  const teamScores = decision.teamScores
    ? { ...decision.teamScores }
    : { A: 0, B: 0 };
  return {
    ...comparison,
    position: playPosition(decision.currentTrick),
    scorePressure: scorePressureBand(teamScores),
    handCards: decision.hand.length,
    teamScores,
    chosenKind: cardKind(comparison.baselineCard),
    alternativeKind: cardKind(comparison.alternativeCard),
    keyCardsInHand: (KEY_CARDS as readonly CardCode[])
      .filter((card) => decision.hand.includes(card)),
  };
}

/**
 * Runs a deal, then evaluates every legal alternative at each endgame decision.
 *
 * This is deliberately a one-step counterfactual: only the target decision is
 * forced, and the rest of the deal continues under the same policy. It does not
 * claim that the alternative is globally optimal after the continuation policy
 * changes.
 */
export async function collectEndgameCounterfactuals(
  options: EndgameCollectionOptions,
): Promise<EndgameCollection> {
  const trace = await runDealWithTrace(options);
  const observations: EndgameObservation[] = [];

  for (const decision of trace.decisions) {
    if (!isEndgameDecision(decision, options.criteria)) continue;
    if (decision.legalCards.length <= 1) continue;
    const alternatives = decision.legalCards
      .filter((card) => card !== decision.card)
      .slice(0, options.maxAlternatives ?? Number.POSITIVE_INFINITY);
    if (alternatives.length === 0) continue;
    const comparisons = await runCounterfactualDecision({
      ...options,
      baseline: trace,
      decisionIndex: decision.index,
      alternatives,
    });
    for (const comparison of comparisons) {
      observations.push(observationFor(comparison, decision));
    }
  }

  return { trace, observations };
}

function clusterObservations(
  observations: readonly EndgameObservation[],
): readonly { readonly clusterId: string; readonly value: number }[] {
  return observations.map((observation) => ({
    clusterId: observation.dealId,
    value: observation.deltaTeamScore,
  }));
}

function groupBy(
  observations: readonly EndgameObservation[],
  dimension: string,
  keyOf: (observation: EndgameObservation) => string,
  bootstrap: BootstrapOptions,
): EndgameGroup[] {
  const groups = new Map<string, EndgameObservation[]>();
  for (const observation of observations) {
    const key = keyOf(observation);
    const bucket = groups.get(key) ?? [];
    bucket.push(observation);
    groups.set(key, bucket);
  }
  return [...groups.entries()]
    .map(([key, bucket]) => ({
      dimension,
      key,
      summary: clusterBootstrapMean(clusterObservations(bucket), bootstrap),
    }))
    .sort((left, right) =>
      right.summary.observations - left.summary.observations ||
      left.key.localeCompare(right.key)
    );
}

export function summarizeEndgameObservations(
  observations: readonly EndgameObservation[],
  options: EndgameSummaryOptions = {},
): EndgameSummary {
  const bootstrap = options.bootstrap ?? {};
  return {
    overall: clusterBootstrapMean(clusterObservations(observations), bootstrap),
    groups: [
      ...groupBy(observations, 'position', (observation) => observation.position, bootstrap),
      ...groupBy(
        observations,
        'scorePressure',
        (observation) => observation.scorePressure,
        bootstrap,
      ),
      ...groupBy(
        observations,
        'trickNumber',
        (observation) => String(observation.trickNumber ?? '?'),
        bootstrap,
      ),
      ...groupBy(
        observations,
        'position×scorePressure',
        (observation) => `${observation.position}×${observation.scorePressure}`,
        bootstrap,
      ),
      ...groupBy(
        observations,
        'alternativeKind',
        (observation) => observation.alternativeKind,
        bootstrap,
      ),
    ],
  };
}

export function endgameObservationLabel(observation: EndgameObservation): string {
  return [
    `trick ${observation.trickNumber ?? '?'}`,
    observation.position,
    observation.scorePressure,
    `${cardLabel(observation.baselineCard)}→${cardLabel(observation.alternativeCard)}`,
  ].join(' · ');
}
