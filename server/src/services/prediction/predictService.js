// OWNER: Person 3
import fs from 'node:fs';
import Bin from '../../models/Bin.js';
import {
  BASE_RATES,
  PREDICTION_FACTORS,
  MIN_FILL_PCT,
  MAX_FILL_PCT,
} from './predictionConfig.js';

const MS_PER_DAY = 1000 * 60 * 60 * 24;

function loadFestivalDates() {
  const fileUrl = new URL('./festivals.json', import.meta.url);
  const raw = fs.readFileSync(fileUrl, 'utf-8');
  const parsed = JSON.parse(raw);
  const entries = Array.isArray(parsed?.festivals) ? parsed.festivals : [];

  return new Set(
    entries
      .map((entry) => (typeof entry === 'string' ? entry : entry?.date))
      .filter((dateStr) => typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr))
  );
}

const FESTIVAL_DATES = loadFestivalDates();

function createPredictionError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function formatLocalDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isWeekend(date) {
  const dayOfWeek = date.getDay();
  return dayOfWeek === 0 || dayOfWeek === 6;
}

function computeDaysSincePickup(lastCollectedAt, nowDate, binLabel) {
  if (!lastCollectedAt) {
    throw createPredictionError(`Missing lastCollectedAt date for bin "${binLabel}"`);
  }

  const lastDate = lastCollectedAt instanceof Date ? lastCollectedAt : new Date(lastCollectedAt);
  if (Number.isNaN(lastDate.getTime())) {
    throw createPredictionError(`Invalid lastCollectedAt date for bin "${binLabel}"`);
  }

  const diffDays = (nowDate.getTime() - lastDate.getTime()) / MS_PER_DAY;
  return Math.max(0, diffDays);
}

const SUPPORTED_SCENARIOS = new Set(['normal', 'festival', 'rain']);

function resolveScenario(scenario) {
  if (scenario === undefined || scenario === null || scenario === '') {
    return null;
  }
  const normalized = String(scenario).trim().toLowerCase();
  if (!SUPPORTED_SCENARIOS.has(normalized)) {
    throw createPredictionError(
      `Unsupported prediction scenario "${scenario}". Expected "normal", "festival", or "rain".`
    );
  }
  return normalized;
}

function resolveFestivalFactor(nowDate, scenario) {
  if (scenario === 'festival') {
    return PREDICTION_FACTORS.festival;
  }
  if (scenario === 'normal' || scenario === 'rain') {
    return PREDICTION_FACTORS.normalFestival;
  }
  return FESTIVAL_DATES.has(formatLocalDate(nowDate))
    ? PREDICTION_FACTORS.festival
    : PREDICTION_FACTORS.normalFestival;
}

function resolveRainFactor(scenario) {
  if (scenario === 'rain') {
    return PREDICTION_FACTORS.heavyRain;
  }
  return PREDICTION_FACTORS.normalRain;
}

/**
 * Compute rule-based fill percentage (0-100) for a single bin.
 * Formula: min(100, daysSincePickup * baseRate[type] * dayFactor * festivalFactor * rainFactor)
 */
export function calculateBinFillPct(bin, options = {}) {
  if (!bin || typeof bin !== 'object') {
    throw createPredictionError('Bin object is required for fill prediction');
  }

  const binLabel = bin.name || String(bin._id || 'unknown');
  const type = typeof bin.type === 'string' ? bin.type.trim().toLowerCase() : '';

  if (!Object.hasOwn(BASE_RATES, type)) {
    throw createPredictionError(`Unsupported bin type "${bin.type}" for bin "${binLabel}"`);
  }

  const nowDate = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
  if (Number.isNaN(nowDate.getTime())) {
    throw createPredictionError('Invalid reference date provided for prediction');
  }

  const scenario = resolveScenario(options.scenario);
  const daysSincePickup = computeDaysSincePickup(bin.lastCollectedAt, nowDate, binLabel);
  const baseRate = BASE_RATES[type];
  const dayFactor =
    type === 'market' && isWeekend(nowDate)
      ? PREDICTION_FACTORS.weekendMarket
      : PREDICTION_FACTORS.normalDay;
  const festivalFactor = resolveFestivalFactor(nowDate, scenario);
  const rainFactor = resolveRainFactor(scenario);

  const rawFill = daysSincePickup * baseRate * dayFactor * festivalFactor * rainFactor;
  const clamped = Math.min(MAX_FILL_PCT, Math.max(MIN_FILL_PCT, Math.round(rawFill)));

  return clamped;
}

/**
 * Rule-based fill percentage estimation for all bins.
 * Persists updated fillPct values to MongoDB and returns the updated Bin[].
 */
export async function predictBinFills(options = {}) {
  const nowDate = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
  if (Number.isNaN(nowDate.getTime())) {
    throw createPredictionError('Invalid reference date provided for prediction');
  }

  const scenario = resolveScenario(options.scenario);

  const bins = await Bin.find().sort({ area: 1, name: 1 }).lean();
  if (bins.length === 0) {
    return [];
  }

  const operations = bins.map((bin) => {
    const fillPct = calculateBinFillPct(bin, { now: nowDate, scenario });
    return {
      updateOne: {
        filter: { _id: bin._id },
        update: { $set: { fillPct } },
      },
    };
  });

  await Bin.bulkWrite(operations);

  return Bin.find().sort({ area: 1, name: 1 }).lean();
}
