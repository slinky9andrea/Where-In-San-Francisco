import { capabilities } from './config.js';

// The searches the user can switch on or off per case (checkboxes on the start page).
export const SEARCH_OPTIONS = {
  lens: { label: 'Google Lens', needs: (c) => c.lens || c.vision },
  sfdata: { label: 'SF Data Portal' },
  streetview: { label: 'Street View', needs: (c) => c.streetView },
  sweeping: { label: 'Street Sweeping' },
  murals: { label: 'Murals / Art' },
  trees: { label: 'Street Trees' },
};

// Everything on unless the request says otherwise; a search whose API key is
// missing is always off.
export function parseOptions(raw) {
  let given = {};
  try {
    given = typeof raw === 'string' && raw ? JSON.parse(raw) : raw || {};
  } catch {
    given = {};
  }
  const caps = capabilities();
  const out = {};
  for (const [key, def] of Object.entries(SEARCH_OPTIONS)) {
    const wanted = given[key] === undefined ? true : Boolean(given[key]);
    out[key] = wanted && (!def.needs || Boolean(def.needs(caps)));
  }
  return out;
}

export function optionLabels(options, on = true) {
  return Object.entries(SEARCH_OPTIONS)
    .filter(([k]) => Boolean(options?.[k]) === on)
    .map(([, d]) => d.label);
}
