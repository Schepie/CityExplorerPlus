export interface ReleaseNote {
  version: string;
  date: string;
  title: string;
  items: string[];
}

export const APP_VERSION = '1.14.1';

export const CHANGELOG: ReleaseNote[] = [
  {
    version: '1.14.1',
    date: '1 dec 2026',
    title: 'Betrouwbare stadsherkenning (o.a. Brugge & Rome)',
    items: [
      'Omgevingsherkenning omgezet naar razendsnelle Wikipedia GeoSearch-dichtheid zodat historische steden zoals Brugge, Gent en Rome altijd correct als 🏛️ Historische stad worden herkend (ook als Overpass druk is).',
    ],
  },
  {
    version: '1.14.0',
    date: '1 dec 2026',
    title: 'POI-schuifregelaar met gelijkmatige spreiding',
    items: [
      'Schuifregelaar (Minder ↔ Meer) in het route-overzicht om het aantal POIs direct te verhogen of verlagen zonder herberekening.',
      'De overgebleven POIs worden automatisch gelijkmatig verdeeld over de volledige lengte van de lus.',
    ],
  },
  {
    version: '1.13.2',
    date: '1 dec 2026',
    title: 'Standaard ondergrond op Verhard',
    items: [
      'De standaard ondergrondkeuze staat nu op 🛣️ Verhard (met 1 tik om te schakelen naar ⚖️ Mix of 🥾 Onverhard).',
    ],
  },
  {
    version: '1.13.1',
    date: '1 dec 2026',
    title: 'Gelijkmatige POI-spreiding over de volledige lus',
    items: [
      'Zoekt nu extra POIs op 33% en 67% langs de lus en verdeelt highlights gelijkmatig over de volledige afstand (voorkomt dat alle POIs in steden zoals Rome rond het startpunt klonteren).',
    ],
  },
  {
    version: '1.13.0',
    date: '1 dec 2026',
    title: 'Slimme omgevingsherkenning per locatie',
    items: [
      'Past standaard interesses automatisch aan de omgeving rond je startpunt aan (0 AI-tokens): 🏛️ Historische stad, 🌆 Moderne stad, 🌊 Water-/kustgebied of 🌿 Natuur & platteland.',
      'Licht de aanbevolen interesse-chips subtiel op zolang je zelf nog niets handmatig hebt gekozen.',
    ],
  },
  {
    version: '1.12.2',
    date: '1 dec 2026',
    title: 'Verbrede standaard POI-groep voor meer highlights',
    items: [
      'Standaardgroep "Toeristische attracties" uitgebreid over OpenStreetMap, Geoapify en Google Places met o.a. musea, kastelen, abdijen, molens, ruïnes, parken, natuurgebieden, kunstwerken en torens.',
      'Kandidaat-POIs langs de route verhoogd naar 18 zodat er na de foto-/3-zinnen-filter veel meer waardevolle POIs overblijven.',
    ],
  },
  {
    version: '1.12.1',
    date: '1 dec 2026',
    title: 'Abdijen als attractie, ruimere fietscorridor & BRouter fietsfix',
    items: [
      'Abdijen en kloosters (historic=monastery / abbey) toegevoegd aan Toeristische attracties & Erfgoed.',
      'POI-corridor langs fietsroutes verruimd naar 250m zodat bezienswaardigheden vlak naast het fietspad (zoals Abdij van Herkenrode) altijd worden meegepakt.',
      'BRouter-fietsprofiel gefixt (trekking i.p.v. mtb dat HTTP 400 gaf).',
    ],
  },
  {
    version: '1.12.0',
    date: '1 dec 2026',
    title: 'Strengere POI-kwaliteit & altijd bronlink',
    items: [
      'POIs zonder foto waarvan de info niet langer is dan 3 zinnen worden automatisch verborgen.',
      'Wikipedia-beschrijvingen tonen nu tot 5 zinnen voor rijkere uitleg.',
      'Elke POI toont altijd een directe klikbare bronlink (Wikipedia, Wikimedia, Wikidata, Google Maps, Website of OpenStreetMap).',
    ],
  },
  {
    version: '1.11.1',
    date: '1 dec 2026',
    title: 'Fix strikte eigen-interesse filtering (cafés & horeca)',
    items: [
      'Opgelost dat bij een eigen interesse zoals "cafe" toch nog algemene monumenten meekwamen; nu komen uitsluitend echte cafés met inhoudelijke info terug.',
    ],
  },
  {
    version: '1.11.0',
    date: '1 dec 2026',
    title: 'Strikte interesse-filter & geen lege POIs meer',
    items: [
      'POIs zonder echte, inhoudelijke informatie (geen verhaal, geen openingstijden/terras/aanbod, geen Google rating) worden automatisch verborgen.',
      'Zoeken op eigen interesses zoals "cafe", "cafés", "terras" of "horeca" filtert nu strikt op echte cafés/horeca met feitelijke info (zoals terras, openingstijden, brouwerij of Google-beoordeling) zonder ongerelateerde monumenten.',
    ],
  },
  {
    version: '1.10.1',
    date: '1 dec 2026',
    title: 'Alleen plaats-specifieke POI-info (geen generieke definities)',
    items: [
      'Generieke enkelvoudige POI-namen (zoals "Abdij", "Kerk", "Park" of "Molen" zonder plaatsnaam) worden automatisch weggefilterd.',
      'Wikipedia-artikelen worden nu op coördinaten geverifieerd zodat algemene begripsomschrijvingen nooit meer verschijnen.',
      'Dubbele POIs op dezelfde site (bijv. "Abdijsite Herkenrode" en "Abdij van Herkenrode") worden samengevoegd met behoud van de versie met foto en verhaal.',
    ],
  },
  {
    version: '1.10.0',
    date: '1 dec 2026',
    title: 'Eigen vrije interesses toevoegen (+ Eigen)',
    items: [
      'Voeg je eigen interesses toe via de knop "+ Eigen" (bijv. kapellen, brouwerijen, speeltuinen, molens, street art of hondenlosloopzone) en bewaar ze als herbruikbare chips.',
      'Slimme matching op OpenStreetMap-tags & -namen, Wikidata/Wikipedia-beschrijvingen én Google Places Text Search (indien actief).',
    ],
  },
  {
    version: '1.9.1',
    date: '1 dec 2026',
    title: 'Direct centreren op huidige locatie bij opstarten',
    items: [
      'De kaart centreert bij het openen direct op jouw huidige locatie in het zichtbare deel boven het startmenu.',
      '2-staps GPS-bepaling (eerst hoge nauwkeurigheid, daarna snelle Wi-Fi/netwerk fallback) én onthouden van je laatst bekende positie.',
    ],
  },
  {
    version: '1.9.0',
    date: '25 nov 2026',
    title: 'Google Places API (eigen key) voor top-beoordeelde POIs',
    items: [
      'Gebruikers kunnen nu hun eigen Google Places API (New) sleutel toevoegen in het tabblad API’s (100% lokaal bewaard + QR-sync).',
      'Haalt populaire, hoog beoordeelde highlights en horeca op met ★ sterrenratings, aantallen reviews, Nederlandse samenvattingen en foto’s.',
    ],
  },
  {
    version: '1.8.2',
    date: '25 nov 2026',
    title: 'Zelf POI-bronnen selecteren in instellingen',
    items: [
      'Kies zelf welke POI-bronnen actief zijn in het Optiemenu: OpenStreetMap, Wikidata, Wikimedia Commons, Wikipedia, Geoapify en OpenTripMap.',
    ],
  },
  {
    version: '1.8.1',
    date: '25 nov 2026',
    title: 'Wikimedia Commons GeoSearch (lokale fotoparels)',
    items: [
      'Gratis Wikimedia Commons GeoSearch toegevoegd (0 API-key): vindt lokale molens, kapellen, historische gebouwen en natuurplekken met echte foto’s en omschrijvingen.',
    ],
  },
  {
    version: '1.8.0',
    date: '25 nov 2026',
    title: 'Wikidata erfgoed-POIs & OpenTripMap',
    items: [
      'Gratis Wikidata GeoSearch toegevoegd (0 API-key): ontdekt lokale kapellen, kastelen, monumenten en natuurgebieden (zoals Herkenrodebos) met foto’s en sitelinks-populariteitsscore.',
      'Optionele OpenTripMap API-key toegevoegd in het API’s-tabblad (inclusief 1-tik Plak, Test en versleutelde QR-sync).',
    ],
  },
  {
    version: '1.7.0',
    date: '25 nov 2026',
    title: 'Echte BRouter wandel- & onverharde paden',
    items: [
      'BRouter (hiking-mountain / MTB / trekking) toegevoegd als primaire route-engine voor onverharde paden — vermijdt drukke gewestwegen (N-wegen) en kiest echte wandel- en bospaden.',
      'Toont nu het exacte percentage onverhard/wandelpad in het route-overzicht.',
      'Fix: stadsnaam "Utrecht" wordt niet meer onterecht getoond op andere GPS-locaties.',
    ],
  },
  {
    version: '1.6.1',
    date: '25 nov 2026',
    title: 'Gratis donkere nachtkaart zonder API-key',
    items: [
      'CARTO Dark Matter (die nu een API-key vereist) vervangen door gratis Esri Dark Gray nachtkaart + straat-/plaatsnamen (0 API-key nodig).',
    ],
  },
  {
    version: '1.6.0',
    date: '25 nov 2026',
    title: 'Onverharde paden & echte wandel-/bospaden',
    items: [
      'Nieuwe padkeuze in de routeplanner: 🥾 Onverhard (wandel-/bospaden & gravel), ⚖️ Mix of 🛣️ Verhard.',
      'Gebruikt automatisch de hiking- en MTB-profielen (foot-hiking / cycling-mountain) bij OpenRouteService én trekt de lus via echte OpenStreetMap onverharde paden.',
    ],
  },
  {
    version: '1.5.0',
    date: '24 nov 2026',
    title: 'Versleutelde QR- & PIN-sync tussen PC en GSM',
    items: [
      'Zet al je API-keys en stemvoorkeur met één AES-256 versleutelde QR-code of sync-link over van PC naar GSM (zonder extern account).',
      'Scan de QR-code met je telefooncamera, vul je zelfgekozen PIN/wachtwoord in en al je keys zijn direct actief.',
    ],
  },
  {
    version: '1.4.0',
    date: '24 nov 2026',
    title: 'Snelle eigen API-keys & lokale POI-cache',
    items: [
      'Nieuw API’s-tabblad met 1-tik Plak, live Test-knop en directe aanmaaklinks voor OpenRouteService, MapTiler Outdoor, Google Gemini en Geoapify.',
      'MapTiler-key ontgrendelt automatisch een extra Outdoor/Topo wandel- & fietskaartlaag.',
      'Gemini Flash-Lite schrijft optioneel Nederlandse audiogids-verhaaltjes voor POIs zonder Wikipedia, 100% lokaal gecachet.',
      'Lokale POI-cache teller en Wis-knop; alle keys blijven uitsluitend op jouw eigen toestel.',
    ],
  },
  {
    version: '1.3.1',
    date: '24 nov 2026',
    title: 'App-informatie & stemkeuze',
    items: [
      'Ontwikkelaarsvermelding (Geert Schepers) toegevoegd in het optiemenu en de app-metadata.',
    ],
  },
  {
    version: '1.3.0',
    date: '24 nov 2026',
    title: 'Stemkeuze: Vlaams / Nederlands & Vrouw / Man',
    items: [
      'Kies zelf tussen Vlaams (BE) of Nederlands (NL) voor turn-by-turn navigatie en POI-uitleg.',
      'Kies tussen vrouwelijke of mannelijke stem, of selecteer direct een specifieke stem van je toestel.',
    ],
  },
  {
    version: '1.2.0',
    date: '24 nov 2026',
    title: 'Mobiele verfijning, slimme POI-filter & Updates',
    items: [
      'Versienummer, live update-controle en "Wat is er nieuw?"-overzicht toegevoegd.',
      'Alle iconen op GSM-schermen netjes zichtbaar via de verticale kaartbalk rechts.',
      'Niet-historische gewestwegen en verkeersbruggen worden automatisch uit POIs gefilterd.',
      'Inklapbaar startmenu & route-overzicht om op je telefoon makkelijk je vertrekpunt aan te duiden.',
      'Verbeterde POI-ontdekking (parallel OpenStreetMap + NL/EN Wikipedia) en ±10% afstandskalibratie.',
    ],
  },
  {
    version: '1.1.0',
    date: '24 nov 2026',
    title: 'Komoot- & Google Maps-uitbreiding',
    items: [
      'Hoogteprofiel met stijgingsmeters & actuele weer- en wind-badge op de startlocatie.',
      'POIs verwijderen of eigen tussenstops toevoegen met directe herberekening.',
      'Automatisch herberekenen bij afwijken + Pitstop-zoeker (koffie, toilet, drinkwater).',
      'Route delen via link & QR-code, ritsamenvatting & Dagboek.',
      'Google Maps-stijl 2D/3D kantelen, Satelliet- en Nachtmodus + meertalige voorleesstem.',
    ],
  },
  {
    version: '1.0.0',
    date: '24 nov 2026',
    title: 'Eerste release van CityExplorerPlus',
    items: [
      'Installeerbare PWA voor Android & iPhone met fiets- en wandellusroutes op afstand of tijd.',
      'Interesse-selectie met standaard toeristische attracties, turn-by-turn navigatie & GPS-simulatie.',
      'POI-geofencing met geluidssignaal, popup met foto en tekst-naar-spraak voorleesfunctie.',
      'Stad & vertrekpunt zoeken en routes volledig offline opslaan (kaarttegels + POIs).',
    ],
  },
];
