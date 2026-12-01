import { DEFAULT_INTEREST, INTEREST_MAP } from '../data/interests';
import type { InterestId, LatLng, POI, PoiSourcesConfig } from '../types';
import { haversineMeters } from '../utils/geo';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const POI_CACHE_KEY = 'cep_poi_wiki_cache_v4';

/** Single-word generic category names that carry no specific place identity (e.g. just "Abdij" or "Park") */
const GENERIC_SINGLE_WORD_NAME =
  /^(abdij|kerk|kapel|kasteel|molen|windmolen|watermolen|park|stadspark|bos|museum|toren|fontein|standbeeld|kunstwerk|beeld|monument|uitkijkpunt|plein|markt|brug|vijver|tuin|klooster|hoeve|boerderij|ruïne|ruine|café|cafe|restaurant|terras|bakkerij|speeltuin|abbey|church|chapel|castle|mill|park|forest|museum|tower|fountain|statue|artwork|monument|viewpoint|square|bridge|garden|monastery)$/i;

interface WikiSummary {
  description: string;
  descriptionLang?: 'nl' | 'en' | 'de' | 'fr';
  imageUrl?: string;
  wikipediaUrl?: string;
  cachedAt: number;
}

function loadWikiCache(): Record<string, WikiSummary> {
  try {
    const raw = localStorage.getItem(POI_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveWikiCache(cache: Record<string, WikiSummary>) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > 250) {
      keys
        .sort((a, b) => (cache[a].cachedAt || 0) - (cache[b].cachedAt || 0))
        .slice(0, keys.length - 200)
        .forEach((k) => delete cache[k]);
    }
    localStorage.setItem(POI_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
}

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** Determine which selected interest category best matches an OSM element */
function matchCategory(tags: Record<string, string>, activeInterests: InterestId[]): InterestId {
  for (const interestId of activeInterests) {
    const cfg = INTEREST_MAP[interestId];
    for (const rule of cfg.osmTags) {
      if (tags[rule.key] && (!rule.value || tags[rule.key] === rule.value)) {
        return interestId;
      }
    }
  }
  return activeInterests[0] ?? DEFAULT_INTEREST;
}

/** Build a factual Dutch description from real OSM tags — returns hasRealInfo=false if no real details exist */
function buildOsmDescription(
  name: string,
  tags: Record<string, string>,
  categoryLabel: string
): { description: string; hasRealInfo: boolean } {
  if (tags['description:nl']) return { description: tags['description:nl'], hasRealInfo: true };
  if (tags.description) return { description: tags.description, hasRealInfo: true };

  const details: string[] = [];
  if (tags.cuisine) {
    details.push(`Keuken/aanbod: ${tags.cuisine.replace(/;/g, ', ').replace(/_/g, ' ')}.`);
  }
  if (tags.brewery) {
    details.push(`Bier/brouwerij: ${tags.brewery.replace(/;/g, ', ')}.`);
  }
  if (tags.outdoor_seating === 'yes') {
    details.push('Met buitenterras.');
  }
  if (tags.artist_name) {
    details.push(`Gemaakt door ${tags.artist_name}.`);
  }
  if (tags.start_date) {
    details.push(`Dateert uit ${tags.start_date}.`);
  }
  if (tags.opening_hours) {
    details.push(`Openingstijden: ${tags.opening_hours}.`);
  }
  if (tags['addr:street']) {
    const addr = tags['addr:housenumber']
      ? `${tags['addr:street']} ${tags['addr:housenumber']}`
      : tags['addr:street'];
    details.push(`Adres: ${addr}.`);
  }
  if (tags.website || tags['contact:website']) {
    details.push(`Website: ${tags.website || tags['contact:website']}`);
  }

  // Only count as "real info" if we have actual substantive details beyond just a bare street address!
  const hasRichDetail = Boolean(
    tags.cuisine ||
      tags.brewery ||
      tags.outdoor_seating === 'yes' ||
      tags.artist_name ||
      tags.start_date ||
      tags.opening_hours ||
      tags.website ||
      tags['contact:website'] ||
      tags.heritage
  );

  if (details.length === 0) {
    return {
      description: `${name} (${categoryLabel}).`,
      hasRealInfo: false,
    };
  }

  return {
    description: `${name} — ${details.join(' ')}`,
    hasRealInfo: hasRichDetail,
  };
}

const CUSTOM_KEYWORD_OSM_RULES: Array<{ pattern: RegExp; clauses: string[] }> = [
  {
    pattern: /kapel|kerk|abdij|klooster|religie/i,
    clauses: ['["amenity"="place_of_worship"]["name"]', '["historic"="wayside_shrine"]["name"]'],
  },
  {
    pattern: /brouwerij|bier|wijngaard|wijn|streek/i,
    clauses: ['["craft"~"brewery|winery|distillery"]["name"]', '["amenity"="pub"]["name"]'],
  },
  {
    pattern: /speeltuin|gezin|kind|kinderen/i,
    clauses: ['["leisure"="playground"]', '["tourism"="theme_park"]["name"]'],
  },
  {
    pattern: /dier|boerderij|kinderboerderij|zoo/i,
    clauses: ['["tourism"="zoo"]["name"]', '["attraction"="animal"]["name"]'],
  },
  {
    pattern: /molen|windmolen|watermolen/i,
    clauses: ['["man_made"~"windmill|watermill"]["name"]', '["historic"~"windmill|watermill"]["name"]'],
  },
  {
    pattern: /kasteel|burcht|fort|bunker|klooster|ruïne|ruine/i,
    clauses: ['["historic"~"castle|fort|bunker|manor|ruins"]["name"]'],
  },
  {
    pattern: /caf[eé]s?|kroeg|bar|pub|taverne|eetcaf[eé]|koffie|bakker|ijs|terras|restaurant|frituur|brasserie|eten/i,
    clauses: [
      '["amenity"~"cafe|pub|bar|biergarten"]["name"]',
      '["amenity"~"ice_cream|restaurant"]["name"]',
      '["shop"="bakery"]["name"]',
    ],
  },
  {
    pattern: /street\s*art|muurschildering|graffiti|beeld|standbeeld|kunst/i,
    clauses: ['["tourism"="artwork"]["name"]', '["historic"="memorial"]["name"]'],
  },
  {
    pattern: /hond|losloop/i,
    clauses: ['["leisure"="dog_park"]'],
  },
  {
    pattern: /picknick|bankje|rust/i,
    clauses: ['["tourism"="picnic_site"]', '["leisure"="picnic_table"]'],
  },
  {
    pattern: /markt|winkel|boetiek|antiek/i,
    clauses: ['["amenity"="marketplace"]["name"]'],
  },
  {
    pattern: /bos|heide|vijver|natuur|park|tuin|bloemen/i,
    clauses: ['["leisure"~"park|garden|nature_reserve"]["name"]', '["natural"~"wood|heath|water"]["name"]'],
  },
];

function escapeOverpassRegex(s: string): string {
  return s.replace(/[\\.*+?^${}()|[\]"]/g, '');
}

/** Fetch POIs from OpenStreetMap Overpass API (fast nwr query + 3 mirrors + custom keywords) */
async function fetchOverpassPois(
  center: LatLng,
  clampedRadius: number,
  effectiveInterests: InterestId[],
  customInterests: string[] = []
): Promise<POI[]> {
  const filterClauses: string[] = [];
  const seenFilter = new Set<string>();

  const addClause = (expr: string) => {
    if (!seenFilter.has(expr)) {
      seenFilter.add(expr);
      filterClauses.push(
        `nwr${expr}(around:${Math.round(clampedRadius)},${center.lat.toFixed(5)},${center.lng.toFixed(5)});`
      );
    }
  };

  // Add standard interest OSM tags (if no custom interests are exclusive, or always as baseline)
  if (customInterests.length === 0 || effectiveInterests.length > 0) {
    for (const interestId of effectiveInterests) {
      const cfg = INTEREST_MAP[interestId];
      for (const rule of cfg.osmTags) {
        const expr = rule.value
          ? `["${rule.key}"="${rule.value}"]["name"]`
          : `["${rule.key}"]["name"]`;
        addClause(expr);
      }
    }
  }

  // Add smart OSM tag clauses + direct name matching for every custom user interest!
  for (const kw of customInterests) {
    const clean = escapeOverpassRegex(kw.trim());
    if (clean.length < 2) continue;
    let matchedRule = false;
    for (const rule of CUSTOM_KEYWORD_OSM_RULES) {
      if (rule.pattern.test(clean)) {
        rule.clauses.forEach(addClause);
        matchedRule = true;
      }
    }
    // Always also match by name regex (handles any niche interest like "chocolade", "strip", "wijngaard"...)
    addClause(`["name"~"${clean}",i]`);
    if (!matchedRule && clean.length >= 4) {
      addClause(`["description"~"${clean}",i]["name"]`);
    }
  }

  const query = `[out:json][timeout:12];(\n${filterClauses.join('\n')}\n);out center 120;`;

  let data: { elements?: OverpassElement[] } | null = null;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 9000);
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!resp.ok) continue;
      data = await resp.json();
      if (data?.elements) break;
    } catch {
      // Try next mirror
    }
  }

  if (!data?.elements) return [];

  const pois: POI[] = [];
  for (const el of data.elements) {
    const tags = el.tags || {};
    const name = (tags['name:nl'] || tags.name || '').trim();
    if (!name || name.length < 2 || GENERIC_SINGLE_WORD_NAME.test(name)) continue;

    const lat = el.lat ?? el.center?.lat;
    const lng = el.lon ?? el.center?.lon;
    if (lat === undefined || lng === undefined) continue;

    const dist = haversineMeters(center, { lat, lng });
    const category = matchCategory(tags, effectiveInterests);
    const categoryLabel = INTEREST_MAP[category].label;

    let score = 25; // Bonus for direct interest-tag match from OpenStreetMap
    if (tags.wikipedia || tags['wikipedia:nl']) score += 45;
    if (tags.wikidata) score += 25;
    if (tags.description || tags['description:nl']) score += 15;
    if (tags.heritage) score += 15;
    if (tags.tourism === 'attraction' || tags.tourism === 'museum' || tags.historic === 'castle') {
      score += 20;
    }
    if (tags.tourism === 'viewpoint' || tags.historic === 'monument') score += 14;

    const osmDesc = buildOsmDescription(name, tags, categoryLabel);
    const websiteUrl = tags.website || tags['contact:website'];
    const osmUrl = `https://www.openstreetmap.org/${el.type}/${el.id}`;

    pois.push({
      id: `${el.type}-${el.id}`,
      name,
      lat,
      lng,
      category,
      categoryLabel: customInterests.length > 0 && effectiveInterests.length === 0 ? customInterests[0] : categoryLabel,
      description: osmDesc.description,
      hasRealInfo: osmDesc.hasRealInfo,
      sourceUrl: websiteUrl || osmUrl,
      sourceLabel: websiteUrl ? 'Website' : 'OpenStreetMap',
      wikipediaTag: tags['wikipedia:nl'] || tags.wikipedia,
      wikidataTag: tags.wikidata,
      tags,
      score: osmDesc.hasRealInfo ? score + 20 : score,
      distanceFromStart: dist,
    });
  }

  return pois;
}

/** Title patterns for mundane infrastructure (roads, highway bridges, stations, schools) that are NOT scenic POIs */
const NON_POI_TITLE_PATTERN =
  /^(lijst van|list of |metrostation|station |spoorwegstation|tramhalte|busstation|spoorlijn|spoorbrug|gemeente |arrondissement|gewestweg|rijksweg|provinciale weg|autosnelweg|snelweg|ringweg|ring van |grote ring|kleine ring|knooppunt |verkeerswisselaar|viaduct |brug bij |brug over |fietsbrug|voetgangersbrug|verkeersbrug|afrit |oprit |tunnel |bedrijventerrein|industrieterrein|ziekenhuis|campus |hogeschool|universiteit|basisschool|middelbare school)|\b(N\d{1,3}|R\d{1,2}|A\d{1,3}|E\d{2,3})\b|\((ring|N\d+|R\d+|A\d+|E\d+|brug|weg|station|metro|tram)\)|(highway|motorway|interchange|junction|metro station|railway station|train station|ring road|hospital|clinic)/i;

/** Description patterns indicating mundane road/bridge infrastructure with no historical value */
const INFRA_DESC_PATTERN =
  /\b(gewestweg|rijksweg|provinciale weg|autosnelweg|snelweg|ringweg|grote ring|kleine ring|verkeerswisselaar|knooppunt|liggerbrug|plaatbrug|balkbrug|viaduct|spoorbrug|spoorlijn|spoorweg|verkeersbrug|weg in belgië|weg in nederland|nationale weg|motorway|expressway|ring road|highway bridge|railway bridge)\b/i;

/** Positive historical / heritage signals that allow a truly historic bridge or ancient road */
const HISTORIC_VALUE_PATTERN =
  /\b(historisch|monument|erfgoed|beschermd|middeleeuw|romeins|oudste|eeuwse|1[0-8]e eeuw|1[0-8]\d{2}|unesco|werelderfgoed|historic|heritage|medieval|ancient|roman|listed building|monumental)\b/i;

export function isNonScenicInfrastructurePoi(poi: POI): boolean {
  if (poi.isCustomStop) return false;
  // OSM POIs explicitly tagged as historic or heritage are always kept
  if (poi.tags?.historic || poi.tags?.heritage) return false;

  // Check title first
  if (NON_POI_TITLE_PATTERN.test(poi.name)) {
    return !HISTORIC_VALUE_PATTERN.test(poi.description);
  }

  // Check description for mundane roads/bridges without historical value
  if (INFRA_DESC_PATTERN.test(poi.description) && !HISTORIC_VALUE_PATTERN.test(poi.description)) {
    return true;
  }

  return false;
}

/**
 * Fast, rock-solid Wikipedia GeoSearch (NL + EN in parallel, up to 50 POIs each, 0 tokens, never rate-limited!).
 * Filters out mundane infrastructure like highway bridges, ring roads, metro stations, and schools.
 */
async function fetchWikipediaGeoPois(
  center: LatLng,
  radiusMeters: number,
  category: InterestId
): Promise<POI[]> {
  const r = Math.min(10000, Math.max(500, Math.round(radiusMeters)));
  const langs: Array<'nl' | 'en'> = ['nl', 'en'];

  const results = await Promise.all(
    langs.map(async (lang) => {
      try {
        const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${center.lat.toFixed(5)}|${center.lng.toFixed(5)}&gsradius=${r}&gslimit=50&format=json&origin=*`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        const resp = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
        if (!resp.ok) return [];
        const json = await resp.json();
        const list: Array<{ pageid: number; title: string; lat: number; lon: number; dist: number }> =
          json?.query?.geosearch || [];

        return list
          .filter((item) => !NON_POI_TITLE_PATTERN.test(item.title))
          .map((item) => ({
            id: `wiki-${lang}-${item.pageid}`,
            name: item.title,
            lat: item.lat,
            lng: item.lon,
            category,
            categoryLabel: INTEREST_MAP[category].label,
            description: `${item.title} — bezienswaardigheid langs jouw route.`,
            descriptionLang: lang,
            wikipediaTag: `${lang}:${item.title}`,
            tags: {},
            score: lang === 'nl' ? 58 : 44,
            distanceFromStart: item.dist,
          }));
      } catch {
        return [];
      }
    })
  );

  return results.flat();
}

const GEOAPIFY_CAT_MAP: Record<InterestId, string> = {
  toerisme: 'tourism.sights,tourism.attraction,heritage,entertainment.museum,leisure.park,natural',
  erfgoed: 'heritage,tourism.sights.castle,tourism.sights.memorial',
  natuur: 'leisure.park,natural',
  kunst: 'entertainment.culture.gallery,tourism.sights.artwork',
  cultuur: 'entertainment.museum,entertainment.culture.theatre',
  uitzicht: 'tourism.sights.tower,tourism.attraction.viewpoint',
  horeca: 'catering.cafe,catering.pub,catering.biergarten',
  water: 'natural.water,leisure.marina',
};

/** Optional fast Geoapify Places POI search (only runs if user configured their free Geoapify key) */
async function fetchGeoapifyPois(
  center: LatLng,
  clampedRadius: number,
  effectiveInterests: InterestId[],
  apiKey: string
): Promise<POI[]> {
  if (!apiKey.trim()) return [];
  try {
    const categories = Array.from(
      new Set(effectiveInterests.map((id) => GEOAPIFY_CAT_MAP[id]).join(',').split(','))
    ).join(',');
    const url = `https://api.geoapify.com/v2/places?categories=${encodeURIComponent(
      categories
    )}&filter=circle:${center.lng.toFixed(5)},${center.lat.toFixed(5)},${Math.round(
      clampedRadius
    )}&limit=40&apiKey=${encodeURIComponent(apiKey.trim())}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const data = await resp.json();
    const features: any[] = data?.features || [];
    const primaryCat = effectiveInterests[0] ?? DEFAULT_INTEREST;

    return features
      .map((f) => {
        const props = f.properties || {};
        const name = (props.name || '').trim();
        const [lng, lat] = f.geometry?.coordinates || [];
        if (!name || lat === undefined || lng === undefined) return null;
        if (NON_POI_TITLE_PATTERN.test(name)) return null;
        const address = props.address_line2 || props.street || '';
        const poi: POI = {
          id: `geoapify-${props.place_id || `${lat}-${lng}`}`,
          name,
          lat,
          lng,
          category: primaryCat,
          categoryLabel: INTEREST_MAP[primaryCat].label,
          description: address
            ? `${name}, gelegen aan ${address}.`
            : `${name} — aanbevolen stop in de categorie ${INTEREST_MAP[primaryCat].label.toLowerCase()}.`,
          descriptionLang: 'nl',
          hasRealInfo: Boolean(props.opening_hours || props.website || props.catering?.cuisine),
          tags: {},
          score: 52,
          distanceFromStart: haversineMeters(center, { lat, lng }),
        };
        return poi;
      })
      .filter((p): p is POI => p !== null);
  } catch {
    return [];
  }
}

/** Optional Gemini Flash-Lite audiogids story for POIs without a Wikipedia summary (100% locally cached!) */
async function generateGeminiPoiStory(
  poi: POI,
  apiKey: string
): Promise<{ description: string; descriptionLang: 'nl' } | null> {
  if (!apiKey.trim()) return null;
  try {
    const prompt = `Schrijf een korte, boeiende audiogids-uitleg van maximaal 2 à 3 zinnen in natuurlijk Nederlands over de bezienswaardigheid "${poi.name}" (categorie: ${poi.categoryLabel}, coördinaten: ${poi.lat.toFixed(4)}, ${poi.lng.toFixed(4)}). Geen opsommingstekens, geen aanhef, alleen de gesproken tekst.`;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-lite:generateContent?key=${encodeURIComponent(
      apiKey.trim()
    )}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: 120, temperature: 0.5 },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = await resp.json();
    const text: string | undefined = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!text) return null;
    return { description: text, descriptionLang: 'nl' };
  } catch {
    return null;
  }
}

export function clearLocalPoiCache(): void {
  try {
    localStorage.removeItem(POI_CACHE_KEY);
  } catch {
    // Ignore
  }
}

export function getLocalPoiCacheCount(): number {
  return Object.keys(loadWikiCache()).length;
}

/**
 * Fetch real unpaved / forest / hiking trail anchor points around `center` from OpenStreetMap
 * so loop routes actively follow genuine walking trails & unpaved tracks instead of paved roads.
 */
export async function fetchTrailNodesAround(
  center: LatLng,
  radiusMeters: number
): Promise<LatLng[]> {
  const r = Math.min(Math.max(Math.round(radiusMeters), 800), 9000);
  const query = `[out:json][timeout:10];(
way["highway"~"^(path|track|bridleway)$"]["access"!="private"]["access"!="no"](around:${r},${center.lat.toFixed(5)},${center.lng.toFixed(5)});
way["highway"="footway"]["surface"~"^(unpaved|gravel|fine_gravel|compacted|dirt|earth|ground|sand|grass|woodchips)$"](around:${r},${center.lat.toFixed(5)},${center.lng.toFixed(5)});
);out center 80;`;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7500);
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const data = await resp.json();
      const elements: OverpassElement[] = data?.elements || [];
      const pts: LatLng[] = [];
      for (const el of elements) {
        const lat = el.center?.lat ?? el.lat;
        const lng = el.center?.lon ?? el.lon;
        if (lat !== undefined && lng !== undefined) {
          pts.push({ lat, lng });
        }
      }
      if (pts.length > 0) return pts;
    } catch {
      // Try next Overpass mirror
    }
  }
  return [];
}

/** Descriptions on Wikidata that indicate administrative areas or non-POI items */
const WIKIDATA_SKIP_DESC_PATTERN =
  /\b(plaats in|dorp in|gehucht in|deelgemeente|gemeente in|stad in|arrondissement|provincie|spoorwegstation|metrostation|tramhalte|vereniging|voetbalclub|sportclub|school|ziekenhuis|rivier in|beek in|waterloop|gewestweg|rijksweg|autosnelweg|snelweg|ringweg|verkeersbrug|liggerbrug|bedrijventerrein|village in|municipality in|town in|city in|district in|railway station|river in)\b/i;

/**
 * Fast, 100% free Wikidata GeoSearch + Entity enrichment (0 API key, 0 tokens, CORS-enabled).
 * Discovers real local heritage (kapellen, kastelen, natuurgebieden, monumenten) with
 * sitelinks popularity scores and direct Wikimedia Commons P18 photos!
 */
async function fetchWikidataGeoPois(
  center: LatLng,
  radiusMeters: number,
  category: InterestId
): Promise<POI[]> {
  try {
    const r = Math.min(10000, Math.max(600, Math.round(radiusMeters)));
    const geoUrl = `https://www.wikidata.org/w/api.php?action=query&list=geosearch&gscoord=${center.lat.toFixed(
      5
    )}|${center.lng.toFixed(5)}&gsradius=${r}&gslimit=35&format=json&origin=*`;
    const c1 = new AbortController();
    const t1 = setTimeout(() => c1.abort(), 7000);
    const geoResp = await fetch(geoUrl, { signal: c1.signal });
    clearTimeout(t1);
    if (!geoResp.ok) return [];
    const geoJson = await geoResp.json();
    const items: Array<{ title: string; lat: number; lon: number; dist: number }> =
      geoJson?.query?.geosearch || [];
    if (items.length === 0) return [];

    const ids = items.map((i) => i.title).join('|');
    const entUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(
      ids
    )}&props=labels|descriptions|claims|sitelinks&languages=nl|en&format=json&origin=*`;
    const c2 = new AbortController();
    const t2 = setTimeout(() => c2.abort(), 7000);
    const entResp = await fetch(entUrl, { signal: c2.signal });
    clearTimeout(t2);
    if (!entResp.ok) return [];
    const entJson = await entResp.json();
    const entities: Record<string, any> = entJson?.entities || {};

    const pois: POI[] = [];
    for (const item of items) {
      const ent = entities[item.title];
      if (!ent) continue;

      const labelNl: string | undefined = ent.labels?.nl?.value;
      const labelEn: string | undefined = ent.labels?.en?.value;
      const name = (labelNl || labelEn || '').trim();
      if (
        !name ||
        name.length < 2 ||
        GENERIC_SINGLE_WORD_NAME.test(name) ||
        NON_POI_TITLE_PATTERN.test(name)
      ) {
        continue;
      }

      const descNl: string | undefined = ent.descriptions?.nl?.value;
      const descEn: string | undefined = ent.descriptions?.en?.value;
      const rawDesc = (descNl || descEn || '').trim();
      if (rawDesc && WIKIDATA_SKIP_DESC_PATTERN.test(rawDesc)) continue;
      if (rawDesc && INFRA_DESC_PATTERN.test(rawDesc) && !HISTORIC_VALUE_PATTERN.test(rawDesc)) {
        continue;
      }

      // Extract Wikimedia Commons P18 photo if available
      const p18File: string | undefined =
        ent.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
      const imageUrl = p18File
        ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(
            p18File.replace(/ /g, '_')
          )}?width=480`
        : undefined;

      // Sitelinks count = popularity signal; also get exact nlwiki/enwiki title if present
      const sitelinks = ent.sitelinks || {};
      const sitelinkCount = Object.keys(sitelinks).length;
      const nlWikiTitle: string | undefined = sitelinks.nlwiki?.title;
      const enWikiTitle: string | undefined = sitelinks.enwiki?.title;
      const wikipediaTag = nlWikiTitle
        ? `nl:${nlWikiTitle}`
        : enWikiTitle
          ? `en:${enWikiTitle}`
          : undefined;

      // Infer better category from Dutch/English description
      let inferredCat: InterestId = category;
      if (/natuurgebied|bos|park|tuin|heide|nature reserve|forest/i.test(rawDesc)) {
        inferredCat = 'natuur';
      } else if (/kasteel|kapel|kerk|hoeve|molen|monument|erfgoed|castle|chapel|church/i.test(rawDesc)) {
        inferredCat = 'erfgoed';
      } else if (/museum|theater|cultuur/i.test(rawDesc)) {
        inferredCat = 'cultuur';
      } else if (/beeld|kunst|standbeeld|sculpture|artwork/i.test(rawDesc)) {
        inferredCat = 'kunst';
      }

      const description = rawDesc
        ? `${name} — ${rawDesc.charAt(0).toUpperCase()}${rawDesc.slice(1)}.`
        : `${name} — erfgoed- of bezienswaardigheid langs jouw route.`;

      const score = 46 + Math.min(30, sitelinkCount * 4) + (imageUrl ? 12 : 0);

      pois.push({
        id: `wd-${item.title}`,
        name,
        lat: item.lat,
        lng: item.lon,
        category: inferredCat,
        categoryLabel: INTEREST_MAP[inferredCat].label,
        description,
        descriptionLang: descNl ? 'nl' : descEn ? 'en' : 'nl',
        hasRealInfo: Boolean(rawDesc && rawDesc.length >= 12),
        imageUrl,
        sourceUrl: `https://www.wikidata.org/wiki/${item.title}`,
        sourceLabel: 'Wikidata',
        wikipediaTag,
        wikidataTag: item.title,
        tags: {},
        score,
        distanceFromStart: item.dist,
      });
    }

    return pois;
  } catch {
    return [];
  }
}

/** Optional OpenTripMap tourist POI search with built-in 1-3★ popularity ratings */
async function fetchOpenTripMapPois(
  center: LatLng,
  clampedRadius: number,
  effectiveInterests: InterestId[],
  apiKey: string
): Promise<POI[]> {
  if (!apiKey.trim()) return [];
  try {
    const url = `https://api.opentripmap.com/0.1/en/places/radius?radius=${Math.round(
      clampedRadius
    )}&lon=${center.lng.toFixed(5)}&lat=${center.lat.toFixed(
      5
    )}&rate=2&limit=35&format=json&apikey=${encodeURIComponent(apiKey.trim())}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const list: Array<{
      xid: string;
      name: string;
      rate: number;
      kinds: string;
      dist: number;
      point: { lon: number; lat: number };
    }> = await resp.json();
    const primaryCat = effectiveInterests[0] ?? DEFAULT_INTEREST;

    return list
      .filter(
        (item) =>
          item.name &&
          item.name.trim().length > 1 &&
          !GENERIC_SINGLE_WORD_NAME.test(item.name.trim()) &&
          !NON_POI_TITLE_PATTERN.test(item.name)
      )
      .map((item) => ({
        id: `otm-${item.xid}`,
        name: item.name.trim(),
        lat: item.point.lat,
        lng: item.point.lon,
        category: primaryCat,
        categoryLabel: INTEREST_MAP[primaryCat].label,
        description: `${item.name.trim()} — populaire toeristische highlight langs jouw route.`,
        descriptionLang: 'nl' as const,
        hasRealInfo: false,
        tags: {},
        score: 50 + (item.rate || 1) * 12,
        distanceFromStart: item.dist,
      }));
  } catch {
    return [];
  }
}

const CAMERA_FILENAME_PATTERN =
  /^(img|dsc|dscn|dscf|p10|pxl|mvimg|vid|photo|image|picture|scan|\d{4}[-_]\d{2}[-_]\d{2})[\s_-]*\d*/i;

function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * 100% Free Wikimedia Commons GeoSearch (0 API key, 0 tokens, CORS-enabled).
 * Finds geotagged local heritage & scenic photo spots (mills, chapels, historic inns, viewpoints)
 * complete with real 500px photos and descriptions!
 */
async function fetchWikimediaCommonsGeoPois(
  center: LatLng,
  radiusMeters: number,
  category: InterestId
): Promise<POI[]> {
  try {
    const r = Math.min(10000, Math.max(600, Math.round(radiusMeters)));
    const url =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch` +
      `&ggscoord=${center.lat.toFixed(5)}|${center.lng.toFixed(5)}&ggsradius=${r}&ggslimit=30&ggsnamespace=6` +
      `&prop=coordinates|imageinfo&iiprop=url|extmetadata&iiurlwidth=480&format=json&origin=*`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7500);
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return [];

    const json = await resp.json();
    const pages: Record<string, any> = json?.query?.pages || {};
    const pois: POI[] = [];

    for (const page of Object.values(pages)) {
      const coord = page?.coordinates?.[0];
      const info = page?.imageinfo?.[0];
      if (!coord || !info) continue;

      const rawTitle: string = (page.title || '')
        .replace(/^File:/i, '')
        .replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/_/g, ' ')
        .trim();

      if (!rawTitle || rawTitle.length < 4) continue;
      if (CAMERA_FILENAME_PATTERN.test(rawTitle)) continue;
      if (NON_POI_TITLE_PATTERN.test(rawTitle)) continue;

      // Remove trailing sequence numbers like " 01" or " (2)"
      const cleanName = rawTitle.replace(/[\s_-]+(\d{1,3}|\(\d+\))$/g, '').trim();
      if (cleanName.length < 4) continue;

      const rawMetaDesc = info.extmetadata?.ImageDescription?.value
        ? stripHtmlTags(String(info.extmetadata.ImageDescription.value))
        : '';

      if (rawMetaDesc && INFRA_DESC_PATTERN.test(rawMetaDesc) && !HISTORIC_VALUE_PATTERN.test(rawMetaDesc)) {
        continue;
      }

      const description =
        rawMetaDesc && rawMetaDesc.length >= 15
          ? rawMetaDesc.slice(0, 260)
          : `${cleanName} — fotogenieke plek en lokale bezienswaardigheid langs jouw route.`;

      let inferredCat: InterestId = category;
      if (/molen|kapel|kerk|hoeve|abdij|kasteel|herberg|mill|chapel|abbey|castle/i.test(cleanName)) {
        inferredCat = 'erfgoed';
      } else if (/bos|park|natuur|vijver|heide|sunset|forest|nature/i.test(cleanName)) {
        inferredCat = 'natuur';
      }

      const dist = haversineMeters(center, { lat: coord.lat, lng: coord.lon });
      pois.push({
        id: `commons-${page.pageid}`,
        name: cleanName,
        lat: coord.lat,
        lng: coord.lon,
        category: inferredCat,
        categoryLabel: INTEREST_MAP[inferredCat].label,
        description,
        descriptionLang: 'nl',
        hasRealInfo: Boolean(rawMetaDesc && rawMetaDesc.length >= 18),
        imageUrl: info.thumburl || info.url,
        wikipediaUrl: info.descriptionurl,
        sourceUrl: info.descriptionurl,
        sourceLabel: 'Wikimedia',
        tags: {},
        score: 54,
        distanceFromStart: dist,
      });
    }

    return pois;
  } catch {
    return [];
  }
}

const GOOGLE_PLACES_TYPE_MAP: Record<InterestId, string[]> = {
  toerisme: [
    'tourist_attraction',
    'historical_landmark',
    'cultural_landmark',
    'museum',
    'park',
    'monument',
    'church',
    'art_gallery',
    'botanical_garden',
    'national_park',
    'observation_deck',
  ],
  erfgoed: ['historical_landmark', 'church', 'monument'],
  natuur: ['park', 'national_park', 'botanical_garden', 'hiking_area'],
  kunst: ['art_gallery', 'sculpture', 'cultural_center'],
  cultuur: ['museum', 'performing_arts_theater', 'historical_landmark'],
  uitzicht: ['observation_deck', 'tourist_attraction', 'park'],
  horeca: ['cafe', 'coffee_shop', 'bar', 'ice_cream_shop'],
  water: ['marina', 'park', 'tourist_attraction'],
};

/**
 * Optional Google Places API (New) — uses the user's own API key (stored locally).
 * Returns top-rated, popular places with Dutch summaries, star ratings & photos.
 */
async function fetchGooglePlacesPois(
  center: LatLng,
  clampedRadius: number,
  effectiveInterests: InterestId[],
  apiKey: string
): Promise<POI[]> {
  if (!apiKey.trim()) return [];
  try {
    const includedTypes = Array.from(
      new Set(effectiveInterests.flatMap((id) => GOOGLE_PLACES_TYPE_MAP[id]))
    ).slice(0, 12);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);
    const resp = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey.trim(),
        'X-Goog-FieldMask':
          'places.id,places.displayName,places.location,places.rating,places.userRatingCount,places.editorialSummary,places.formattedAddress,places.photos',
      },
      body: JSON.stringify({
        includedTypes,
        maxResultCount: 20,
        languageCode: 'nl',
        rankPreference: 'POPULARITY',
        locationRestriction: {
          circle: {
            center: { latitude: center.lat, longitude: center.lng },
            radius: Math.min(50000, Math.max(500, Math.round(clampedRadius))),
          },
        },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return [];

    const data = await resp.json();
    const places: any[] = data?.places || [];
    const primaryCat = effectiveInterests[0] ?? DEFAULT_INTEREST;

    return places
      .map((pl) => {
        const name: string = (pl.displayName?.text || '').trim();
        const lat: number | undefined = pl.location?.latitude;
        const lng: number | undefined = pl.location?.longitude;
        if (!name || lat === undefined || lng === undefined) return null;
        if (NON_POI_TITLE_PATTERN.test(name)) return null;

        const rating: number | undefined = pl.rating;
        const reviewCount: number = pl.userRatingCount || 0;
        // Skip poorly rated places if they have enough reviews
        if (rating !== undefined && rating < 3.8 && reviewCount >= 10) return null;

        const ratingPrefix =
          rating !== undefined
            ? `★ ${rating.toFixed(1).replace('.', ',')} (${reviewCount} reviews). `
            : '';
        const summary: string =
          pl.editorialSummary?.text ||
          (pl.formattedAddress
            ? `${name}, gelegen aan ${pl.formattedAddress}.`
            : `${name} — hoog beoordeelde stop langs jouw route.`);

        const photoName: string | undefined = pl.photos?.[0]?.name;
        const imageUrl = photoName
          ? `https://places.googleapis.com/v1/${photoName}/media?maxWidthPx=480&key=${encodeURIComponent(
              apiKey.trim()
            )}`
          : undefined;

        const score =
          64 +
          (rating ? Math.max(0, (rating - 3.5) * 14) : 0) +
          Math.min(22, Math.log10(reviewCount + 1) * 7);

        const poi: POI = {
          id: `gplaces-${pl.id}`,
          name,
          lat,
          lng,
          category: primaryCat,
          categoryLabel: INTEREST_MAP[primaryCat].label,
          description: `${ratingPrefix}${summary}`,
          descriptionLang: 'nl',
          hasRealInfo: Boolean(pl.editorialSummary?.text || rating !== undefined),
          imageUrl,
          sourceUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
            `${name} ${lat},${lng}`
          )}`,
          sourceLabel: 'Google Maps',
          tags: {},
          score,
          distanceFromStart: haversineMeters(center, { lat, lng }),
        };
        return poi;
      })
      .filter((p): p is POI => p !== null);
  } catch {
    return [];
  }
}

/** Optional Google Places Text Search for user-defined custom interests (uses user's own key) */
async function fetchGooglePlacesCustomTextPois(
  center: LatLng,
  clampedRadius: number,
  customInterests: string[],
  apiKey: string
): Promise<POI[]> {
  if (!apiKey.trim() || customInterests.length === 0) return [];
  const queries = customInterests.slice(0, 3);
  const results = await Promise.all(
    queries.map(async (kw) => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const resp = await fetch('https://places.googleapis.com/v1/places:searchText', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': apiKey.trim(),
            'X-Goog-FieldMask':
              'places.id,places.displayName,places.location,places.rating,places.userRatingCount,places.editorialSummary,places.formattedAddress,places.photos',
          },
          body: JSON.stringify({
            textQuery: kw,
            languageCode: 'nl',
            maxResultCount: 10,
            locationBias: {
              circle: {
                center: { latitude: center.lat, longitude: center.lng },
                radius: Math.min(50000, Math.max(500, Math.round(clampedRadius))),
              },
            },
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!resp.ok) return [];
        const data = await resp.json();
        const places: any[] = data?.places || [];
        return places
          .map((pl) => {
            const name: string = (pl.displayName?.text || '').trim();
            const lat: number | undefined = pl.location?.latitude;
            const lng: number | undefined = pl.location?.longitude;
            if (!name || lat === undefined || lng === undefined) return null;
            if (haversineMeters(center, { lat, lng }) > clampedRadius * 1.2) return null;
            const rating: number | undefined = pl.rating;
            const reviewCount: number = pl.userRatingCount || 0;
            const ratingPrefix =
              rating !== undefined
                ? `★ ${rating.toFixed(1).replace('.', ',')} (${reviewCount} reviews). `
                : '';
            const summary: string =
              pl.editorialSummary?.text ||
              (pl.formattedAddress
                ? `${name}, gelegen aan ${pl.formattedAddress}.`
                : `${name} — match met jouw interesse "${kw}".`);
            const photoName: string | undefined = pl.photos?.[0]?.name;
            const imageUrl = photoName
              ? `https://places.googleapis.com/v1/${photoName}/media?maxWidthPx=480&key=${encodeURIComponent(
                  apiKey.trim()
                )}`
              : undefined;
            const poi: POI = {
              id: `gtext-${pl.id}`,
              name,
              lat,
              lng,
              category: 'toerisme',
              categoryLabel: kw,
              description: `${ratingPrefix}${summary}`,
              descriptionLang: 'nl',
              hasRealInfo: Boolean(pl.editorialSummary?.text || rating !== undefined),
              imageUrl,
              sourceUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                `${name} ${lat},${lng}`
              )}`,
              sourceLabel: 'Google Maps',
              tags: {},
              score: 95 + (rating ? (rating - 3.5) * 10 : 0),
              distanceFromStart: haversineMeters(center, { lat, lng }),
            };
            return poi;
          })
          .filter((p): p is POI => p !== null);
      } catch {
        return [];
      }
    })
  );
  return results.flat();
}

/**
 * Discover POIs around a coordinate by running user-enabled sources in parallel.
 */
export async function fetchPoisAround(
  center: LatLng,
  radiusMeters: number,
  selectedInterests: InterestId[],
  geoapifyApiKey?: string,
  opentripmapApiKey?: string,
  poiSources?: PoiSourcesConfig,
  googlePlacesApiKey?: string,
  customInterests: string[] = []
): Promise<POI[]> {
  const effectiveInterests: InterestId[] =
    selectedInterests.length > 0 ? selectedInterests : [DEFAULT_INTEREST];
  const osmInterests: InterestId[] =
    selectedInterests.length > 0 ? selectedInterests : customInterests.length > 0 ? [] : [DEFAULT_INTEREST];

  // Detect if the user specifically wants food/drink/custom niche (so we don't flood results with unrelated monuments!)
  const isCustomOnly = customInterests.length > 0 && selectedInterests.length === 0;
  const isHorecaFocus =
    (selectedInterests.length === 1 && selectedInterests[0] === 'horeca') ||
    (isCustomOnly &&
      customInterests.every((kw) =>
        /caf[eé]s?|kroeg|bar|pub|taverne|koffie|terras|restaurant|frituur|bakker|ijs|eten|brouwerij|speeltuin|hond/i.test(
          kw
        )
      ));

  const geoapifyInterests: InterestId[] =
    isHorecaFocus ? ['horeca'] : effectiveInterests;

  const clampedRadius = Math.min(Math.max(radiusMeters, 800), 10000);
  const src: PoiSourcesConfig = poiSources ?? {
    osm: true,
    wikidata: true,
    commons: true,
    wikipedia: true,
    googlePlaces: true,
    geoapify: true,
    opentripmap: true,
  };

  // Skip generic heritage/tourism sources when user explicitly asked ONLY for cafés/horeca/playgrounds!
  const allowGenericTourismSources = !isHorecaFocus;

  // Run only user-enabled & relevant POI sources in parallel!
  const [
    osmPois,
    googlePois,
    googleCustomPois,
    wikidataPois,
    commonsPois,
    wikiPois,
    geoapifyPois,
    otmPois,
  ] = await Promise.all([
    src.osm
      ? fetchOverpassPois(center, clampedRadius, osmInterests, customInterests)
      : Promise.resolve([]),
    src.googlePlaces && googlePlacesApiKey && !isCustomOnly
      ? fetchGooglePlacesPois(center, clampedRadius, effectiveInterests, googlePlacesApiKey)
      : Promise.resolve([]),
    src.googlePlaces && googlePlacesApiKey && customInterests.length > 0
      ? fetchGooglePlacesCustomTextPois(center, clampedRadius, customInterests, googlePlacesApiKey)
      : Promise.resolve([]),
    src.wikidata && allowGenericTourismSources
      ? fetchWikidataGeoPois(center, clampedRadius, effectiveInterests[0])
      : Promise.resolve([]),
    src.commons && allowGenericTourismSources
      ? fetchWikimediaCommonsGeoPois(center, clampedRadius, effectiveInterests[0])
      : Promise.resolve([]),
    src.wikipedia && allowGenericTourismSources
      ? fetchWikipediaGeoPois(center, clampedRadius, effectiveInterests[0])
      : Promise.resolve([]),
    src.geoapify && geoapifyApiKey
      ? fetchGeoapifyPois(center, clampedRadius, geoapifyInterests, geoapifyApiKey)
      : Promise.resolve([]),
    src.opentripmap && opentripmapApiKey && allowGenericTourismSources
      ? fetchOpenTripMapPois(center, clampedRadius, effectiveInterests, opentripmapApiKey)
      : Promise.resolve([]),
  ]);

  // Merge & deduplicate
  const merged: POI[] = [];
  const seenNames = new Set<string>();

  const addIfUnique = (poi: POI) => {
    const key = poi.name.toLowerCase().trim();
    if (GENERIC_SINGLE_WORD_NAME.test(key)) return;
    if (seenNames.has(key)) return;

    const words = key.split(/[^a-z0-9à-ÿ]+/).filter((w) => w.length >= 5);
    const duplicateIdx = merged.findIndex((m) => {
      const dist = haversineMeters({ lat: m.lat, lng: m.lng }, { lat: poi.lat, lng: poi.lng });
      if (dist < 45) return true;
      // Same site deduplication: e.g. "Abdijsite Herkenrode" & "Abdij van Herkenrode" within 280m
      if (dist < 280 && words.length > 0) {
        const mKey = m.name.toLowerCase();
        return words.some((w) => mKey.includes(w));
      }
      return false;
    });

    if (duplicateIdx >= 0) {
      // Keep the richer entry (prefer one with image or Wikipedia tag)
      const existing = merged[duplicateIdx];
      const existingRich = (existing.imageUrl ? 2 : 0) + (existing.wikipediaTag ? 2 : 0);
      const newRich = (poi.imageUrl ? 2 : 0) + (poi.wikipediaTag ? 2 : 0);
      if (newRich > existingRich) {
        merged[duplicateIdx] = poi;
      }
      return;
    }

    seenNames.add(key);

    // Huge score boost for any POI matching the user's custom interest keywords!
    if (customInterests.length > 0) {
      const haystack = `${poi.name} ${poi.description} ${poi.categoryLabel}`.toLowerCase();
      const matchedKw = customInterests.find((kw) => haystack.includes(kw.toLowerCase().trim()));
      if (matchedKw) {
        poi = {
          ...poi,
          score: poi.score + 75,
          categoryLabel: matchedKw,
        };
      }
    }

    merged.push(poi);
  };

  googleCustomPois.sort((a, b) => b.score - a.score).forEach(addIfUnique);
  googlePois.sort((a, b) => b.score - a.score).forEach(addIfUnique);
  osmPois.sort((a, b) => b.score - a.score).forEach(addIfUnique);
  otmPois.sort((a, b) => b.score - a.score).forEach(addIfUnique);
  geoapifyPois.sort((a, b) => b.score - a.score).forEach(addIfUnique);
  wikidataPois.sort((a, b) => b.score - a.score).forEach(addIfUnique);
  commonsPois.sort((a, b) => b.score - a.score).forEach(addIfUnique);
  wikiPois.sort((a, b) => b.score - a.score).forEach(addIfUnique);

  return merged.sort((a, b) => b.score - a.score);
}

function countSentences(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  const matches = clean.match(/[^.!?]+[.!?]+/g);
  return matches ? matches.length : 1;
}

/** Enrich a list of selected route POIs with free Wikipedia summaries & optional locally-cached Gemini audiogids */
export async function enrichPoisWithWikipedia(
  pois: POI[],
  geminiApiKey?: string
): Promise<POI[]> {
  const cache = loadWikiCache();
  let cacheDirty = false;

  const enriched = await Promise.all(
    pois.map(async (poi) => {
      const cacheKey = poi.wikipediaTag || `name:${poi.name.toLowerCase()}`;
      if (cache[cacheKey]) {
        const wikiUrl = cache[cacheKey].wikipediaUrl ?? poi.wikipediaUrl;
        return {
          ...poi,
          description: cache[cacheKey].description,
          descriptionLang: cache[cacheKey].descriptionLang ?? 'nl',
          imageUrl: cache[cacheKey].imageUrl ?? poi.imageUrl,
          wikipediaUrl: wikiUrl,
          sourceUrl: wikiUrl || poi.sourceUrl,
          sourceLabel: wikiUrl ? 'Wikipedia' : poi.sourceLabel,
          hasRealInfo: true,
        };
      }

      const summary = await fetchWikipediaSummary(poi);
      if (summary) {
        cache[cacheKey] = { ...summary, cachedAt: Date.now() };
        cacheDirty = true;
        const wikiUrl = summary.wikipediaUrl ?? poi.wikipediaUrl;
        return {
          ...poi,
          description: summary.description,
          descriptionLang: summary.descriptionLang ?? 'nl',
          imageUrl: summary.imageUrl ?? poi.imageUrl,
          wikipediaUrl: wikiUrl,
          sourceUrl: wikiUrl || poi.sourceUrl,
          sourceLabel: wikiUrl ? 'Wikipedia' : poi.sourceLabel,
          hasRealInfo: true,
        };
      }

      // Optional Gemini enrichment ONLY when no Wikipedia article exists (result is cached locally!)
      if (geminiApiKey && geminiApiKey.trim().length > 10) {
        const aiStory = await generateGeminiPoiStory(poi, geminiApiKey);
        if (aiStory) {
          cache[cacheKey] = { ...aiStory, cachedAt: Date.now() };
          cacheDirty = true;
          return {
            ...poi,
            description: aiStory.description,
            descriptionLang: aiStory.descriptionLang,
            hasRealInfo: true,
          };
        }
      }

      return { ...poi, descriptionLang: (poi.descriptionLang ?? 'nl') as 'nl' | 'en' | 'de' | 'fr' };
    })
  );

  if (cacheDirty) {
    saveWikiCache(cache);
  }

  // Ensure every remaining POI has a clickable source link, real info,
  // AND either a photo OR rich info longer than 3 sentences!
  return enriched
    .filter((poi) => {
      if (isNonScenicInfrastructurePoi(poi)) return false;
      if (poi.isCustomStop) return true;
      if (!poi.hasRealInfo) return false;
      const hasPhoto = Boolean(poi.imageUrl);
      const hasMoreThan3Sentences = countSentences(poi.description) > 3;
      return hasPhoto || hasMoreThan3Sentences;
    })
    .map((poi) => ({
      ...poi,
      sourceUrl:
        poi.sourceUrl ||
        poi.wikipediaUrl ||
        `https://www.openstreetmap.org/?mlat=${poi.lat}&mlon=${poi.lng}#map=17/${poi.lat}/${poi.lng}`,
      sourceLabel: poi.sourceLabel || (poi.wikipediaUrl ? 'Wikipedia' : 'OpenStreetMap'),
    }));
}

async function fetchWikipediaSummary(
  poi: POI
): Promise<{
  description: string;
  descriptionLang: 'nl' | 'en' | 'de' | 'fr';
  imageUrl?: string;
  wikipediaUrl?: string;
} | null> {
  // 1. Try explicit wikipedia tag first (already linked to this exact place!)
  if (poi.wikipediaTag) {
    const parts = poi.wikipediaTag.split(':');
    const rawLang = parts.length > 1 ? parts[0].toLowerCase() : 'nl';
    const lang: 'nl' | 'en' | 'de' | 'fr' =
      rawLang === 'en' || rawLang === 'de' || rawLang === 'fr' ? rawLang : 'nl';
    const title = parts.length > 1 ? parts.slice(1).join(':') : parts[0];
    const res = await queryWikiRestSummary(lang, title, poi, true);
    if (res) return res;
  }

  // Never do a blind name lookup for generic single-word names like "Abdij" or "Park"
  if (GENERIC_SINGLE_WORD_NAME.test(poi.name.trim())) {
    return null;
  }

  // 2. Try Dutch Wikipedia by name — MUST verify article coordinates match this exact location!
  const nlByName = await queryWikiRestSummary('nl', poi.name, poi, false);
  if (nlByName) return nlByName;

  // 3. Fallback to English Wikipedia — also coordinate-verified!
  const enByName = await queryWikiRestSummary('en', poi.name, poi, false);
  if (enByName) return enByName;

  return null;
}

async function queryWikiRestSummary(
  lang: 'nl' | 'en' | 'de' | 'fr',
  title: string,
  poi: POI,
  fromExplicitTag: boolean
): Promise<{
  description: string;
  descriptionLang: 'nl' | 'en' | 'de' | 'fr';
  imageUrl?: string;
  wikipediaUrl?: string;
} | null> {
  try {
    const cleanTitle = encodeURIComponent(title.trim().replace(/ /g, '_'));
    const resp = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${cleanTitle}`);
    if (!resp.ok) return null;
    const data = await resp.json();
    if (!data?.extract || data.type === 'disambiguation') return null;

    // Crucial geographic check: reject generic dictionary/concept articles (e.g. "Een abdij is een klooster...")
    // that have no coordinates or point to a completely different place (> 2 km away)!
    const coords = data.coordinates as { lat?: number; lon?: number } | undefined;
    if (!fromExplicitTag) {
      if (coords?.lat === undefined || coords?.lon === undefined) {
        return null;
      }
      const distM = haversineMeters({ lat: poi.lat, lng: poi.lng }, { lat: coords.lat, lng: coords.lon });
      if (distM > 2000) {
        return null;
      }
    } else if (coords?.lat !== undefined && coords?.lon !== undefined) {
      const distM = haversineMeters({ lat: poi.lat, lng: poi.lng }, { lat: coords.lat, lng: coords.lon });
      if (distM > 5000) {
        return null;
      }
    }

    const sentences = (data.extract as string).match(/[^.!?]+[.!?]+/g) || [data.extract];
    const shortText = sentences.slice(0, 5).join(' ').trim();

    return {
      description: shortText,
      descriptionLang: lang,
      imageUrl: data.thumbnail?.source,
      wikipediaUrl: data.content_urls?.mobile?.page || data.content_urls?.desktop?.page,
    };
  } catch {
    return null;
  }
}
