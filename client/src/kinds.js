// Widget metadata for each evidence kind the agent can return.
// `group` decides where the widget sits on the results page.
export const KINDS = {
  lens: { label: 'Google Lens', group: 'visual' },
  vision: { label: 'Google Cloud Vision', group: 'visual' },
  street_view: { label: 'Google Street View', group: 'visual' },
  maps: { label: 'Google Maps', group: 'visual' },
  web: { label: 'Web pages', group: 'web' },
  news: { label: 'News & articles', group: 'web' },
  instagram: { label: 'Instagram', group: 'social' },
  facebook: { label: 'Facebook', group: 'social' },
  social_other: { label: 'Other social', group: 'social' },
  artist_site: { label: 'Artist’s website', group: 'social' },
  reddit: { label: 'Reddit', group: 'social' },
  sf_gov: { label: 'SF.gov & city agencies', group: 'sf' },
  sf_open_data: { label: 'DataSF open data', group: 'sf' },
  stairways: { label: 'SF Stairways', group: 'sf' },
  paint_the_city: { label: 'Paint the City utility boxes', group: 'sf' },
  archive: { label: 'DigitalSF & OpenSFHistory', group: 'sf' },
  gis: { label: 'Street sweeping & parking GIS', group: 'sf' },
  murals: { label: 'SF Mural Arts archive', group: 'sf' },
  trees: { label: 'SF Street Tree List', group: 'sf' },
  garages: { label: 'SF garage galleries', group: 'sf' },
  heritage: { label: 'San Francisco Heritage', group: 'sf' },
  art_architecture: { label: 'Art and Architecture SF', group: 'sf' },
  other: { label: 'Other sources', group: 'web' },
};

export const GROUPS = [
  { id: 'social', title: 'Artists & social media' },
  { id: 'sf', title: 'San Francisco sources' },
  { id: 'web', title: 'Around the web' },
];

export const STATUS_COPY = {
  solved: 'Solved',
  likely: 'Likely',
  unsolved: 'Not solved yet',
};

export const SUPPORTS_COPY = {
  location: 'Shows the location',
  identity: 'Identifies the subject',
  artist: 'Identifies the artist',
  context: 'Background',
  contradicts: 'Argues against',
};

export const VERIFY_COPY = {
  lens: { match: 'Lens agrees', partial: 'Lens partly agrees', no_match: 'Lens disagrees', not_run: 'Lens not run' },
  street_view: {
    match: 'Street View matches',
    partial: 'Street View partly matches',
    mismatch: 'Street View doesn’t match',
    not_checked: 'Street View not checked',
    unavailable: 'Street View unavailable',
  },
};

export const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};
