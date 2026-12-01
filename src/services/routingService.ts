import { DEFAULT_INTEREST, INTEREST_MAP } from '../data/interests';
import type {
  ActivityMode,
  GeneratedRoute,
  InterestId,
  LatLng,
  ManeuverType,
  POI,
  PoiSourcesConfig,
  SurfacePreference,
  TurnStep,
} from '../types';
import {
  bearingDegrees,
  computeCumulativeDistances,
  destinationPoint,
  haversineMeters,
  interpolateAlongRoute,
  projectOntoRoute,
} from '../utils/geo';
import { fetchElevationProfile } from './elevationService';
import { enrichPoisWithWikipedia, fetchPoisAround, fetchTrailNodesAround } from './poiService';

interface RoutingResult {
  coordinates: [number, number][];
  distanceMeters: number;
  durationSeconds: number;
  steps: TurnStep[];
  unpavedPercent?: number;
  provider: 'brouter' | 'openrouteservice' | 'osrm';
}

interface LoopWaypointBuild {
  waypoints: LatLng[];
  selectedPois: POI[];
}

/**
 * Build an oval/teardrop loop skeleton of radius `loopRadiusMeters` in compass direction
 * `sectorCenterDeg`, snapping each geometric anchor to the highest-scoring nearby POI
 * so the route hits maximum POIs while accurately achieving the requested distance.
 */
function buildCalibratedLoopWaypoints(
  start: LatLng,
  allPois: POI[],
  loopRadiusMeters: number,
  sectorCenterDeg: number,
  targetDistanceKm: number,
  trailNodes: LatLng[] = []
): LoopWaypointBuild {
  // 4 anchors for short routes (<5km), 5 anchors for medium/long routes (>=5km)
  const anchorTemplates: Array<{ angleOffset: number; radiusFactor: number }> =
    targetDistanceKm < 5
      ? [
          { angleOffset: -42, radiusFactor: 0.65 },
          { angleOffset: -12, radiusFactor: 0.96 },
          { angleOffset: 18, radiusFactor: 0.94 },
          { angleOffset: 44, radiusFactor: 0.62 },
        ]
      : [
          { angleOffset: -44, radiusFactor: 0.56 },
          { angleOffset: -22, radiusFactor: 0.9 },
          { angleOffset: 0, radiusFactor: 1.0 },
          { angleOffset: 22, radiusFactor: 0.9 },
          { angleOffset: 44, radiusFactor: 0.56 },
        ];

  // Generous snap radius so anchors aggressively prioritize real POIs!
  const snapRadius = Math.max(480, Math.min(loopRadiusMeters * 0.68, 2200));
  const minPoiSpacing = Math.max(150, Math.min(loopRadiusMeters * 0.22, 650));

  const usedPoiIds = new Set<string>();
  const selectedPois: POI[] = [];
  const innerWaypoints: LatLng[] = [];

  // In 'trails' mode, dedicate alternating anchors to real unpaved trails so the loop
  // actively enters forest/unpaved paths (e.g. off Monninxstraat) instead of sticking to paved village roads!
  const findNearestTrail = (anchor: LatLng): LatLng | null => {
    if (trailNodes.length === 0) return null;
    let nearestTrail: LatLng | null = null;
    let nearestDist = Math.max(550, loopRadiusMeters * 0.6);
    for (const tn of trailNodes) {
      const d = haversineMeters(anchor, tn);
      if (d < nearestDist && haversineMeters(start, tn) >= 120) {
        nearestDist = d;
        nearestTrail = tn;
      }
    }
    return nearestTrail;
  };

  for (let idx = 0; idx < anchorTemplates.length; idx++) {
    const tpl = anchorTemplates[idx];
    const bearing = (sectorCenterDeg + tpl.angleOffset + 360) % 360;
    const anchor = destinationPoint(start, bearing, loopRadiusMeters * tpl.radiusFactor);

    // When unpaved trails are requested, force at least 2 anchors (index 1 & 2/3) onto real trails!
    const preferTrailOnThisAnchor = trailNodes.length > 0 && (idx === 1 || idx === 3);
    if (preferTrailOnThisAnchor) {
      const trailPt = findNearestTrail(anchor);
      if (trailPt) {
        innerWaypoints.push(trailPt);
        continue;
      }
    }

    // Find best unused POI within snapRadius of this anchor
    let bestPoi: POI | null = null;
    let bestCombinedScore = -Infinity;

    for (const poi of allPois) {
      if (usedPoiIds.has(poi.id)) continue;
      const distToAnchor = haversineMeters(anchor, { lat: poi.lat, lng: poi.lng });
      if (distToAnchor > snapRadius) continue;

      const tooCloseToPicked = selectedPois.some(
        (p) => haversineMeters({ lat: p.lat, lng: p.lng }, { lat: poi.lat, lng: poi.lng }) < minPoiSpacing
      );
      if (tooCloseToPicked) continue;

      // Skip POIs directly on top of the start point (< 90m)
      if (haversineMeters(start, { lat: poi.lat, lng: poi.lng }) < 90) {
        continue;
      }

      // Strongly prioritize high-quality POIs while respecting loop shape
      const proximityBonus = (1 - distToAnchor / snapRadius) * 40;
      const combined = poi.score * 0.85 + proximityBonus;

      if (combined > bestCombinedScore) {
        bestCombinedScore = combined;
        bestPoi = poi;
      }
    }

    if (bestPoi) {
      usedPoiIds.add(bestPoi.id);
      selectedPois.push(bestPoi);
      innerWaypoints.push({ lat: bestPoi.lat, lng: bestPoi.lng });
    } else {
      innerWaypoints.push(findNearestTrail(anchor) ?? anchor);
    }
  }

  // POI-First Guarantee: if fewer than 3 POIs snapped to anchors, insert top nearby POIs in the loop band
  if (selectedPois.length < 3 && allPois.length > 0) {
    const candidates = allPois
      .filter((poi) => {
        if (usedPoiIds.has(poi.id)) return false;
        const d = haversineMeters(start, { lat: poi.lat, lng: poi.lng });
        return d >= 100 && d <= loopRadiusMeters * 1.25;
      })
      .sort((a, b) => b.score - a.score);

    for (const poi of candidates) {
      if (selectedPois.length >= 4) break;
      const tooClose = selectedPois.some(
        (p) => haversineMeters({ lat: p.lat, lng: p.lng }, { lat: poi.lat, lng: poi.lng }) < 140
      );
      if (tooClose) continue;
      usedPoiIds.add(poi.id);
      selectedPois.push(poi);
      innerWaypoints.push({ lat: poi.lat, lng: poi.lng });
    }

    // Re-order all inner waypoints clockwise around centroid so the loop stays smooth
    if (innerWaypoints.length > 2) {
      const allPts = [start, ...innerWaypoints];
      const centroid: LatLng = {
        lat: allPts.reduce((s, p) => s + p.lat, 0) / allPts.length,
        lng: allPts.reduce((s, p) => s + p.lng, 0) / allPts.length,
      };
      const startAngle = bearingDegrees(centroid, start);
      innerWaypoints.sort((a, b) => {
        const angA = (bearingDegrees(centroid, a) - startAngle + 360) % 360;
        const angB = (bearingDegrees(centroid, b) - startAngle + 360) % 360;
        return angA - angB;
      });
    }
  }

  return {
    waypoints: [start, ...innerWaypoints, start],
    selectedPois,
  };
}

/** Map OSRM maneuver type + modifier to our ManeuverType + Dutch instruction */
function translateOsrmStep(
  maneuver: { type: string; modifier?: string; exit?: number; location: [number, number] },
  streetName: string,
  index: number,
  distanceMeters: number,
  durationSeconds: number,
  cumulativeDistanceMeters: number
): TurnStep {
  const street = streetName?.trim() || '';
  const opStraat = street ? ` op ${street}` : '';
  const naarStraat = street ? ` naar ${street}` : '';
  const mod = maneuver.modifier || '';

  let maneuverType: ManeuverType = 'straight';
  let instruction = `Ga rechtdoor${opStraat}`;

  if (maneuver.type === 'depart') {
    maneuverType = 'depart';
    instruction = street ? `Vertrek via ${street}` : 'Start de lusroute';
  } else if (maneuver.type === 'arrive') {
    maneuverType = 'arrive';
    instruction = 'Je bent terug bij het startpunt!';
  } else if (maneuver.type === 'roundabout' || maneuver.type === 'rotary') {
    maneuverType = 'roundabout';
    const exit = maneuver.exit || 1;
    instruction = `Neem op de rotonde de ${exit}e afslag${naarStraat}`;
  } else if (maneuver.type === 'fork') {
    if (mod.includes('left')) {
      maneuverType = 'fork-left';
      instruction = `Houd links aan bij de splitsing${opStraat}`;
    } else {
      maneuverType = 'fork-right';
      instruction = `Houd rechts aan bij de splitsing${opStraat}`;
    }
  } else {
    switch (mod) {
      case 'left':
        maneuverType = 'turn-left';
        instruction = `Sla linksaf${opStraat}`;
        break;
      case 'right':
        maneuverType = 'turn-right';
        instruction = `Sla rechtsaf${opStraat}`;
        break;
      case 'slight left':
        maneuverType = 'turn-slight-left';
        instruction = `Buig flauw links af${opStraat}`;
        break;
      case 'slight right':
        maneuverType = 'turn-slight-right';
        instruction = `Buig flauw rechts af${opStraat}`;
        break;
      case 'sharp left':
        maneuverType = 'turn-sharp-left';
        instruction = `Sla scherp linksaf${opStraat}`;
        break;
      case 'sharp right':
        maneuverType = 'turn-sharp-right';
        instruction = `Sla scherp rechtsaf${opStraat}`;
        break;
      case 'uturn':
        maneuverType = 'uturn';
        instruction = `Keer om${opStraat}`;
        break;
      default:
        maneuverType = 'straight';
        instruction = `Volg de weg rechtdoor${opStraat}`;
    }
  }

  return {
    index,
    instruction,
    streetName: street,
    distanceMeters,
    durationSeconds,
    maneuverType,
    location: { lat: maneuver.location[1], lng: maneuver.location[0] },
    cumulativeDistanceMeters,
  };
}

/**
 * Route via free BRouter (https://brouter.de/brouter) — the gold standard for European
 * unpaved hiking trails (`hiking-mountain`), MTB/gravel (`mtb`), and scenic cycling (`trekking`).
 * Actively avoids N-roads/highways and prioritizes forest paths & unpaved trails!
 */
async function routeWithBRouter(
  waypoints: LatLng[],
  activity: ActivityMode,
  surfacePreference: SurfacePreference = 'trails'
): Promise<RoutingResult> {
  const profile =
    activity === 'walking'
      ? 'hiking-mountain'
      : surfacePreference === 'paved'
        ? 'fastbike'
        : 'trekking';

  const lonlats = waypoints.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join('|');
  const url = `https://brouter.de/brouter?lonlats=${encodeURIComponent(
    lonlats
  )}&profile=${profile}&alternativeidx=0&format=geojson&timode=3`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
  const resp = await fetch(url, { signal: controller.signal });
  clearTimeout(timer);
  if (!resp.ok) {
    throw new Error(`BRouter HTTP ${resp.status}`);
  }

  const data = await resp.json();
  const feature = data?.features?.[0];
  if (!feature?.geometry?.coordinates?.length) {
    throw new Error('Geen route gevonden via BRouter');
  }

  const rawCoords: number[][] = feature.geometry.coordinates;
  const coords: [number, number][] = rawCoords.map((c) => [c[0], c[1]]);
  const cumDists = computeCumulativeDistances(coords);
  const props = feature.properties || {};
  const totalDistance = Number(props['track-length']) || cumDists[cumDists.length - 1] || 0;
  const totalDuration = Number(props['total-time']) || Math.round(totalDistance / 1.3);

  // Compute exact percentage of unpaved / hiking trail segments from BRouter WayTags
  const messages: string[][] = Array.isArray(props.messages) ? props.messages : [];
  let unpavedMeters = 0;
  let taggedMeters = 0;
  for (let i = 1; i < messages.length; i++) {
    const segDist = Number(messages[i][3]) || 0;
    const wayTags = String(messages[i][9] || '');
    taggedMeters += segDist;
    if (
      /highway=(path|track|bridleway|footway)|surface=(unpaved|gravel|fine_gravel|compacted|dirt|earth|ground|sand|grass|woodchips|mud)|tracktype=grade[2-5]/i.test(
        wayTags
      ) &&
      !/surface=(asphalt|paved|concrete)/i.test(wayTags)
    ) {
      unpavedMeters += segDist;
    }
  }
  const unpavedPercent =
    taggedMeters > 0 ? Math.min(100, Math.round((unpavedMeters / taggedMeters) * 100)) : undefined;

  // Translate BRouter voicehints [coordIdx, cmd, exit, distM, angle] into Dutch TurnSteps
  const steps: TurnStep[] = [
    {
      index: 0,
      instruction:
        activity === 'walking' ? 'Start de wandellus over het pad' : 'Start de fietslus',
      streetName: '',
      distanceMeters: 0,
      durationSeconds: 0,
      maneuverType: 'depart',
      location: { lat: coords[0][1], lng: coords[0][0] },
      cumulativeDistanceMeters: 0,
    },
  ];

  const voicehints: Array<[number, number, number, number, number]> = Array.isArray(props.voicehints)
    ? props.voicehints
    : [];

  const mapBRouterCmd = (
    cmd: number,
    exit: number
  ): { type: ManeuverType; text: string } => {
    switch (cmd) {
      case 2:
        return { type: 'turn-left', text: 'Sla linksaf' };
      case 3:
        return { type: 'turn-slight-left', text: 'Buig flauw links af' };
      case 4:
        return { type: 'turn-sharp-left', text: 'Sla scherp linksaf' };
      case 5:
        return { type: 'turn-right', text: 'Sla rechtsaf' };
      case 6:
        return { type: 'turn-slight-right', text: 'Buig flauw rechts af' };
      case 7:
        return { type: 'turn-sharp-right', text: 'Sla scherp rechtsaf' };
      case 8:
        return { type: 'fork-left', text: 'Houd links aan' };
      case 9:
        return { type: 'fork-right', text: 'Houd rechts aan' };
      case 10:
      case 11:
        return { type: 'uturn', text: 'Keer om' };
      case 13:
        return {
          type: 'roundabout',
          text: `Neem op de rotonde de ${exit || 1}e afslag`,
        };
      default:
        return { type: 'straight', text: 'Volg het pad rechtdoor' };
    }
  };

  for (const hint of voicehints) {
    const [coordIdx, cmd, exit, distM] = hint;
    const clampedIdx = Math.min(coords.length - 1, Math.max(0, coordIdx));
    const mapped = mapBRouterCmd(cmd, exit);
    steps.push({
      index: steps.length,
      instruction: mapped.text,
      streetName: '',
      distanceMeters: Math.round(distM || 0),
      durationSeconds: Math.round((distM || 0) / 1.3),
      maneuverType: mapped.type,
      location: { lat: coords[clampedIdx][1], lng: coords[clampedIdx][0] },
      cumulativeDistanceMeters: cumDists[clampedIdx] ?? 0,
    });
  }

  const last = coords[coords.length - 1];
  steps.push({
    index: steps.length,
    instruction: 'Je bent terug bij het startpunt!',
    streetName: '',
    distanceMeters: 0,
    durationSeconds: 0,
    maneuverType: 'arrive',
    location: { lat: last[1], lng: last[0] },
    cumulativeDistanceMeters: totalDistance,
  });

  return {
    coordinates: coords,
    distanceMeters: totalDistance,
    durationSeconds: totalDuration,
    steps,
    unpavedPercent,
    provider: 'brouter',
  };
}

/** Route via OpenRouteService (supports foot-hiking & cycling-mountain for unpaved trails!) */
async function routeWithOpenRouteService(
  waypoints: LatLng[],
  activity: ActivityMode,
  apiKey: string,
  surfacePreference: SurfacePreference = 'balanced'
): Promise<RoutingResult> {
  const profile =
    activity === 'walking'
      ? surfacePreference === 'trails'
        ? 'foot-hiking'
        : 'foot-walking'
      : surfacePreference === 'trails'
        ? 'cycling-mountain'
        : surfacePreference === 'paved'
          ? 'cycling-road'
          : 'cycling-regular';

  const body: Record<string, unknown> = {
    coordinates: waypoints.map((p) => [p.lng, p.lat]),
    language: 'nl',
    instructions: true,
    preference: surfacePreference === 'trails' ? 'recommended' : 'shortest',
  };

  if (surfacePreference === 'paved' && activity === 'walking') {
    body.options = { avoid_features: ['steps'] };
  }

  const resp = await fetch(`https://api.openrouteservice.org/v2/directions/${profile}/geojson`, {
    method: 'POST',
    headers: {
      Authorization: apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    throw new Error(`OpenRouteService fout (${resp.status})`);
  }

  const data = await resp.json();
  const feature = data.features?.[0];
  if (!feature) throw new Error('Geen route gevonden via OpenRouteService');

  const coords: [number, number][] = feature.geometry.coordinates;
  const summary = feature.properties.summary;
  const segments = feature.properties.segments || [];

  const steps: TurnStep[] = [];
  let cumDist = 0;

  const mapOrsType = (type: number): ManeuverType => {
    switch (type) {
      case 0:
        return 'turn-left';
      case 1:
        return 'turn-right';
      case 2:
        return 'turn-sharp-left';
      case 3:
        return 'turn-sharp-right';
      case 4:
      case 12:
        return 'turn-slight-left';
      case 5:
      case 13:
        return 'turn-slight-right';
      case 6:
        return 'straight';
      case 7:
      case 8:
        return 'roundabout';
      case 9:
        return 'uturn';
      case 10:
        return 'arrive';
      case 11:
        return 'depart';
      default:
        return 'straight';
    }
  };

  for (const seg of segments) {
    for (const st of seg.steps || []) {
      const wpIdx = st.way_points?.[0] ?? 0;
      const coord = coords[wpIdx] ?? coords[0];
      steps.push({
        index: steps.length,
        instruction: st.instruction,
        streetName: st.name && st.name !== '-' ? st.name : '',
        distanceMeters: st.distance || 0,
        durationSeconds: st.duration || 0,
        maneuverType: mapOrsType(st.type),
        location: { lat: coord[1], lng: coord[0] },
        cumulativeDistanceMeters: cumDist,
      });
      cumDist += st.distance || 0;
    }
  }

  return {
    coordinates: coords,
    distanceMeters: summary.distance,
    durationSeconds: summary.duration,
    steps,
    provider: 'openrouteservice',
  };
}

/** Route via free public OSRM OpenStreetMap.de foot/bike servers (0 API key needed!) */
async function routeWithOsrm(waypoints: LatLng[], activity: ActivityMode): Promise<RoutingResult> {
  const coordStr = waypoints.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const endpoints =
    activity === 'walking'
      ? [
          `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${coordStr}?overview=full&geometries=geojson&steps=true`,
          `https://router.project-osrm.org/route/v1/foot/${coordStr}?overview=full&geometries=geojson&steps=true`,
        ]
      : [
          `https://routing.openstreetmap.de/routed-bike/route/v1/bike/${coordStr}?overview=full&geometries=geojson&steps=true`,
          `https://router.project-osrm.org/route/v1/bike/${coordStr}?overview=full&geometries=geojson&steps=true`,
        ];

  let data: any = null;
  let lastErr: unknown = null;

  for (const url of endpoints) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 14000);
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok) throw new Error(`OSRM HTTP ${resp.status}`);
      const json = await resp.json();
      if (json.code === 'Ok' && json.routes?.[0]) {
        data = json;
        break;
      }
    } catch (err) {
      lastErr = err;
    }
  }

  if (!data?.routes?.[0]) {
    throw new Error(`Kon geen route berekenen via OSRM (${String(lastErr)})`);
  }

  const route = data.routes[0];
  const coords: [number, number][] = route.geometry.coordinates;
  const steps: TurnStep[] = [];
  let cumDist = 0;

  for (let legIdx = 0; legIdx < route.legs.length; legIdx++) {
    const leg = route.legs[legIdx];
    const isLastLeg = legIdx === route.legs.length - 1;

    for (const st of leg.steps || []) {
      if (st.maneuver?.type === 'arrive' && !isLastLeg) {
        continue;
      }
      if (st.maneuver?.type === 'depart' && legIdx > 0) {
        continue;
      }

      steps.push(
        translateOsrmStep(
          st.maneuver,
          st.name || '',
          steps.length,
          st.distance || 0,
          st.duration || 0,
          cumDist
        )
      );
      cumDist += st.distance || 0;
    }
  }

  return {
    coordinates: coords,
    distanceMeters: route.distance,
    durationSeconds: route.duration,
    steps,
    provider: 'osrm',
  };
}

/**
 * Select `desiredCount` POIs from `pool` evenly distributed across the full route length
 * (`0` to `totalDistanceMeters`), picking the highest-scoring POI per segment and always
 * preserving user-added custom stops.
 */
export function selectEvenlySpacedPois(
  pool: POI[],
  totalDistanceMeters: number,
  desiredCount: number
): POI[] {
  if (pool.length === 0) return [];
  const customStops = pool.filter((p) => p.isCustomStop);
  const regular = pool.filter((p) => !p.isCustomStop);
  const clampedTarget = Math.max(1, Math.min(pool.length, Math.round(desiredCount)));

  if (clampedTarget >= pool.length) {
    return [...pool].sort((a, b) => (a.routeDistanceMeters ?? 0) - (b.routeDistanceMeters ?? 0));
  }

  const remainingSlots = Math.max(0, clampedTarget - customStops.length);
  const picked: POI[] = [...customStops];
  const pickedIds = new Set(picked.map((p) => p.id));

  if (remainingSlots > 0 && regular.length > 0) {
    const safeTotal = Math.max(100, totalDistanceMeters);
    const segmentSize = safeTotal / remainingSlots;
    const byScore = [...regular].sort((a, b) => b.score - a.score);

    // Pass 1: pick the highest-scoring POI in each equal distance segment along the route
    for (let seg = 0; seg < remainingSlots; seg++) {
      const segStart = seg * segmentSize;
      const segEnd = seg === remainingSlots - 1 ? safeTotal + 1 : (seg + 1) * segmentSize;
      const bestInSeg = byScore.find(
        (p) =>
          !pickedIds.has(p.id) &&
          (p.routeDistanceMeters ?? 0) >= segStart &&
          (p.routeDistanceMeters ?? 0) < segEnd
      );
      if (bestInSeg) {
        picked.push(bestInSeg);
        pickedIds.add(bestInSeg.id);
      }
    }

    // Pass 2: if some segments had no POIs, fill remaining slots maximizing spacing along the route
    while (picked.length < clampedTarget) {
      const candidates = regular.filter((p) => !pickedIds.has(p.id));
      if (candidates.length === 0) break;

      let bestCandidate: POI | null = null;
      let bestMetric = -Infinity;

      for (const cand of candidates) {
        const dCand = cand.routeDistanceMeters ?? 0;
        const minGap =
          picked.length === 0
            ? safeTotal
            : Math.min(...picked.map((p) => Math.abs((p.routeDistanceMeters ?? 0) - dCand)));
        // Prioritize widest gap along route, with score as tie-breaker
        const metric = minGap + cand.score * 2;
        if (metric > bestMetric) {
          bestMetric = metric;
          bestCandidate = cand;
        }
      }

      if (!bestCandidate) break;
      picked.push(bestCandidate);
      pickedIds.add(bestCandidate.id);
    }
  }

  return picked.sort((a, b) => (a.routeDistanceMeters ?? 0) - (b.routeDistanceMeters ?? 0));
}

/** Main entry point: discover POIs, calibrate loop waypoints to within ±10% of target distance, and enrich POIs */
export async function generateLoopRoute(params: {
  start: LatLng;
  activity: ActivityMode;
  surfacePreference?: SurfacePreference;
  targetDistanceKm: number;
  selectedInterests: InterestId[];
  customInterests?: string[];
  sectorIndex: number;
  speedKmh: number;
  orsApiKey?: string;
  googlePlacesApiKey?: string;
  geoapifyApiKey?: string;
  opentripmapApiKey?: string;
  geminiApiKey?: string;
  poiSources?: PoiSourcesConfig;
  onProgress?: (message: string) => void;
}): Promise<GeneratedRoute> {
  const {
    start,
    activity,
    surfacePreference = 'balanced',
    targetDistanceKm,
    selectedInterests,
    customInterests = [],
    sectorIndex,
    speedKmh,
    orsApiKey,
    googlePlacesApiKey,
    geoapifyApiKey,
    opentripmapApiKey,
    geminiApiKey,
    poiSources,
    onProgress,
  } = params;

  const effectiveInterests: InterestId[] =
    selectedInterests.length > 0 ? selectedInterests : [DEFAULT_INTEREST];

  const targetMeters = targetDistanceKm * 1000;

  // Initial teardrop loop radius: street perimeter ≈ 3.35 * R
  let loopRadius = Math.max(320, targetMeters / 3.35);

  onProgress?.(
    surfacePreference === 'trails'
      ? 'POIs & onverharde wandelpaden zoeken...'
      : 'Interessante plekken (POIs) zoeken rond jouw startpunt...'
  );
  // Search a full circle around start so we can pick the POI-richest direction!
  const searchRadius = Math.max(1200, Math.min(10000, Math.round(loopRadius * 1.25)));
  const [allPois, trailNodes] = await Promise.all([
    fetchPoisAround(
      start,
      searchRadius,
      selectedInterests,
      geoapifyApiKey,
      opentripmapApiKey,
      poiSources,
      googlePlacesApiKey,
      customInterests
    ),
    surfacePreference === 'trails'
      ? fetchTrailNodesAround(start, searchRadius)
      : Promise.resolve([]),
  ]);

  // Rank the 4 compass sectors by POI score + unpaved trail bonus (when 'trails' is selected!)
  const candidateSectors = [35, 125, 215, 305];
  const angleDiff = (a: number, b: number) => {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  };
  const rankedSectors = [...candidateSectors].sort((degA, degB) => {
    const scoreFor = (deg: number) => {
      const poiScore = allPois.reduce((sum, p) => {
        const d = haversineMeters(start, { lat: p.lat, lng: p.lng });
        if (d < 90 || d > loopRadius * 1.3) return sum;
        const brng = bearingDegrees(start, { lat: p.lat, lng: p.lng });
        return angleDiff(brng, deg) <= 60 ? sum + p.score : sum;
      }, 0);
      const trailScore =
        surfacePreference === 'trails'
          ? trailNodes.reduce((sum, tn) => {
              const d = haversineMeters(start, tn);
              if (d < 120 || d > loopRadius * 1.25) return sum;
              const brng = bearingDegrees(start, tn);
              return angleDiff(brng, deg) <= 60 ? sum + 35 : sum;
            }, 0)
          : 0;
      return poiScore + trailScore;
    };
    return scoreFor(degB) - scoreFor(degA);
  });
  const sectorCenterDeg = rankedSectors[sectorIndex % rankedSectors.length];

  const computeRoute = async (wps: LatLng[]): Promise<RoutingResult> => {
    // For unpaved trails / hiking paths, BRouter (hiking-mountain / mtb) is dramatically better
    // than OSRM/ORS at avoiding N-roads and choosing real forest/unpaved paths!
    if (surfacePreference === 'trails') {
      try {
        return await routeWithBRouter(wps, activity, surfacePreference);
      } catch (err) {
        console.warn('BRouter failed, falling back to ORS/OSRM:', err);
      }
    }
    if (orsApiKey && orsApiKey.trim().length > 10) {
      try {
        return await routeWithOpenRouteService(wps, activity, orsApiKey.trim(), surfacePreference);
      } catch (err) {
        console.warn('ORS failed, falling back to BRouter/OSRM:', err);
      }
    }
    try {
      return await routeWithBRouter(wps, activity, surfacePreference);
    } catch {
      return routeWithOsrm(wps, activity);
    }
  };

  onProgress?.(
    activity === 'walking'
      ? `Wandellus van ${targetDistanceKm.toFixed(1).replace('.', ',')} km uitstippelen...`
      : `Fietslus van ${targetDistanceKm.toFixed(1).replace('.', ',')} km uitstippelen...`
  );

  let bestRouting: RoutingResult | null = null;
  let bestSelectedPois: POI[] = [];
  let bestErrorRatio = Infinity;

  // Up to 4 fast calibration passes to converge reliably within ±10% (0.90..1.10)
  const MAX_ITERATIONS = 4;
  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    const built = buildCalibratedLoopWaypoints(
      start,
      allPois,
      loopRadius,
      sectorCenterDeg,
      targetDistanceKm,
      trailNodes
    );

    const candidate = await computeRoute(built.waypoints);
    const ratio = candidate.distanceMeters / targetMeters;
    const errorRatio = Math.abs(ratio - 1);

    if (errorRatio < bestErrorRatio) {
      bestErrorRatio = errorRatio;
      bestRouting = candidate;
      bestSelectedPois = built.selectedPois;
    }

    // Within ±9% -> great match, stop immediately!
    if (errorRatio <= 0.09) {
      break;
    }

    if (iter < MAX_ITERATIONS - 1) {
      onProgress?.(
        `Afstand kalibreren (${(candidate.distanceMeters / 1000).toFixed(1).replace('.', ',')} km → ${targetDistanceKm.toFixed(1).replace('.', ',')} km)...`
      );
      // Scale radius proportionally toward target distance (with gentle clamping to avoid overshoot)
      const rawScale = targetMeters / Math.max(250, candidate.distanceMeters);
      const dampedScale = 1 + (rawScale - 1) * 0.9;
      const clampedScale = Math.min(2.1, Math.max(0.45, dampedScale));
      loopRadius = Math.max(250, loopRadius * clampedScale);
    }
  }

  if (!bestRouting) {
    throw new Error('Kon geen geschikte lusroute berekenen.');
  }

  const cumulativeDistances = computeCumulativeDistances(bestRouting.coordinates);

  // Discover additional POIs along the far side of the loop (33% and 67% along the route)!
  // In dense cities like Rome/Paris, geo-search around `start` alone fills its 50-item limit within 400m.
  onProgress?.('Bezienswaardigheden langs de hele lus verzamelen...');
  const totalDist = bestRouting.distanceMeters;
  const pt33 = interpolateAlongRoute(totalDist * 0.33, bestRouting.coordinates, cumulativeDistances).position;
  const pt67 = interpolateAlongRoute(totalDist * 0.67, bestRouting.coordinates, cumulativeDistances).position;
  const subRadius = Math.max(600, Math.min(3500, Math.round(totalDist / 5)));

  const [farPois1, farPois2] = await Promise.all([
    fetchPoisAround(
      pt33,
      subRadius,
      selectedInterests,
      geoapifyApiKey,
      opentripmapApiKey,
      poiSources,
      googlePlacesApiKey,
      customInterests
    ),
    fetchPoisAround(
      pt67,
      subRadius,
      selectedInterests,
      geoapifyApiKey,
      opentripmapApiKey,
      poiSources,
      googlePlacesApiKey,
      customInterests
    ),
  ]);

  // Merge all discovered POIs (start + 33% + 67%) without duplicates
  const combinedAllPois: POI[] = [...allPois];
  const seenGlobalIds = new Set(combinedAllPois.map((p) => p.id));
  const seenGlobalNames = new Set(combinedAllPois.map((p) => p.name.toLowerCase().trim()));
  for (const p of [...farPois1, ...farPois2]) {
    const key = p.name.toLowerCase().trim();
    if (seenGlobalIds.has(p.id) || seenGlobalNames.has(key)) continue;
    seenGlobalIds.add(p.id);
    seenGlobalNames.add(key);
    combinedAllPois.push(p);
  }

  // Project every candidate POI onto the loop and keep those within corridor radius
  const bonusRadius = activity === 'cycling' ? 250 : 160;
  const corridorCandidates: Array<POI & { routeDistanceMeters: number }> = [];
  const addedCandidateIds = new Set<string>();

  for (const poi of [...bestSelectedPois, ...combinedAllPois]) {
    if (addedCandidateIds.has(poi.id)) continue;
    const proj = projectOntoRoute(
      { lat: poi.lat, lng: poi.lng },
      bestRouting.coordinates,
      cumulativeDistances
    );
    if (proj.offRouteMeters <= bonusRadius || bestSelectedPois.some((sp) => sp.id === poi.id)) {
      addedCandidateIds.add(poi.id);
      corridorCandidates.push({ ...poi, routeDistanceMeters: proj.distanceAlongMeters });
    }
  }

  // Collect a rich pool of up to 28 well-spaced candidate POIs along the full loop
  const MAX_POOL_POIS = 28;
  const routePoisRaw = selectEvenlySpacedPois(corridorCandidates, totalDist, MAX_POOL_POIS);

  onProgress?.('Verhalen, foto’s & hoogteprofiel ophalen...');
  const [enrichedPool, elevation] = await Promise.all([
    enrichPoisWithWikipedia(routePoisRaw, geminiApiKey),
    fetchElevationProfile(bestRouting.coordinates, cumulativeDistances),
  ]);

  // Default visible POI count scales nicely with route length (user can slide up/down anytime!)
  const defaultVisibleCount = Math.min(
    enrichedPool.length,
    Math.max(5, Math.min(12, Math.round(targetDistanceKm * 1.4)))
  );
  const initialPois = selectEvenlySpacedPois(enrichedPool, totalDist, defaultVisibleCount);

  const estimatedDurationSeconds = Math.round(
    (bestRouting.distanceMeters / 1000 / Math.max(1, speedKmh)) * 3600
  );

  const labelParts = [
    ...selectedInterests.map((id) => INTEREST_MAP[id].shortLabel),
    ...customInterests,
  ];
  const primaryLabel =
    labelParts.length === 0 ? 'Toeristische highlights' : labelParts.slice(0, 2).join(' & ');

  const modeLabel = activity === 'walking' ? 'Wandellus' : 'Fietslus';

  return {
    id: `route-${Date.now()}`,
    name: `${modeLabel} · ${primaryLabel}`,
    activity,
    surfacePreference,
    unpavedPercent: bestRouting.unpavedPercent,
    targetDistanceKm,
    actualDistanceMeters: bestRouting.distanceMeters,
    estimatedDurationSeconds,
    coordinates: bestRouting.coordinates,
    cumulativeDistances,
    elevationProfile: elevation?.profile,
    elevationGainMeters: elevation?.gainMeters,
    pois: initialPois,
    allRoutePois: enrichedPool,
    steps: bestRouting.steps,
    interestsUsed: effectiveInterests,
    sectorIndex,
    startLocation: start,
    createdAt: new Date().toISOString(),
    routingProvider: bestRouting.provider,
  };
}

/** Rebuild an existing loop after the user removes a POI or adds a custom stop */
export async function rebuildRouteWithPois(
  baseRoute: GeneratedRoute,
  updatedPois: POI[],
  speedKmh: number,
  orsApiKey?: string
): Promise<GeneratedRoute> {
  const waypoints: LatLng[] = [
    baseRoute.startLocation,
    ...updatedPois.map((p) => ({ lat: p.lat, lng: p.lng })),
    baseRoute.startLocation,
  ];

  let routing: RoutingResult;
  if (orsApiKey && orsApiKey.trim().length > 10) {
    try {
      routing = await routeWithOpenRouteService(
        waypoints,
        baseRoute.activity,
        orsApiKey.trim(),
        baseRoute.surfacePreference
      );
    } catch {
      routing = await routeWithOsrm(waypoints, baseRoute.activity);
    }
  } else {
    routing = await routeWithOsrm(waypoints, baseRoute.activity);
  }

  const cumulativeDistances = computeCumulativeDistances(routing.coordinates);
  const reorderedPois = updatedPois
    .map((p) => {
      const proj = projectOntoRoute({ lat: p.lat, lng: p.lng }, routing.coordinates, cumulativeDistances);
      return { ...p, routeDistanceMeters: proj.distanceAlongMeters };
    })
    .sort((a, b) => (a.routeDistanceMeters ?? 0) - (b.routeDistanceMeters ?? 0));

  const elevation = await fetchElevationProfile(routing.coordinates, cumulativeDistances);

  return {
    ...baseRoute,
    actualDistanceMeters: routing.distanceMeters,
    estimatedDurationSeconds: Math.round((routing.distanceMeters / 1000 / Math.max(1, speedKmh)) * 3600),
    coordinates: routing.coordinates,
    cumulativeDistances,
    elevationProfile: elevation?.profile,
    elevationGainMeters: elevation?.gainMeters,
    pois: reorderedPois,
    steps: routing.steps,
    routingProvider: routing.provider,
  };
}

/** Recalculate route from current GPS position back onto the remaining loop POIs & finish */
export async function rerouteFromCurrentPosition(
  currentPos: LatLng,
  activeRoute: GeneratedRoute,
  visitedPoiIds: string[],
  speedKmh: number,
  orsApiKey?: string
): Promise<GeneratedRoute> {
  const visitedSet = new Set(visitedPoiIds);
  const remainingPois = activeRoute.pois.filter((p) => !visitedSet.has(p.id));
  const waypoints: LatLng[] = [
    currentPos,
    ...remainingPois.slice(0, 5).map((p) => ({ lat: p.lat, lng: p.lng })),
    activeRoute.startLocation,
  ];

  let routing: RoutingResult;
  if (orsApiKey && orsApiKey.trim().length > 10) {
    try {
      routing = await routeWithOpenRouteService(waypoints, activeRoute.activity, orsApiKey.trim());
    } catch {
      routing = await routeWithOsrm(waypoints, activeRoute.activity);
    }
  } else {
    routing = await routeWithOsrm(waypoints, activeRoute.activity);
  }

  const cumulativeDistances = computeCumulativeDistances(routing.coordinates);
  const updatedPois = activeRoute.pois.map((p) => {
    const proj = projectOntoRoute({ lat: p.lat, lng: p.lng }, routing.coordinates, cumulativeDistances);
    return { ...p, routeDistanceMeters: proj.distanceAlongMeters };
  });

  return {
    ...activeRoute,
    actualDistanceMeters: routing.distanceMeters,
    estimatedDurationSeconds: Math.round((routing.distanceMeters / 1000 / Math.max(1, speedKmh)) * 3600),
    coordinates: routing.coordinates,
    cumulativeDistances,
    pois: updatedPois,
    steps: routing.steps,
    routingProvider: routing.provider,
  };
}
