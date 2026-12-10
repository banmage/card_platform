import {
  SEATS,
  assertDeckComplete,
  assertLightingDecisionIsLegal,
  type CardCode,
  type RevealedLight,
  type Seat,
  type TeamValues,
  type TrialDealSetup,
  type TrickPlay,
} from '@card-platform/pig-domain';

/**
 * A parsed export file that can be replayed in trial mode.
 *
 * Trial play keeps every imported deal independent: each setup carries the
 * `scoresBefore` recorded in the file and the controller never adds the trial
 * result to the next deal. A match or round file therefore exposes every deal
 * for "start from this deal" selection, while a single-deal file exposes one.
 */
export interface ImportedTrialFile {
  readonly scope: 'deal' | 'round' | 'match';
  readonly matchNumber: number;
  readonly deals: readonly TrialDealSetup[];
}

function fail(message: string): never {
  throw new Error(`导入失败：${message}`);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readInteger(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail(`${label}必须是大于等于 0 的整数`);
  }
  return value;
}

function readTeamValues(value: unknown, label: string): TeamValues {
  if (value === undefined || value === null) return { A: 0, B: 0 };
  const record = asRecord(value);
  if (!record) fail(`${label}必须是包含 A、B 两队的对象`);
  const read = (team: 'A' | 'B'): number => {
    const score = record[team];
    if (score === undefined) return 0;
    if (typeof score !== 'number' || !Number.isFinite(score)) {
      fail(`${label}的 ${team} 队分数必须是数字`);
    }
    return score;
  };
  return { A: read('A'), B: read('B') };
}

function readSeat(value: unknown, label: string): Seat {
  if (value === 'S' || value === 'E' || value === 'N' || value === 'W') return value;
  return fail(`${label}的座位必须是 S/E/N/W`);
}

function readCard(value: unknown, label: string): CardCode {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 65535) {
    fail(`${label}的牌编码无效`);
  }
  return value;
}

function readArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value) || value.length === 0) fail(`${label}不能为空`);
  return value;
}

function parseDeal(value: unknown, index: number): TrialDealSetup {
  const record = asRecord(value);
  if (!record) fail(`第 ${index + 1} 个牌副不是对象`);
  const roundNumber = readInteger(record.roundNumber, 1, `第 ${index + 1} 个牌副的局号`);
  const dealNumber = readInteger(record.dealNumber, index + 1, `第 ${index + 1} 个牌副的副号`);
  if (roundNumber < 1) fail(`第 ${index + 1} 个牌副的局号必须大于 0`);
  if (dealNumber < 1) fail(`第 ${index + 1} 个牌副的副号必须大于 0`);

  const plays = readArray(record.playedCards, `第 ${roundNumber} 局第 ${dealNumber} 副的 playedCards`);
  const hands = { S: [], E: [], N: [], W: [] } as Record<Seat, CardCode[]>;
  const playedCards: TrickPlay[] = [];
  let leaderSeat: Seat | null = null;
  for (const [playIndex, entry] of plays.entries()) {
    const play = asRecord(entry);
    if (!play) fail(`第 ${roundNumber} 局第 ${dealNumber} 副第 ${playIndex + 1} 手不是对象`);
    const seat = readSeat(play.seat, `第 ${roundNumber} 局第 ${dealNumber} 副第 ${playIndex + 1} 手`);
    const card = readCard(play.card, `第 ${roundNumber} 局第 ${dealNumber} 副第 ${playIndex + 1} 手`);
    if (leaderSeat === null) leaderSeat = seat;
    hands[seat].push(card);
    playedCards.push({ seat, card });
  }
  if (!leaderSeat) fail(`第 ${roundNumber} 局第 ${dealNumber} 副没有出牌记录`);
  for (const seat of SEATS) {
    if (hands[seat].length !== 13) {
      fail(
        `第 ${roundNumber} 局第 ${dealNumber} 副的 ${seat} 家应有 13 张牌，实际由出牌记录还原出 ${hands[seat].length} 张`,
      );
    }
  }

  const litEntries = record.litCards ?? [];
  if (!Array.isArray(litEntries)) fail(`第 ${roundNumber} 局第 ${dealNumber} 副的 litCards 必须是数组`);
  const litCards: RevealedLight[] = [];
  for (const [litIndex, entry] of litEntries.entries()) {
    const light = asRecord(entry);
    if (!light) fail(`第 ${roundNumber} 局第 ${dealNumber} 副第 ${litIndex + 1} 张亮牌不是对象`);
    const seat = readSeat(light.seat, `第 ${roundNumber} 局第 ${dealNumber} 副亮牌`);
    const card = readCard(light.card, `第 ${roundNumber} 局第 ${dealNumber} 副亮牌`);
    litCards.push({ seat, card, isAuto: light.isAuto === true });
  }
  for (const seat of SEATS) {
    const seatLights = litCards.filter((light) => light.seat === seat).map(({ card }) => card);
    try {
      assertLightingDecisionIsLegal(hands[seat], seatLights);
    } catch (error) {
      fail(
        `第 ${roundNumber} 局第 ${dealNumber} 副 ${seat} 家的亮牌不属于该家手牌：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  try {
    assertDeckComplete(SEATS.flatMap((seat) => hands[seat]));
  } catch (error) {
    fail(
      `第 ${roundNumber} 局第 ${dealNumber} 副的出牌没有覆盖完整且不重复的 52 张牌：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return {
    roundNumber,
    dealNumber,
    hands,
    leaderSeat,
    litCards,
    playedCards,
    scoresBefore: readTeamValues(
      record.scoresBefore,
      `第 ${roundNumber} 局第 ${dealNumber} 副的 scoresBefore`,
    ),
  };
}

function parseScope(value: unknown): ImportedTrialFile['scope'] {
  if (value === undefined || value === null) return 'match';
  if (value === 'deal' || value === 'round' || value === 'match') return value;
  return fail('scope 必须是 deal、round 或 match');
}

/**
 * Validate an exported play-data file and turn every deal into an independent
 * trial setup. The original hands are reconstructed from the complete 52-card
 * play log, so no hidden hand data is required in the export.
 */
export function parseTrialFile(input: unknown): ImportedTrialFile {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (error) {
      fail(`不是合法的 JSON 文件：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const record = asRecord(raw);
  if (!record) fail('文件内容必须是一个 JSON 对象');
  const deals = readArray(record.deals, 'deals').map((deal, index) => parseDeal(deal, index));
  return {
    scope: parseScope(record.scope),
    matchNumber: readInteger(record.matchNumber, 1, 'matchNumber'),
    deals,
  };
}
