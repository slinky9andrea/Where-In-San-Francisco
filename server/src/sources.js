// The San Francisco-specific sources the assistant searches, in the order the
// workflow prefers them. `kind` is the widget type the UI uses for evidence
// found on that source.

export const SF_SOURCES = [
  {
    kind: 'sf_gov',
    option: null,
    name: 'SF.gov',
    url: 'https://www.sf.gov',
    domains: ['sf.gov', 'sfgov.org', 'sfplanning.org', 'sfarts.org', 'sfpublicworks.org', 'sfrecpark.org', 'sfpl.org'],
    use: 'City agencies: Planning & Historic Preservation (Article 10 landmarks #1–#318+, landmark districts, surveys), SF Arts Commission Civic Art Collection (4,000+ sculptures, monuments, civic art), Public Works (stairways, sidewalks, right-of-way), Rec & Park (220+ parks, monuments, Coit Tower murals), SF Public Library.',
  },
  {
    kind: 'sf_open_data',
    option: 'sfdata',
    name: 'DataSF open data',
    url: 'https://data.sfgov.org',
    domains: ['data.sfgov.org', 'data.sf.gov'],
    use: 'Open data portal. Use the sf_open_data tool: addresses (Enterprise Addressing System), registered business locations (storefront signs), landmarks, street trees, public art, parcels.',
  },
  {
    kind: 'trees',
    option: 'trees',
    name: 'SF Street Tree List',
    url: 'https://data.sfgov.org/d/tkzw-k3nq',
    domains: [],
    use: 'Every street tree the city tracks, with species and the address it stands in front of. Use the street_trees tool. Front-yard trees are usually not listed.',
  },
  {
    kind: 'stairways',
    option: null,
    name: 'SF Stairways & Pedestrian Paths',
    url: 'https://www.sfstairways.com/pedestrian_paths/',
    domains: ['sfstairways.com'],
    use: '369+ public hillside stairways, mosaic steps (16th Ave Tiled Steps, Hidden Garden Steps), boardwalks and pedestrian lanes.',
  },
  {
    kind: 'paint_the_city',
    option: 'murals',
    name: 'Paint the City — utility box map',
    url: 'https://www.google.com/maps/d/viewer?mid=1p_wb7d9zzJ0kDY0mfsFxBs_dBtO6ZM4',
    domains: ['paintthecitysf.com'],
    use: 'The program map of painted traffic-signal utility boxes (intersections, neighborhood groups, some artists and photos). Read it with the utility_boxes tool; the old paintthecitysf.com site has expired.',
  },
  {
    kind: 'paint_the_city',
    option: 'murals',
    name: 'Civic Joy Fund — Paint the City',
    url: 'https://civicjoyfund.org/projects/paint-the-city',
    domains: ['civicjoyfund.org'],
    use: 'More painted utility boxes and artist attributions.',
  },
  {
    kind: 'archive',
    option: null,
    name: 'DigitalSF (SFPL History Center)',
    url: 'https://digitalsf.org/',
    domains: ['digitalsf.org'],
    use: '80,000+ historical photos, vintage storefronts, Sanborn fire insurance maps (1884–1950).',
  },
  {
    kind: 'archive',
    option: null,
    name: 'OpenSFHistory (Western Neighborhoods Project)',
    url: 'https://www.opensfhistory.org',
    domains: ['opensfhistory.org', 'outsidelands.org'],
    use: '54,000+ geolocated historic streetscapes, transit and architecture by neighborhood.',
  },
  {
    kind: 'gis',
    option: 'sweeping',
    name: 'SF street sweeping & parking GIS',
    url: 'https://sfgov.maps.arcgis.com',
    domains: ['sfgov.maps.arcgis.com', 'sfmta.com'],
    use: 'Street-cleaning schedules by block and side of street (use the street_sweeping tool for the data), Residential Parking Permit areas. Useful when a street-sweeping or RPP sign is visible.',
  },
  {
    kind: 'murals',
    option: 'murals',
    name: 'SF Mural Arts (archive)',
    url: 'http://www.sfmuralarts.com/',
    domains: ['sfmuralarts.com'],
    use: 'Older murals (10+ years). The site is plain http://, not https://.',
  },
  {
    kind: 'heritage',
    option: null,
    name: 'San Francisco Heritage',
    url: 'https://www.sfheritage.org/',
    domains: ['sfheritage.org'],
    use: 'Public art, murals, landmarks, preservation efforts, cultural districts, Legacy Businesses.',
  },
  {
    kind: 'art_architecture',
    option: 'murals',
    name: 'Art and Architecture SF',
    url: 'https://artandarchitecture-sf.com/',
    domains: ['artandarchitecture-sf.com'],
    use: 'Collection of SF public art and architecture with locations.',
  },
  {
    kind: 'garages',
    option: null,
    name: 'SF Garages (sfgarages.com)',
    url: 'https://www.sfgarages.com',
    domains: ['sfgarages.com'],
    use: "Ian Wood's photo galleries of artsy garages and garage-door art, grouped by neighborhood (Mission, SOMA, Haight/Castro, North Beach, Pacific Heights, Sunset, Cole Valley, Here and There). The photos have no addresses or captions: use the sf_garages tool to compare the photo with a neighborhood's gallery; a match tells you the neighborhood, then narrow it down with Street View.",
  },
  {
    kind: 'garages',
    option: null,
    name: '@garagedoork.sf on Instagram',
    url: 'https://www.instagram.com/garagedoork.sf/',
    domains: [],
    urls: ['instagram.com/garagedoork.sf'],
    use: 'Instagram account of San Francisco garage doors. Instagram pages can\'t be opened here, so search for "garagedoork.sf" (posts and their captions or locations sometimes show up in search results), and treat any Lens match from this account as a strong lead.',
  },
  {
    kind: 'murals',
    option: 'murals',
    name: 'FindMASA (findmasa.com)',
    url: 'https://findmasa.com/city/san-francisco',
    domains: ['findmasa.com'],
    use: 'Community archive of about 900 San Francisco murals, each with its artist, street address, neighborhood, map point and photo. Use the mural_archives tool: by artist when a signature or Lens names one, or page through the SF list to compare photos.',
  },
  {
    kind: 'murals',
    option: 'murals',
    name: 'Street Art Cities (streetartcities.com)',
    url: 'https://streetartcities.com/cities/sanfrancisco',
    domains: ['streetartcities.com'],
    use: 'Community map of street art, with each artwork\'s title, artist, street address, date and photo. Use the mural_archives tool (artist pages are streetartcities.com/artists/<name>).',
  },
  {
    kind: 'hearts',
    option: 'murals',
    name: 'Hearts in SF sculptures (sfghf.org)',
    url: 'https://sfghf.org/hearts-in-sf-sculptures/',
    domains: ['sfghf.org'],
    use: "The SF General Hospital Foundation's heart sculptures on display around the city, with artist, year, venue, address and photo. Use the hearts_sf tool to compare a heart-shaped sculpture with them.",
  },
];

export function sourcesForPrompt(options = {}) {
  return SF_SOURCES.filter((s) => !s.option || options[s.option])
    .map((s) => `- ${s.name} — ${s.url}\n  ${s.use}`)
    .join('\n');
}
