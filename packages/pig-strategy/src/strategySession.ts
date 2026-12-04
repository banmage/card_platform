import type { CardCode } from '@card-platform/pig-domain';
import {
  assertDecisionIsLegal,
  chooseLighting,
  choosePlay,
  type LightingDecision,
  type PlayDecision,
  type PlayDecisionContext,
} from './baselineStrategy';
import {
  createStrategyExtensionSnapshot,
  type StrategyExtensionProfile,
} from './strategyProfile';

export interface StrategySession {
  readonly strategyId: string;
  readonly strategyVersion: string;
  readonly configurationHash: string;
  readonly extension: StrategyExtensionProfile | null;
  chooseLighting(hand: readonly CardCode[]): LightingDecision;
  choosePlay(context: PlayDecisionContext): PlayDecision;
}

async function hashConfiguration(configuration: StrategyExtensionProfile | null): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto API is required to fingerprint strategy configuration');
  }
  const serialized = JSON.stringify(configuration ?? { strategyId: 'baseline', version: '1' });
  const encoded = new TextEncoder().encode(serialized);
  const buffer = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(buffer).set(encoded);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function createStrategySession(
  extension: StrategyExtensionProfile | null = null,
): Promise<StrategySession> {
  const snapshot = createStrategyExtensionSnapshot(extension);
  const configurationHash = await hashConfiguration(snapshot);
  const choosePlayForSession = (context: PlayDecisionContext): PlayDecision => {
    const decision = choosePlay(context, snapshot);
    assertDecisionIsLegal(decision, context.legalCards);
    return decision;
  };
  return Object.freeze({
    strategyId: snapshot ? `baseline+${snapshot.id}` : 'baseline',
    strategyVersion: snapshot ? `1+${snapshot.version}` : '1',
    configurationHash,
    extension: snapshot,
    chooseLighting: (hand: readonly CardCode[]) => chooseLighting(hand, snapshot),
    choosePlay: choosePlayForSession,
  });
}
