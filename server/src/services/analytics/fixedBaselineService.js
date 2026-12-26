// OWNER: Person 3
import Bin from '../../models/Bin.js';
import Truck from '../../models/Truck.js';
import DumpYard from '../../models/DumpYard.js';
import RoutePlan from '../../models/RoutePlan.js';
import { roadKm } from '../../utils/distance.js';
import { getRouteGeometry } from '../routing/osrmGeometry.js';
import { selectAndPrioritizeBins, getBinDemandKg } from '../routing/binSelection.js';

const MAX_TRIPS_PER_TRUCK = 2;

function roundKm(value) {
  return Math.round(value * 1000) / 1000;
}

function roundKg(value) {
  return Math.round(value * 100) / 100;
}

function compareStrings(a, b) {
  const strA = String(a ?? '');
  const strB = String(b ?? '');
  if (strA < strB) return -1;
  if (strA > strB) return 1;
  return 0;
}

/**
 * Sort eligible bins in a deterministic fixed order: area -> name -> _id.
 * Unlike optimized routing, this does not prioritize by fillPct or bin type.
 */
function sortBinsFixedOrder(bins) {
  return [...bins].sort((a, b) => {
    const areaCmp = compareStrings(a.area, b.area);
    if (areaCmp !== 0) return areaCmp;
    const nameCmp = compareStrings(a.name, b.name);
    if (nameCmp !== 0) return nameCmp;
    return compareStrings(a._id, b._id);
  });
}

function sortTrucksFixedOrder(trucks) {
  return [...trucks].sort((a, b) => {
    const nameCmp = compareStrings(a.name, b.name);
    if (nameCmp !== 0) return nameCmp;
    return compareStrings(a._id, b._id);
  });
}

function findNearestDump(point, dumps) {
  let bestDump = null;
  let bestDist = Infinity;

  for (const dump of dumps) {
    const d = roundKm(roadKm({ lat: point.lat, lng: point.lng }, { lat: dump.lat, lng: dump.lng }));
    const dumpId = String(dump._id || '');
    const bestId = bestDump ? String(bestDump._id || '') : '';

    if (d < bestDist || (d === bestDist && dumpId < bestId)) {
      bestDist = d;
      bestDump = dump;
    }
  }

  return bestDump;
}

function makeDumpStop(dump) {
  return {
    kind: 'dump',
    refId: dump._id,
    lat: dump.lat,
    lng: dump.lng,
    loadKg: 0,
    done: false,
  };
}

function tryAssignBinToTruck(state, bin, demandKg, dumps) {
  if (state.status === 'full') return false;
  if (demandKg > state.capacityKg) return false;

  if (roundKg(state.loadKg + demandKg) <= state.capacityKg) {
    state.distanceKm = roundKm(
      state.distanceKm + roundKm(roadKm(state.currentPoint, { lat: bin.lat, lng: bin.lng }))
    );
    state.loadKg = roundKg(state.loadKg + demandKg);
    state.stops.push({
      kind: 'bin',
      refId: bin._id,
      lat: bin.lat,
      lng: bin.lng,
      loadKg: state.loadKg,
      done: false,
    });
    state.currentPoint = { lat: bin.lat, lng: bin.lng };
    return true;
  }

  if (state.tripsUsed < MAX_TRIPS_PER_TRUCK) {
    const dump = findNearestDump(state.currentPoint, dumps);
    if (!dump) return false;

    // Close current trip at nearest dump yard and reset loadKg to 0
    state.distanceKm = roundKm(
      state.distanceKm + roundKm(roadKm(state.currentPoint, { lat: dump.lat, lng: dump.lng }))
    );
    state.stops.push(makeDumpStop(dump));
    state.loadKg = 0;
    state.tripsUsed += 1;
    state.currentPoint = { lat: dump.lat, lng: dump.lng };

    // Start next trip with this bin
    state.distanceKm = roundKm(
      state.distanceKm + roundKm(roadKm(state.currentPoint, { lat: bin.lat, lng: bin.lng }))
    );
    state.loadKg = roundKg(demandKg);
    state.stops.push({
      kind: 'bin',
      refId: bin._id,
      lat: bin.lat,
      lng: bin.lng,
      loadKg: state.loadKg,
      done: false,
    });
    state.currentPoint = { lat: bin.lat, lng: bin.lng };
    return true;
  }

  return false;
}

/**
 * Generate a deterministic fixed-route baseline RoutePlan (`type: 'fixed'`)
 * using the same bin eligibility rules, truck capacities, and 2-trip limits
 * as optimized routing, without CVRP distance optimization, 2-opt, or OSRM.
 */
export async function generateFixedBaseline() {
  const [bins, trucks, dumps] = await Promise.all([
    Bin.find().lean(),
    Truck.find().lean(),
    DumpYard.find().lean(),
  ]);

  const eligibleBins = selectAndPrioritizeBins(bins);
  if (eligibleBins.length === 0) {
    const emptyPlan = await RoutePlan.create({
      type: 'fixed',
      totalKm: 0,
      unservedBinIds: [],
      routes: [],
    });
    return emptyPlan.toObject();
  }

  if (trucks.length === 0 || dumps.length === 0) {
    const emptyPlan = await RoutePlan.create({
      type: 'fixed',
      totalKm: 0,
      unservedBinIds: eligibleBins.map((bin) => bin._id),
      routes: [],
    });
    return emptyPlan.toObject();
  }

  const fixedBins = sortBinsFixedOrder(eligibleBins);
  const fixedTrucks = sortTrucksFixedOrder(trucks);

  const truckStates = fixedTrucks.map((truck) => ({
    truckId: truck._id,
    capacityKg: Math.max(0, Number(truck.capacityKg) || 0),
    loadKg: Math.max(0, Number(truck.loadKg) || 0),
    status: truck.status || 'idle',
    startPoint: { lat: truck.lat, lng: truck.lng },
    currentPoint: { lat: truck.lat, lng: truck.lng },
    tripsUsed: 1,
    distanceKm: 0,
    stops: [],
  }));

  const unservedBinIds = [];
  const totalBins = fixedBins.length;
  const totalTrucks = truckStates.length;

  for (let i = 0; i < totalBins; i += 1) {
    const bin = fixedBins[i];
    const demandKg = getBinDemandKg(bin);
    // Partition area-sorted bins deterministically across trucks
    const preferredIdx = Math.floor((i * totalTrucks) / totalBins);
    let assigned = false;

    for (let offset = 0; offset < totalTrucks; offset += 1) {
      const state = truckStates[(preferredIdx + offset) % totalTrucks];
      if (tryAssignBinToTruck(state, bin, demandKg, dumps)) {
        assigned = true;
        break;
      }
    }

    if (!assigned) {
      unservedBinIds.push(bin._id);
    }
  }

  const routes = [];

for (const state of truckStates) {
  if (state.stops.length === 0) continue;

  const lastStop = state.stops[state.stops.length - 1];

  if (lastStop.kind !== 'dump') {
    const finalDump = findNearestDump(state.currentPoint, dumps);

    if (finalDump) {
      state.distanceKm = roundKm(
        state.distanceKm +
          roundKm(roadKm(state.currentPoint, { lat: finalDump.lat, lng: finalDump.lng }))
      );

      state.stops.push(makeDumpStop(finalDump));
      state.loadKg = 0;
    }
  }

  const routePoints = [
    state.startPoint,
    ...state.stops.map((stop) => ({
      lat: stop.lat,
      lng: stop.lng,
    })),
  ];

  const {
    geometry,
    distanceKm: osrmDistanceKm,
    usedFallback,
  } = await getRouteGeometry(routePoints);

  const finalDistanceKm =
    !usedFallback && osrmDistanceKm !== null
      ? osrmDistanceKm
      : state.distanceKm;

  routes.push({
    truckId: state.truckId,
    distanceKm: roundKm(finalDistanceKm),
    geometry,
    stops: state.stops,
  });
}

const totalKm = roundKm(
  routes.reduce((sum, route) => sum + route.distanceKm, 0)
);

  const savedPlan = await RoutePlan.create({
    type: 'fixed',
    totalKm,
    unservedBinIds,
    routes,
  });

  return savedPlan.toObject();
}
