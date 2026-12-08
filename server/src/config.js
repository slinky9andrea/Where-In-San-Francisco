import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_DIR = path.resolve(here, '..');
export const ROOT_DIR = path.resolve(SERVER_DIR, '..');

// .env lives in the project root; a server/.env also works.
dotenv.config({ path: path.join(ROOT_DIR, '.env') });
dotenv.config({ path: path.join(SERVER_DIR, '.env') });

const env = (k, d = '') => (process.env[k] ?? d).trim();

export const config = {
  port: Number(env('PORT', '3001')),
  anthropicKey: env('ANTHROPIC_API_KEY'),
  model: env('CLAUDE_MODEL', 'claude-sonnet-5-5'),
  maxTurns: Number(env('MAX_AGENT_TURNS', '14')),
  maxWebSearches: Number(env('MAX_WEB_SEARCHES', '8')),
  maxStreetViews: Number(env('MAX_STREET_VIEW_CHECKS', '10')),
  // Pictures a street scan may take per case (Google's Static Street View: 10,000 free a month).
  maxScanPictures: Number(env('MAX_SCAN_PICTURES', '400')),
  // Google Places lookups (place photos) per case; only offered when Lens points to a place.
  maxPlaceLookups: Number(env('MAX_PLACE_LOOKUPS', '2')),
  maxWebFetches: Number(env('MAX_WEB_FETCHES', '10')),
  // Spending limits in US dollars for Claude (tokens + web searches).
  caseBudgetUsd: Number(env('CASE_BUDGET_USD', '0.40')),
  dailyBudgetUsd: Number(env('DAILY_BUDGET_USD', '3.00')),
  // Prices per million tokens (defaults: Claude Sonnet 5.5). Check current
  // pricing and adjust if you change CLAUDE_MODEL.
  price: {
    input: Number(env('PRICE_INPUT_PER_MTOK', '2')),
    output: Number(env('PRICE_OUTPUT_PER_MTOK', '10')),
    cacheWrite: Number(env('PRICE_CACHE_WRITE_PER_MTOK', '2.5')),
    cacheRead: Number(env('PRICE_CACHE_READ_PER_MTOK', '0.2')),
    webSearch: Number(env('PRICE_PER_WEB_SEARCH', '0.01')),
  },
  caseTimeoutMinutes: Number(env('CASE_TIMEOUT_MINUTES', '8')),
  wrapUpSeconds: Number(env('WRAP_UP_SECONDS', '90')),
  serpApiKey: env('SERPAPI_API_KEY'),
  visionKey: env('GOOGLE_CLOUD_API_KEY') || env('GOOGLE_MAPS_API_KEY'),
  mapsKey: env('GOOGLE_MAPS_API_KEY') || env('GOOGLE_CLOUD_API_KEY'),
  openDataDomain: env('SF_OPEN_DATA_DOMAIN', 'data.sfgov.org'),
  socrataToken: env('SOCRATA_APP_TOKEN'),
  dataDir: path.join(SERVER_DIR, 'data'),
  clientDist: path.join(ROOT_DIR, 'client', 'dist'),
};

export function capabilities() {
  return {
    claude: Boolean(config.anthropicKey),
    lens: Boolean(config.serpApiKey),
    vision: Boolean(config.visionKey),
    streetView: Boolean(config.mapsKey),
    model: config.model,
    caseTimeoutMinutes: config.caseTimeoutMinutes,
    caseBudgetUsd: config.caseBudgetUsd,
    dailyBudgetUsd: config.dailyBudgetUsd,
  };
}

export const USER_AGENT =
  'WhereInSanFranciscoAssistant/0.1 (personal research tool; +https://github.com/slinky9andrea)';

export function costUsd(u) {
  const p = config.price;
  return (
    ((u.input || 0) * p.input + (u.output || 0) * p.output + (u.cacheWrite || 0) * p.cacheWrite + (u.cacheRead || 0) * p.cacheRead) / 1e6 +
    (u.searches || 0) * p.webSearch
  );
}
