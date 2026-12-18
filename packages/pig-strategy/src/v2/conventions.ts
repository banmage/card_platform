import {
  SEATS,
  SHEEP,
  cardRank,
  cardSuit,
  teamForSeat,
  type CardCode,
  type Seat,
} from '@card-platform/pig-domain';
import type { V2ConventionRef } from './package';
import type { V2ParameterValues } from './parameters';
import type { V2PolicyObservation } from './policy';
import { partnerSeat } from './plans';

export type V2ConventionStatus = 'IDLE' | 'CANDIDATE' | 'APPLIED' | 'CONTRADICTED';

export interface V2ConventionLabel {
  readonly conventionId: string;
  readonly version: string;
  readonly status: V2ConventionStatus;
  readonly confidence: number;
  readonly evidence: readonly string[];
}

function isResolved(observation: V2PolicyObservation, card: CardCode): boolean {
  if (observation.playedCards.some((play) => play.card === card)) return true;
  return SEATS.some((seat) => observation.capturedCards[seat].includes(card));
}

function playedBySeat(
  observation: V2PolicyObservation,
  seat: Seat,
  card: CardCode,
): boolean {
  return observation.playedCards.some(
    (play) => play.seat === seat && play.card === card,
  );
}

function teamLit(
  observation: V2PolicyObservation,
  card: CardCode,
  team: 'A' | 'B',
): boolean {
  return observation.revealedLights.some(
    (light) => light.card === card && teamForSeat(light.seat) === team,
  );
}

function detectOne(
  convention: V2ConventionRef,
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2ConventionLabel {
  const confidence = parameters['convention.signalConfidence'];
  const ownTeam = teamForSeat(observation.seat);
  const partner = partnerSeat(observation.seat);
  switch (convention.conventionId) {
    case 'SHEEP_ADD': {
      const partnerLitSheep = observation.revealedLights.some(
        (light) => light.card === SHEEP && light.seat === partner,
      );
      if (!partnerLitSheep) {
        return { ...convention, status: 'IDLE', confidence: 0, evidence: [] };
      }
      if (playedBySeat(observation, partner, SHEEP)) {
        return {
          ...convention,
          status: 'APPLIED',
          confidence,
          evidence: ['PARTNER_PLAYED_SHEEP'],
        };
      }
      return {
        ...convention,
        status: 'CANDIDATE',
        confidence,
        evidence: ['PARTNER_LIT_SHEEP'],
      };
    }
    case 'S-24': {
      if (!teamLit(observation, SHEEP, ownTeam)) {
        return { ...convention, status: 'IDLE', confidence: 0, evidence: [] };
      }
      const diamondA = observation.hand.find(
        (card) => cardSuit(card) === '♦' && cardRank(card) === 14,
      );
      const ownTeamPlayedDiamondA = observation.playedCards.some(
        (play) =>
          teamForSeat(play.seat) === ownTeam &&
          cardSuit(play.card) === '♦' &&
          cardRank(play.card) === 14,
      );
      if (ownTeamPlayedDiamondA) {
        return {
          ...convention,
          status: 'APPLIED',
          confidence,
          evidence: ['OWN_TEAM_PLAYED_DIAMOND_A'],
        };
      }
      if (diamondA !== undefined) {
        return {
          ...convention,
          status: 'CANDIDATE',
          confidence,
          evidence: ['OWN_TEAM_LIT_SHEEP', 'DIAMOND_A_IN_HAND'],
        };
      }
      return {
        ...convention,
        status: 'IDLE',
        confidence: 0,
        evidence: ['OWN_TEAM_LIT_SHEEP'],
      };
    }
    case 'S-11B': {
      if (!teamLit(observation, SHEEP, ownTeam)) {
        return { ...convention, status: 'IDLE', confidence: 0, evidence: [] };
      }
      if (isResolved(observation, SHEEP)) {
        return {
          ...convention,
          status: 'CONTRADICTED',
          confidence: 0,
          evidence: ['SHEEP_RESOLVED'],
        };
      }
      if (observation.firstLedSuitStatus['♦'] === 'LED') {
        return {
          ...convention,
          status: 'APPLIED',
          confidence,
          evidence: ['DIAMOND_ALREADY_LED'],
        };
      }
      return {
        ...convention,
        status: 'CANDIDATE',
        confidence,
        evidence: ['OWN_TEAM_LIT_SHEEP', 'DIAMOND_NOT_LED'],
      };
    }
    case 'S-25': {
      const playedTwo = observation.playedCards.some(
        (play) => cardRank(play.card) === 2,
      );
      if (playedTwo) {
        return {
          ...convention,
          status: 'CANDIDATE',
          confidence,
          evidence: ['RANK_2_PLAYED'],
        };
      }
      return { ...convention, status: 'IDLE', confidence: 0, evidence: [] };
    }
    case 'CARDING_ORDER': {
      const hasCaptured = SEATS.some(
        (seat) => observation.capturedCards[seat].length > 0,
      );
      return hasCaptured
        ? {
            ...convention,
            status: 'CANDIDATE',
            confidence,
            evidence: ['PUBLIC_CAPTURED_CARDS'],
          }
        : { ...convention, status: 'IDLE', confidence: 0, evidence: [] };
    }
    default:
      return { ...convention, status: 'IDLE', confidence: 0, evidence: [] };
  }
}

/**
 * Explain which registered conventions are publicly observable. Labels are
 * diagnostic only; they never add a score or override the official rules.
 */
export function detectConventions(
  observation: V2PolicyObservation,
  conventions: readonly V2ConventionRef[],
  parameters: V2ParameterValues,
): readonly V2ConventionLabel[] {
  return conventions.map((convention) =>
    detectOne(convention, observation, parameters),
  );
}

