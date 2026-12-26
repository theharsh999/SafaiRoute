// OWNER: Person 3
import RoutePlan from '../../models/RoutePlan.js';
import Truck from '../../models/Truck.js';
import { generateFixedBaseline } from './fixedBaselineService.js';

const DEFAULT_DIESEL_PRICE_PER_LITRE = 90;
const CO2_KG_PER_LITRE = 2.68;

function round2(value) {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function getDieselPricePerLitre() {
  const envPrice = Number(process.env.DIESEL_PRICE_PER_LITRE);
  if (Number.isFinite(envPrice) && envPrice > 0) {
    return envPrice;
  }
  return DEFAULT_DIESEL_PRICE_PER_LITRE;
}

function calculatePlanFuelLitres(plan, truckById) {
  const routes = Array.isArray(plan?.routes) ? plan.routes : [];
  let totalLitres = 0;

  for (const route of routes) {
    const distanceKm = Math.max(0, Number(route?.distanceKm) || 0);
    const truck = route?.truckId !== undefined && route?.truckId !== null
      ? truckById.get(String(route.truckId))
      : null;

    if (!truck) {
      return null;
    }

    const kmPerLitre = Number(truck.kmPerLitre);
    if (!Number.isFinite(kmPerLitre) || kmPerLitre <= 0) {
      return null;
    }

    totalLitres += distanceKm / kmPerLitre;
  }

  return totalLitres;
}

/**
 * Compare a fresh fixed baseline against the latest optimized RoutePlan.
 * Expected shape: { fixedKm, optimizedKm, litres, rupees, co2Kg }
 */
export async function getSavingsReport() {
  const optimizedPlan = await RoutePlan.findOne({ type: 'optimized' })
    .sort({ createdAt: -1 })
    .lean();

  if (!optimizedPlan) {
    return {
      fixedKm: null,
      optimizedKm: null,
      litres: null,
      rupees: null,
      co2Kg: null,
    };
  }

  const [fixedPlan, trucks] = await Promise.all([
    generateFixedBaseline(),
    Truck.find().lean(),
  ]);

  const truckById = new Map(
    trucks.map((truck) => [String(truck._id), truck])
  );

  const fixedKm = round2(Number(fixedPlan?.totalKm) || 0);
  const optimizedKm = round2(Number(optimizedPlan.totalKm) || 0);

  const fixedFuelLitres = calculatePlanFuelLitres(fixedPlan, truckById);
  const optimizedFuelLitres = calculatePlanFuelLitres(optimizedPlan, truckById);

  if (fixedFuelLitres === null || optimizedFuelLitres === null) {
    return {
      fixedKm,
      optimizedKm,
      litres: null,
      rupees: null,
      co2Kg: null,
    };
  }

  const litres = round2(fixedFuelLitres - optimizedFuelLitres);
  const dieselPrice = getDieselPricePerLitre();
  const rupees = round2(litres * dieselPrice);
  const co2Kg = round2(litres * CO2_KG_PER_LITRE);

  return {
    fixedKm,
    optimizedKm,
    litres,
    rupees,
    co2Kg,
  };
}

function getDeterministicVariationFactor(truckId) {
  const idStr = String(truckId ?? '');
  let hash = 0;
  for (let i = 0; i < idStr.length; i += 1) {
    hash = (hash * 31 + idStr.charCodeAt(i)) % 1000003;
  }
  // Deterministic offset in [-0.15, +0.15] (±15%)
  return ((hash % 31) - 15) / 100;
}

/**
 * Compare expected collected weight against deterministic simulated weighbridge readings.
 * Expected shape: [{ truckId, expectedKg, actualKg, diffPct, flagged }]
 */
export async function getAuditReport() {
  const optimizedPlan = await RoutePlan.findOne({ type: 'optimized' })
    .sort({ createdAt: -1 })
    .lean();

  if (!optimizedPlan) {
    return [];
  }

  const routes = Array.isArray(optimizedPlan.routes) ? optimizedPlan.routes : [];

  return routes.map((route) => {
    const stops = Array.isArray(route?.stops) ? route.stops : [];
    const expectedRaw = stops.reduce((sum, stop) => {
      if (stop?.kind === 'bin' && stop?.done === true) {
        return sum + Math.max(0, Number(stop.loadKg) || 0);
      }
      return sum;
    }, 0);

    const expectedKg = round2(expectedRaw);
    if (expectedKg <= 0) {
      return {
        truckId: route.truckId,
        expectedKg: 0,
        actualKg: 0,
        diffPct: 0,
        flagged: false,
      };
    }

    const variation = getDeterministicVariationFactor(route.truckId);
    const actualKg = round2(expectedKg * (1 + variation));
    const diffPct = round2((Math.abs(actualKg - expectedKg) / expectedKg) * 100);
    const flagged = diffPct > 10;

    return {
      truckId: route.truckId,
      expectedKg,
      actualKg,
      diffPct,
      flagged,
    };
  });
}
