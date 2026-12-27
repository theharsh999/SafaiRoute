// OWNER: Person 3

/**
 * Rule-based daily fill rate (% per day) for each supported bin type.
 * Source: docs/TEAM_CONTEXT.md
 */
export const BASE_RATES = {
  market: 55,
  commercial: 40,
  hospital: 35,
  residential: 30,
};

/**
 * Multipliers applied on top of the base fill rate.
 * Note: rainFactor stays at 1.0 in Task 1 (weather integration comes later).
 */
export const PREDICTION_FACTORS = {
  weekendMarket: 1.2,
  normalDay: 1.0,
  festival: 1.3,
  normalFestival: 1.0,
  heavyRain: 1.1,
  normalRain: 1.0,
};

export const MIN_FILL_PCT = 0;
export const MAX_FILL_PCT = 100;
