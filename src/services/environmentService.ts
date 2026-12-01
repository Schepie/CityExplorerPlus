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

const ENV_CACHE_KEY = 'cep_env_profile_cache_v2';

const HISTORIC_TITLE_HINT =
  /kerk|kathedraal|basiliek|kapel|abdij|klooster|belfort|begijnhof|kasteel|poort|paleis|stadhuis|huis |gildehuis|hof |markt|plein|ruïne|monument|museum|church|cathedral|basilica|abbey|castle|palace|piazza|chiesa|palazzo|torre|porte|église|château|rathaus|dom /i;

const WATER_TITLE_HINT =
  /strand|duin|zee|haven|jachthaven|pier|vuurtoren|dijk|meer|plas|kanaal|beach|harbour|harbor|marina|lighthouse|coast/i;

function gridKey(pos: LatLng): string {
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
 * Fast, reliable, 0-token environment classifier using Wikipedia GeoSearch density (NL + EN, never 429!).
 * Distinguishes historic cities (e.g. Bruges, Rome, Ghent), modern cities, waterfronts, and countryside.
 * Returns null if offline/unreachable so it never displays a wrong fallback label.
 */
export async function detectLocationEnvironment(
  pos: LatLng
): Promise<LocationEnvironmentProfile | null> {
  const key = gridKey(pos);
  const cache = loadEnvCache();
  if (cache[key] && PROFILES[cache[key]]) {
    return PROFILES[cache[key]];
  }

  try {
    const lat = pos.lat.toFixed(4);
    const lng = pos.lng.toFixed(4);
    const [nlResp, enResp] = await Promise.all([
      fetch(
        `https://nl.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lat}|${lng}&gsradius=1600&gslimit=50&format=json&origin=*`
      ),
      fetch(
        `https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lat}|${lng}&gsradius=1600&gslimit=50&format=json&origin=*`
      ),
    ]);

    if (!nlResp.ok && !enResp.ok) return null;

    const nlList: Array<{ title: string }> = nlResp.ok
      ? (await nlResp.json())?.query?.geosearch || []
      : [];
    const enList: Array<{ title: string }> = enResp.ok
      ? (await enResp.json())?.query?.geosearch || []
      : [];

    const uniqueTitles = Array.from(new Set([...nlList, ...enList].map((i) => i.title)));
    const totalCount = uniqueTitles.length;
    const historicMatches = uniqueTitles.filter((t) => HISTORIC_TITLE_HINT.test(t)).length;
    const waterMatches = uniqueTitles.filter((t) => WATER_TITLE_HINT.test(t)).length;

    let detected: LocationEnvironmentType;
    if (historicMatches >= 7 || (totalCount >= 35 && historicMatches >= 4)) {
      detected = 'historic_city';
    } else if (waterMatches >= 4 && waterMatches >= historicMatches) {
      detected = 'waterfront';
    } else if (totalCount >= 24) {
      detected = 'modern_city';
    } else {
      detected = 'countryside';
    }

    cache[key] = detected;
    saveEnvCache(cache);
    return PROFILES[detected];
  } catch {
    return null;
  }
}
