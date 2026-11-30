import type { MemberGameweek } from "./api";

/**
 * "Striking distance": how likely is a rival to swap places with you in the
 * next gameweek, judged from how your weekly scores have differed so far.
 *
 * Per gameweek, d = their net points − your net points (hits deducted).
 * Model next week's d as Normal(μ, σ) from the season's d values, then
 *   P(they pass you)  = P(d > lead)      when you lead by `lead`
 *   P(you pass them)  = P(−d > deficit)  when you trail by `deficit`
 * with a 0.5-point continuity correction (scores are whole numbers; a level
 * finish goes to the league tiebreak, so it counts as half a chance).
 */

/** P(they or you pass) at or above this counts as "in striking distance". */
export const STRIKE_THRESHOLD = 0.05;
/** z for the one-sided 5% tail: reach = μ + 1.645σ. */
const Z_THRESHOLD = 1.645;
/** Fewer shared gameweeks than this and σ is too noisy to say anything. */
const MIN_GWS = 3;
/**
 * Past form is a weak predictor of next week, so μ is shrunk toward 0 as if
 * we'd also seen this many gameweeks of no edge either way.
 */
const MU_PRIOR_GWS = 5;
/** Floor on σ so two near-identical teams don't produce absurd certainty. */
const MIN_SIGMA = 4;

export interface PairStats {
  /** Expected weekly points edge of the rival over you (shrunk). */
  mu: number;
  /** Std dev of the weekly points difference. */
  sigma: number;
  /** Gameweeks both of you have a score for. */
  n: number;
}

const net = (g: MemberGameweek) => g.points - (g.event_transfers_cost ?? 0);

/** Weekly-difference stats for `theirs` relative to `mine`, or null if too few GWs. */
export function pairStats(
  mine: MemberGameweek[],
  theirs: MemberGameweek[],
): PairStats | null {
  const myByGw = new Map(mine.map((g) => [g.event, net(g)]));
  const diffs: number[] = [];
  for (const g of theirs) {
    const m = myByGw.get(g.event);
    if (m !== undefined) diffs.push(net(g) - m);
  }
  const n = diffs.length;
  if (n < MIN_GWS) return null;
  const mean = diffs.reduce((a, b) => a + b, 0) / n;
  const variance = diffs.reduce((a, d) => a + (d - mean) ** 2, 0) / (n - 1);
  return {
    mu: (mean * n) / (n + MU_PRIOR_GWS),
    sigma: Math.max(MIN_SIGMA, Math.sqrt(variance)),
    n,
  };
}

/**
 * Chance the two swap order next gameweek. `lead` = your total − theirs:
 * positive means they're chasing you, negative means you're chasing them.
 */
export function swapChance(lead: number, s: PairStats): number {
  // chaser's expected weekly edge: theirs if they trail, yours if you trail
  const edge = lead >= 0 ? s.mu : -s.mu;
  return 1 - normalCdf((Math.abs(lead) + 0.5 - edge) / s.sigma);
}

/** Largest gap the chaser can close with ≥ STRIKE_THRESHOLD chance. */
export function strikingReach(lead: number, s: PairStats): number {
  const edge = lead >= 0 ? s.mu : -s.mu;
  return Math.max(0, edge + Z_THRESHOLD * s.sigma - 0.5);
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, |error| < 1.5e-7). */
export function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
      t +
      0.254829592) *
      t *
      Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/**
 * Most weight past form gets next to the squad projection, reached at
 * HISTORY_HALF_GWS gameweeks. Squads see who actually plays for whom next
 * week; history sees what squads can't (transfers, captaincy habits, chips)
 * and how noisy the matchup really is.
 */
const MAX_HISTORY_WEIGHT = 0.5;
const HISTORY_HALF_GWS = 6;

/**
 * One estimate from both models: μ and σ² blended, history's weight growing
 * with the gameweeks behind it. Either side alone is used as is; neither → null.
 */
export function combineStats(
  squads: PairStats | null,
  history: PairStats | null,
): PairStats | null {
  if (!squads) return history;
  if (!history) return squads;
  const w = Math.min(
    MAX_HISTORY_WEIGHT,
    history.n / (history.n + HISTORY_HALF_GWS),
  );
  return {
    mu: (1 - w) * squads.mu + w * history.mu,
    sigma: Math.max(
      MIN_SIGMA,
      Math.sqrt((1 - w) * squads.sigma ** 2 + w * history.sigma ** 2),
    ),
    n: history.n,
  };
}
