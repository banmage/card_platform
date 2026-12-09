import { readFileSync } from 'node:fs';
import {
  EMPTY_FIRST_LED_STATUS,
  SEATS,
  calculateDealScore,
  cardLabel,
  cardSuit,
  getLegalCards,
  resolveTrickWinner,
  type CardCode,
  type FirstLedStatus,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { choosePlayV15WithTrace } from '@card-platform/pig-strategy';
import { buildTaskPlan, formatTaskPlan } from '../packages/pig-strategy/src/v15/tasks';
import { evaluateCardWithTaskPlan } from '../packages/pig-strategy/src/v15/planner';

const path = process.argv[2];
if (path === undefined) {
  console.error('usage: tsx scripts/analyze-deal.ts <deal-export.json>');
  process.exit(1);
}
const json = JSON.parse(readFileSync(path, 'utf8'));
const debugTrick = process.env.DEBUG_TRICK ? Number(process.env.DEBUG_TRICK) : null;

for (const deal of json.deals as any[]) {
  const playedAll: TrickPlay[] = deal.playedCards;
  const originalHands = Object.fromEntries(
    SEATS.map((seat) => [seat, [] as CardCode[]]),
  ) as Record<Seat, CardCode[]>;
  for (const play of playedAll) originalHands[play.seat].push(play.card);
  const hands = Object.fromEntries(
    SEATS.map((seat) => [seat, [...originalHands[seat]]]),
  ) as Record<Seat, CardCode[]>;
  const capturedCards = Object.fromEntries(
    SEATS.map((seat) => [seat, [] as CardCode[]]),
  ) as Record<Seat, CardCode[]>;
  const litCards = deal.litCards.map((entry: any) => entry.card);
  const redDoubled = litCards.includes(25);
  let firstLedSuitStatus: FirstLedStatus = { ...EMPTY_FIRST_LED_STATUS };
  let leaderSeat: Seat = playedAll[0]?.seat ?? 'S';

  console.log(`\n===== deal ${deal.dealId} scoresBefore=${JSON.stringify(deal.scoresBefore)} lights=${deal.litCards
    .map((l: any) => `${l.seat}:${cardLabel(l.card)}${l.isAuto ? '(auto)' : ''}`)
    .join(' ')} =====`);

  for (let offset = 0; offset < playedAll.length; offset += 4) {
    const trickNumber = offset / 4 + 1;
    const recorded = playedAll.slice(offset, offset + 4);
    const recordedBySeat = new Map(recorded.map((p) => [p.seat, p.card]));
    const start = SEATS.indexOf(leaderSeat);
    const trickOrder: TrickPlay[] = Array.from({ length: 4 }, (_, i) => {
      const seat = SEATS[(start + i) % 4];
      const card = recordedBySeat.get(seat);
      if (card === undefined) throw new Error(`missing play for ${seat}`);
      return { seat, card };
    });
    const currentTrick: TrickPlay[] = [];
    const playedBeforeTrick = playedAll.slice(0, offset);

    for (const play of trickOrder) {
      const legalCards = getLegalCards(hands[play.seat], currentTrick, litCards, firstLedSuitStatus);
      const context: PlayDecisionContext = {
        seat: play.seat,
        hand: [...hands[play.seat]],
        legalCards,
        currentTrick: [...currentTrick],
        capturedCards: JSON.parse(JSON.stringify(capturedCards)),
        litCards,
        redDoubled,
        teamScores: deal.scoresBefore,
        totalPigHeads: { A: 0, B: 0 },
        wins: { A: 0, B: 0 },
        roundNumber: deal.roundNumber,
        dealNumber: deal.dealNumber,
        trickNumber,
        firstLedSuitStatus: { ...firstLedSuitStatus },
        playedCards: [...playedBeforeTrick, ...currentTrick],
        handCounts: Object.fromEntries(
          SEATS.map((seat) => [seat, hands[seat].length]),
        ) as Record<Seat, number>,
        leaderSeat: currentTrick.length > 0 ? currentTrick[0].seat : play.seat,
        lightingStatus: [],
        revealedLights: deal.litCards,
      };

      if (play.seat === 'N' || debugTrick === trickNumber) {
        console.log(`TOP ${play.seat} T${trickNumber} hand=${context.hand.map((card) => cardLabel(card)).join(' ')}`);
        const trace = choosePlayV15WithTrace(context);
        const mark = trace.decision.card === play.card ? 'MATCH' : 'DIFF';
        console.log(
          `T${trickNumber} ${play.seat} ${mark} actual=${cardLabel(play.card)} chosen=${cardLabel(
            trace.decision.card,
          )} | ${trace.decision.reason}`,
        );
        if (debugTrick === trickNumber) {
          const plan = buildTaskPlan(context);
          console.log(`  plan: ${formatTaskPlan(plan)}`);
          for (const task of plan.tasks) {
            console.log(`    #${task.priority} ${task.kind} ${task.reason}`);
          }
          for (const card of legalCards) {
            const evaluation = evaluateCardWithTaskPlan(
              context,
              card,
              plan,
              currentTrick.length === 0,
            );
            console.log(
              `    candidate ${cardLabel(card)} taskScore=${evaluation.score} :: ${evaluation.reasons.join(
                ' | ',
              )}`,
            );
          }
        }
      }

      currentTrick.push(play);
      hands[play.seat] = hands[play.seat].filter((card) => card !== play.card);
    }

    const winner = resolveTrickWinner(currentTrick);
    for (const play of currentTrick) capturedCards[winner].push(play.card);
    console.log(
      `  -> T${trickNumber} winner=${winner} ${currentTrick
        .map((p) => `${p.seat}:${cardLabel(p.card)}`)
        .join(' ')}`,
    );
    firstLedSuitStatus = {
      ...firstLedSuitStatus,
      [cardSuit(currentTrick[0].card)]: 'LED',
    };
    leaderSeat = winner;
  }

  console.log('captured goods:');
  for (const seat of SEATS) {
    const goods = capturedCards[seat].filter((card) => {
      const suit = cardSuit(card);
      return suit === '♥' || card === 10 || card === 35 || card === 47;
    });
    console.log(`  ${seat}: ${goods.map((card) => cardLabel(card)).join(' ')}`);
  }
  const score = calculateDealScore(capturedCards, originalHands, deal.litCards);
  console.log(`score: ${JSON.stringify(score.teams)}`, score.isSlam ? 'SLAM' : '');
}
