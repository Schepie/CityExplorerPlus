import type { InterestId, LatLng } from '../types';

export type LocationEnvironmentType = 'historic_city' | 'modern_city' | 'waterfront' | 'countryside';

export interface LocationEnvironmentProfile {
  type: LocationEnvironmentType;
  emoji: string;
  label: string;
  summary: string;
  defaultInterests: InterestId[];
}

const PROFILES: Record<LocationEnvironmentType, LocationEnvironmentProfile> = {
  historic_city: {
    type: 'historic_city',
    emoji: '🏛️',
    label: 'Historische stad',
    summary: 'Focus op erfgoed, monumenten & cultuur',
    defaultInterests: ['erfgoed', 'toerisme', 'cultuur'],
  },
  modern_city: {
    type: 'modern_city',
    emoji: '🌆',
    label: 'Moderne stad',
    summary: 'Focus op kunst, cultuur, attracties & terrasjes',
    defaultInterests: ['kunst', 'cultuur', 'toerisme', 'horeca'],
  },
  waterfront: {
    type: 'waterfront',
    emoji: '🌊',
    label: 'Water- & kustgebied',
    summary: 'Focus op water, uitzichtpunten & natuur',
    defaultInterests: ['water', 'uitzicht', 'natuur', 'toerisme'],
  },
  countryside: {
    type: 'countryside',
    emoji: '🌿',
    label: 'Natuur & platteland',
    summary: 'Focus op natuur, uitzicht & lokaal erfgoed',
    defaultInterests: ['natuur', 'uitzicht', 'erfgoed', 'toerisme'],
  },
};

const ENV_CACHE_KEY = 'cep_env_profile_cache_v1';
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

function gridKey(pos: LatLng): string {
  // ~2 km grid bucket so moving slightly doesn't re-query Overpass
  return `${(Math.round(pos.lat * 50) / 50).toFixed(2)},${(Math.round(pos.lng * 50) / 50).toFixed(2)}`;
}

function loadEnvCache(): Record<string, LocationEnvironmentType> {
  try {
    const raw = localStorage.getItem(ENV_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveEnvCache(cache: Record<string, LocationEnvironmentType>) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > 60) {
      keys.slice(0, keys.length - 50).forEach((k) => delete cache[k]);
    }
    localStorage.setItem(ENV_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Lightweight, 0-token OpenStreetMap density fingerprint around `pos` (1.8 km radius).
 * Automatically adapts default interests to whether the user is in a historic city (e.g. Rome, Bruges),
 * a modern cultural city (e.g. Rotterdam), a waterfront area, or countryside/nature!
 */
export async function detectLocationEnvironment(pos: LatLng): Promise<LocationEnvironmentProfile> {
  const key = gridKey(pos);
  const cache = loadEnvCache();
  if (cache[key] && PROFILES[cache[key]]) {
    return PROFILES[cache[key]];
  }

  const lat = pos.lat.toFixed(4);
  const lng = pos.lng.toFixed(4);
  const query = `[out:json][timeout:8];
(
  nwr["historic"~"^(castle|monument|memorial|ruins|monastery|abbey|archaeological_site|city_gate|manor)$"](around:1800,${lat},${lng});
); out count;
(
  nwr["tourism"~"^(museum|gallery|artwork)$"](around:1800,${lat},${lng});
  nwr["amenity"~"^(theatre|arts_centre|cafe)$"](around:1800,${lat},${lng});
); out count;
(
  nwr["leisure"~"^(nature_reserve|park|garden)$"](around:1800,${lat},${lng});
  nwr["natural"~"^(wood|heath|peak|cliff)$"](around:1800,${lat},${lng});
  nwr["tourism"="viewpoint"](around:1800,${lat},${lng});
); out count;
(
  nwr["leisure"="marina"](around:1800,${lat},${lng});
  nwr["natural"~"^(beach|coastline|water)$"](around:1800,${lat},${lng});
  nwr["historic"="watermill"](around:1800,${lat},${lng});
); out count;`;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6500);
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) continue;

      const json = await resp.json();
      const elements: Array<{ tags?: { total?: string } }> = json?.elements || [];
      if (elements.length < 4) continue;

      const historicCount = parseInt(elements[0]?.tags?.total || '0', 10);
      const urbanCultureCount = parseInt(elements[1]?.tags?.total || '0', 10);
      const natureCount = parseInt(elements[2]?.tags?.total || '0', 10);
      const waterCount = parseInt(elements[3]?.tags?.total || '0', 10);

      let detected: LocationEnvironmentType = 'countryside';
      if (historicCount >= 18) {
        detected = 'historic_city';
      } else if (urbanCultureCount >= 22 && historicCount < 18) {
        detected = 'modern_city';
      } else if (waterCount >= 10 && waterCount >= natureCount && historicCount < 12) {
        detected = 'waterfront';
      } else if (historicCount >= 8 && urbanCultureCount >= 12) {
        detected = 'historic_city';
      } else {
        detected = 'countryside';
      }

      cache[key] = detected;
      saveEnvCache(cache);
      return PROFILES[detected];
    } catch {
      // Try next mirror
    }
  }

  // Fallback profile if offline / Overpass busy
  return PROFILES.countryside;
}
