import * as cheerio from 'cheerio';
import { config } from './config.js';
import { safeFetch, fetchJson } from './net.js';
import { cropOriginal, normalizeForModel } from './image.js';
import { IMAGES_DIR } from './jobs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { frontView, houseNumber, googlePanoNear, closestGooglePano, streetSegments, blocksBetween, areaBlocks, bearing as bearingOf, metres as metresOf } from './frontage.js';
import { rppArea, buildingsWithUnit } from './parking.js';
import { loadBoxes, photoAt, mapViewerUrl } from './utilityboxes.js';
import { findBusinesses } from './businesses.js';
import { findTrees } from './trees.js';
import { findBuildings, describeBuilding, BUILDING_KINDS } from './buildings.js';
import { loadHearts } from './hearts.js';
import { listSolved, caseImagePath } from './solved.js';
import { masaCityPage, masaArtist, sacArtist, sacRecent } from './muralarchives.js';
import { BOX_DECKS, deckFor, openDeck, renderPage, contactSheet } from './boxdesigns.js';

// Custom tools the agent can call. Each handler returns
//   { content: [...Anthropic content blocks], ui?: {...}, summary: 'short log line' }
// `ui` is forwarded to the browser as live evidence.

const SOURCE_KINDS = [
  'lens', 'vision', 'street_view', 'maps', 'web', 'instagram', 'facebook', 'social_other', 'reddit',
  'sf_gov', 'sf_open_data', 'stairways', 'paint_the_city', 'archive', 'gis', 'murals', 'heritage',
  'art_architecture', 'artist_site', 'news', 'trees', 'other',
];

export const TOOL_DEFS = [
  {
    name: 'mural_archives',
    description:
      "Look up San Francisco murals in two community archives that give each mural's address, map point and photo: FindMASA (findmasa.com, ~900 SF murals) and Street Art Cities (streetartcities.com). With an artist (a name or handle read from a signature, e.g. \"Camer1\"), you get that artist's SF murals from both; without one, you get a page of FindMASA's SF list (100 per page, newest first) or Street Art Cities' recent additions. The photos come as labelled contact sheets (M1, M2, …) to compare with the user's photo; mark a match with place_photo_match, then confirm the address in Street View.",
    input_schema: {
      type: 'object',
      properties: {
        artist: { type: 'string', description: 'Artist name or handle, e.g. "Camer1" or "Cameron Moberg". Leave out to browse the city list.' },
        site: { type: 'string', enum: ['both', 'findmasa', 'streetartcities'], description: 'Which archive (default both).' },
        page: { type: 'number', description: 'Without an artist: which page of FindMASA\'s SF list (1 = newest). With an artist: which page of photos (24 per page).' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number' } },
          description: 'Only murals within radius_m metres (default 1000) of this point.',
        },
      },
    },
  },
  {
    name: 'page_photos',
    description:
      "Collect the photos on one web page (an artist's website or portfolio, a news article about a mural, a mural archive or gallery page) and show them to you as labelled contact sheets (W1, W2, …) with each photo's caption and link, so you can compare them with the user's photo. Use it once you know the artist or a page likely to show this piece: a match tells you which work it is, and the page's caption or text usually says where it is. Mark matches with place_photo_match. Instagram and Facebook need a login and can't be read.",
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The page, e.g. the artist\'s portfolio or an article URL from a search result.' },
        page: { type: 'number', description: 'Which page of photos (24 per page), 1 first.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'solved_cases',
    description:
      "Search the places the user already solved in earlier cases (they marked the app's answer correct, or entered the real address): each with its address, coordinates, what it was, and its photo. Call it early, with a few words for what this photo shows (e.g. [\"mural\", \"skatepark\"] or [\"blue\", \"stucco\", \"topiary\"]), or with no words to list them all; pass show_photos to compare their photos with this one. A match means the place was solved before: confirm it in Street View and cite the case.",
    input_schema: {
      type: 'object',
      properties: {
        words: { type: 'array', items: { type: 'string' }, description: 'Words to look for in what each solved place was, its address and the user\'s notes. Leave out to list all.' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number' } },
          description: 'Only places within radius_m metres (default 1500) of this point.',
        },
        show_photos: { type: 'boolean', description: 'Also show their photos as labelled contact sheets (24 per page).' },
        page: { type: 'number', description: 'Which page of photos, 1 first.' },
      },
    },
  },
  {
    name: 'box_designs',
    description:
      `The city's Paint the City / Paint the Void utility-box approval decks (PDFs on sf.gov): page after page of box locations with the artist's name and the design mock-up, covering far more boxes than the map's photos (Valencia, Mission St, 16th St, Divisadero, Geary/Richmond, Upper Market/Castro, Downtown/Tenderloin, Bayview). Without pages: lists each deck's pages with their text (filter with query, e.g. "Valencia" or an artist). With deck and sheets: skims the deck as contact sheets of 9 numbered page thumbnails (up to 3 sheets a call). With deck and pages: shows those pages full size (up to 6) with their text, so you can compare the design with the photo and read the location. Designs are pictures, so a text search won't find "a flower with an eye": skim the sheets of the decks that cover the likely area, then open the promising pages. Decks (deck-a is the main one): ${BOX_DECKS.map((d) => `${d.id} = ${d.title}`).join('; ')}. Another sf.gov / media.api.sf.gov / sfmta.com PDF URL from a search result (e.g. an Arts Commission utility-box approval packet) also works as deck.`,
    input_schema: {
      type: 'object',
      properties: {
        deck: { type: 'string', description: 'A deck id (deck-a, deck-b, deck-c) or an sf.gov/sfmta.com PDF URL. Leave out to list all decks.' },
        query: { type: 'string', description: 'Words to find in page text: a street, neighborhood or artist.' },
        pages: { type: 'array', items: { type: 'number' }, maxItems: 6, description: 'Page numbers to show as full pictures (needs deck).' },
        sheets: { type: 'array', items: { type: 'number' }, maxItems: 3, description: 'Contact sheets to show (needs deck): sheet 1 = pages 1–9, sheet 2 = pages 10–18, and so on, as numbered thumbnails. Use them to skim a deck for a design when the text search finds nothing.' },
      },
    },
  },
  {
    name: 'utility_boxes',
    description:
      "Paint the City's painted traffic-signal utility boxes (Civic Joy Fund), from the program's own map: every box's intersection, neighborhood group and coordinates, plus the artist and a photo where the map has them (about 30 of ~240 boxes). Use it whenever the photo shows a painted utility box. With show_photos it returns the box photos, 8 per page, labelled, so you can compare each with the photo; filter by query (artist, street), neighborhood, or near a point. Boxes without a photo can be checked with street_view at their intersection.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to match in the intersection, neighborhood or artist, e.g. "Geary", "Sami See".' },
        neighborhood: { type: 'string', description: 'A neighborhood group from the map, e.g. "Mission", "Hayes Valley", "Richmond".' },
        near: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number' } }, description: 'Keep boxes within radius_m (default 800) of this point, nearest first.' },
        show_photos: { type: 'boolean', description: 'Return the photos of matching boxes that have one, 8 per page.' },
        page: { type: 'number', description: 'Photo page, from 1.' },
      },
    },
  },
  {
    name: 'parking_area',
    description:
      'Where a Residential Permit Parking (RPP) area is. In San Francisco the letter on a parking sign ("2 HOUR PARKING … EXCEPT AREA O PERMITS") is the RPP area; street-cleaning signs have no zone letter, so a "zone" letter the user mentions is almost always an RPP area. Give the area letter(s), optionally a street fragment. Returns, per area, its extent (south/north/west/east and center), the streets that carry it when the city data names them, and sample points, ready for find_addresses near those points.',
    input_schema: {
      type: 'object',
      properties: {
        areas: { type: 'array', items: { type: 'string' }, description: 'RPP area letters, e.g. ["O", "E"].' },
        street: { type: 'string', description: 'Optional street name fragment to keep only that street.' },
      },
      required: ['areas'],
    },
  },
  {
    name: 'find_addresses',
    description:
      "List real San Francisco addresses from the city's official address registry (DataSF Enterprise Addressing System). Two ways to use it: (1) a house number, or part of one, seen in the photo: pass `number`, narrowed by a street fragment, neighborhood, ZIP or a point and radius; (2) a block, e.g. a caption saying \"800 block of Cole\": pass `street` and `block` (800 → every address 800–899 on Cole, both sides), plus `near` when a source gives a point, so the list comes back nearest-first. (3) a whole street, e.g. the user says \"find this on Clement Street\" with no block: pass only `street` (plus nhood to stay in one stretch) and get one address per block along it, mid-block, ready to walk 8 blocks at a time; (4) a unit letter or number seen on a door or mailbox, e.g. unit \"A\" of a condo: pass `unit` with a street, neighborhood or `near` point, and get every building that has that unit, nearest first. Returns each address with its side of the street (odd/even), coordinates and distance, ready for street_view_walk or street_view.",
    input_schema: {
      type: 'object',
      properties: {
        number: { type: 'string', description: 'House number, digits only, e.g. "44". Leave out when using block.' },
        unit: { type: 'string', description: 'A unit, e.g. "A", to list buildings that have it. Needs street, nhood or near.' },
        number_ends: { type: 'string', description: 'Every address whose house number ends in these digits, e.g. "1" for 1, 11, 21, 451… (the user says "the number ends in 1"). Needs street, nhood or zip; don\'t pass number with it.' },
        around: { type: 'string', description: 'When you pull the block or neighbours of a lead you are checking, the lead\'s address, e.g. "2311 42nd Ave". The case page then labels the list as its neighbours rather than as matches.' },
        block: { type: 'number', description: 'Hundred block, e.g. 800 for "the 800 block". Needs street.' },
        number_from: { type: 'number', description: 'Optional range start instead of block, e.g. 840. Needs street.' },
        number_to: { type: 'number', description: 'Optional range end (inclusive), e.g. 860.' },
        per_block: { type: 'number', description: 'With a street and a range: 1 = one address per block, 2 = one per side of each block. A street with no number, block or range always gives one per block.' },
        suffix: { type: 'string', description: 'Optional number suffix such as "A" or "1/2".' },
        street: { type: 'string', description: 'Optional street name or fragment, e.g. "Belvedere" or "ALV" from a partly visible sign.' },
        nhood: { type: 'string', description: 'Optional neighborhood name fragment, e.g. "Mission", "Haight", "Sunset".' },
        zip: { type: 'string', description: 'Optional 5-digit ZIP code.' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number', description: 'Default 800, max 5000.' } },
          description: 'Optional: keep only addresses within radius_m metres of this point.',
        },
        limit: { type: 'number', description: 'Max addresses to return (default 80, max 200).' },
      },
    },
  },
  {
    name: 'place_photos',
    description:
      "Up to 10 Google Maps photos of one named place (owner and visitor photos, as Google picks them), via the Google Places API. Only for a place Google Lens pointed to (a park, business, venue or building named in the Lens results): use it to compare those photos with the user's photo, especially for things Street View can't see from the street (inside a park, a courtyard, an interior wall). Give the place's name plus address or cross streets. Limited to a couple of lookups per case.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The place as Lens named it, with its address if known, e.g. "Balboa Skatepark, 2096 San Jose Ave".' },
      },
      required: ['query'],
    },
  },
  {
    name: 'place_photo_match',
    description:
      "Mark one photo from place_photos (P1, P2, …) or page_photos (W1, W2, …) as a possible or likely match for the user's photo. Call it once for each photo that shows the same thing (same mural, wall, graffiti, structure), before submit_findings. Only marked photos are shown to the user, full size with their source and a link, so don't skip this when a photo matches. Don't mark photos that merely show the same kind of place or the same artist's style.",
    input_schema: {
      type: 'object',
      properties: {
        photo: { type: 'string', description: 'The photo label from place_photos or page_photos, e.g. "P3" or "W12".' },
        verdict: { type: 'string', enum: ['likely', 'possible'], description: 'likely: clearly the same thing; possible: could be, not certain.' },
        why: { type: 'string', description: 'One short sentence: what matches (e.g. "same Frisko lettering on the bowl wall, top right").' },
      },
      required: ['photo', 'verdict', 'why'],
    },
  },
  {
    name: 'hearts_sf',
    description:
      "The Hearts in SF heart sculptures on display in San Francisco (SF General Hospital Foundation, sfghf.org): title, artist, year, venue, street address and map point for each, and their photos as labelled contact sheets (H1, H2…). Use it whenever the photo shows a heart-shaped sculpture. A match gives the exact location. Pass show_photos to compare pictures; near keeps only hearts close to a point.",
    input_schema: {
      type: 'object',
      properties: {
        show_photos: { type: 'boolean', description: 'Show the photos as contact sheets (24 per page).' },
        page: { type: 'number', description: 'Which page of photos, 1 first.' },
        near: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number' } }, description: 'Only hearts within radius_m (default 1500) of this point.' },
      },
    },
  },
  {
    name: 'sf_garages',
    description:
      "Compare the photo with sfgarages.com: Ian Wood's photo galleries of artsy garages and garage-door art in San Francisco, grouped by neighborhood. The photos have no addresses, so a match tells you the neighborhood (and gives the user the photo), then you narrow it down with Street View. Call it without a neighborhood to see the galleries and their sizes; then look through one neighborhood's photos as labelled contact sheets (G1, G2…), page by page. Use it whenever the photo shows a garage door, garage art or a painted garage facade.",
    input_schema: {
      type: 'object',
      properties: {
        neighborhood: { type: 'string', enum: ['mission', 'soma', 'haight-castro', 'north-beach', 'pacific-heights', 'sunset', 'cole-valley', 'here-and-there'], description: 'Which gallery to look through. "here-and-there" is everywhere else in the city.' },
        page: { type: 'number', description: 'Which page of the gallery (24 photos per page), 1 first.' },
      },
    },
  },
  {
    name: 'area_blocks',
    description:
      "Turn an area the user bounds by streets into exact address ranges, from the city's street map, so you never guess house numbers from cross streets (in the Sunset and Richmond, 34th Ave is NOT the 3400 block of Kirkham). Either a whole area: bounds_a [\"34th Ave\", \"36th Ave\"] and bounds_b [\"Kirkham St\", \"Lawton St\"] gives every street inside it (both boundary pairs and the streets crossing in between) with its number range; or one street between two cross streets: street \"Kirkham St\", between [\"34th Ave\", \"36th Ave\"]. Then pass those numbers as number_from/number_to to find_addresses, find_buildings and street_scan, and stay inside them.",
    input_schema: {
      type: 'object',
      properties: {
        bounds_a: { type: 'array', items: { type: 'string' }, description: 'Two parallel boundary streets, e.g. ["34th Ave", "36th Ave"].' },
        bounds_b: { type: 'array', items: { type: 'string' }, description: 'The two boundary streets crossing them, e.g. ["Kirkham St", "Lawton St"].' },
        street: { type: 'string', description: 'Or: one street…' },
        between: { type: 'array', items: { type: 'string' }, description: '…between these two cross streets, e.g. ["34th Ave", "36th Ave"].' },
      },
    },
  },
  {
    name: 'street_scan',
    description:
      "Scan a whole street (or a stretch of it) in Street View for something visible from the sidewalk, before choosing addresses: a building colour (\"green houses and storefronts\"), an awning, a mural, a turret. The app takes a picture of each side of the street every ~30 m and shows them to you as labelled contact sheets (8 pictures per sheet: top row one side, bottom row the other), a few sheets per part. Each picture has a tile id (T12), the side of the street and the address in front of it. Work through the parts: after each, call street_scan again with the next part and the tile ids that show what you're looking for in `hits`; after the last, call it with finish: true. It then lists the matching addresses for close-up checks. Costs no Street View checks (it has its own picture allowance).",
    input_schema: {
      type: 'object',
      properties: {
        street: { type: 'string', description: 'Street name, e.g. "Haight St".' },
        look_for: { type: 'string', description: 'What to look for, in plain words, e.g. "green buildings or storefronts".' },
        number_from: { type: 'number', description: 'Optional: scan only from this address number…' },
        number_to: { type: 'number', description: '…to this one, e.g. 1300–1900 for Upper Haight. Use it for long streets.' },
        part: { type: 'number', description: 'Which part of the sheets to show (1 first).' },
        hits: { type: 'array', items: { type: 'string' }, description: 'Tile ids from the previous part that show what you are looking for, e.g. ["T12", "T15"].' },
        finish: { type: 'boolean', description: 'After the last part: list every hit with its address.' },
      },
      required: ['street', 'look_for'],
    },
  },
  {
    name: 'find_buildings',
    description:
      "Find San Francisco buildings by type and size, from the Assessor's property tax roll (DataSF): each building's use (single-family house, flats, a shop with flats above, apartments, condos, commercial), number of stories and units, and year built. Use it when the user or the photo gives the kind of building, e.g. \"a house on Clement St\" → street Clement, kinds [\"house\"]; \"a three-story building\" → stories_min 3, stories_max 3. It turns a long street into a short list before any Street View. The city has no data on paint colour, so colour is for Street View to judge. Stories are as the Assessor counts them: a house over a garage may be listed one story lower or higher than it looks, so allow ±1 unless you're sure. Condo buildings list each unit's own floor count, so leave stories out when looking for condos.",
    input_schema: {
      type: 'object',
      properties: {
        street: { type: 'string', description: 'Street name, e.g. "Clement" or "24th Ave".' },
        kinds: {
          type: 'array',
          items: { type: 'string', enum: Object.keys(BUILDING_KINDS) },
          description: 'house = single-family dwelling; flats = flats, duplex or small apartment (up to 4 units); shop_with_flats = storefront with flats above; apartments; condo; commercial; industrial; residential = any home.',
        },
        stories_min: { type: 'number' },
        stories_max: { type: 'number' },
        units_min: { type: 'number' },
        units_max: { type: 'number' },
        built_from: { type: 'number', description: 'Earliest year built, e.g. 1900.' },
        built_to: { type: 'number', description: 'Latest year built, e.g. 1925.' },
        block: { type: 'number', description: 'Hundred block on the street, e.g. 400.' },
        number_from: { type: 'number' },
        number_ends: { type: 'string', description: 'Only buildings whose house number ends in these digits, e.g. "1" for 1, 11, 21, 451… Use it when the user says the number ends in a digit.' },
        number_to: { type: 'number' },
        nhood: { type: 'string', description: 'Neighborhood fragment, e.g. "Inner Richmond".' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number', description: 'Default 800, max 5000.' } },
          description: 'Keep only buildings within radius_m of this point, nearest first.',
        },
        limit: { type: 'number', description: 'How many to show you (default 80, max 200). The case page gets all of them.' },
      },
    },
  },
  {
    name: 'find_businesses',
    description:
      "List EVERY San Francisco business of one kind whose storefront name contains a word, from the city's Registered Business Locations (DataSF), e.g. every liquor store (words [\"liquor\"]), laundromat, or deli. Use it when the photo or the user's note points to a type of business rather than one named store (\"this sign is in front of a liquor store\"). Only open registrations inside SF, one entry per address with the names registered there, coordinates and neighborhood. Every result goes onto the user's case page automatically, each with its own Street View link, so you don't need to repeat them all: rank the ones that fit the photo and walk the best in Street View.",
    input_schema: {
      type: 'object',
      properties: {
        words: { type: 'array', items: { type: 'string' }, description: 'Words to find in the business name, e.g. ["liquor"] or ["liquor", "wine & spirits"]. Whole words only, plurals included ("liquor" matches "Liquors", "church" doesn\'t match "Churchill" or a building named after Church St); pass variants separately, e.g. ["deli", "delicatessen"].' },
        nhood: { type: 'string', description: 'Optional neighborhood fragment, e.g. "Mission". Leave out to get the whole city.' },
        street: { type: 'string', description: 'Optional street fragment, e.g. "Mission St".' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number', description: 'Default 2000, max 8000.' } },
          description: 'Optional: keep only places within radius_m metres of this point, nearest first.',
        },
        limit: { type: 'number', description: 'How many to show you in the reply (default 120, max 300). The case page always gets all of them.' },
      },
      required: ['words'],
    },
  },
  {
    name: 'street_trees',
    description:
      "Find San Francisco addresses with a kind of tree in front, from the city's Street Tree List (DataSF): sidewalk and right-of-way trees, each with its species and the address it stands in front of. Use it when the photo shows distinctive trees (palms, a big cypress, a ginkgo, tree ferns) together with a house number, a street or an area: \"118 with two palms\" → kinds [\"palm\"], number 118, min_count 2. It covers street trees only, so front-yard trees are often missing: a hit raises an address, a miss doesn't rule one out. Results go onto the user's case page with Street View links.",
    input_schema: {
      type: 'object',
      properties: {
        kinds: { type: 'array', items: { type: 'string' }, description: 'Tree kinds or species, e.g. ["palm"], ["cypress"], ["Mexican fan palm"], ["Phoenix canariensis"]. Common words (palm, cypress, pine, eucalyptus, redwood, tree fern, bottlebrush, plane tree, olive, cherry, magnolia, ginkgo, ficus) cover their genera.' },
        number: { type: 'string', description: 'House number the trees should stand in front of, e.g. "118".' },
        street: { type: 'string', description: 'Street name or fragment, e.g. "Stillings".' },
        nhood: { type: 'string', description: 'Neighborhood fragment, e.g. "Bernal" or "West of Twin Peaks".' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number', description: 'Default 1500, max 8000.' } },
          description: 'Keep only addresses within radius_m of this point, nearest first.',
        },
        min_count: { type: 'number', description: 'At least this many matching trees at the address (e.g. 2 for "two palms"). Default 1.' },
        include_rows: { type: 'boolean', description: 'Keep addresses with 8 or more matching trees (boulevard medians, parks, school grounds). Off by default, since a house has a tree or two in front.' },
        limit: { type: 'number', description: 'How many to show you (default 60, max 200). The case page gets all of them.' },
      },
      required: ['kinds'],
    },
  },
  {
    name: 'street_sweeping',
    description:
      "Find every San Francisco block whose street-cleaning schedule matches a sweeping sign, from the city's Street Sweeping Schedule dataset (DataSF). Give the day and hours exactly as on the sign, plus the week pattern if shown (e.g. '1st & 3rd'). Narrow with a street name or fragment, or a point and radius. Returns each matching block with its cross-street limits, side of street and coordinates, ready for street_view.",
    input_schema: {
      type: 'object',
      properties: {
        day: { type: 'string', description: 'Day on the sign, e.g. "Tues", "Thursday", "Mon".' },
        from_hour: { type: 'number', description: 'Start hour, 24h clock (9 for 9AM, 12 for noon, 0 for midnight).' },
        to_hour: { type: 'number', description: 'End hour, 24h clock (11 for 11AM, 14 for 2PM).' },
        weeks: { type: 'array', items: { type: 'number' }, description: 'Weeks of the month the sign lists, e.g. [1,3] for "1st & 3rd", [2,4] for "2nd & 4th". Omit if every week or not shown.' },
        street: { type: 'string', description: 'Optional street name or fragment, e.g. "12th Ave" or "Valencia".' },
        near: {
          type: 'object',
          properties: { lat: { type: 'number' }, lng: { type: 'number' }, radius_m: { type: 'number', description: 'Default 1500, max 6000.' } },
          description: 'Optional: keep only blocks within radius_m metres of this point.',
        },
        limit: { type: 'number', description: 'Max blocks to return (default 60, max 150).' },
      },
      required: ['day'],
    },
  },
  {
    name: 'street_view',
    description:
      'Look at Google Street View at a San Francisco address, intersection or "lat,lng". For a building, pass its "lat,lng" from find_addresses as location, its street address as address (e.g. "7 Day St"), and leave headings out: the camera stands on that street in front of that number and faces the building, with a wide frame and a zoomed frame of the upper facade (cornices, brackets, trim). Pass headings (0=N, 90=E, 180=S, 270=W) only for intersections, skyline or views along a street. Use it to confirm or reject a candidate in detail. Each case has a limited number of Street View checks, so pick candidates carefully.',
    input_schema: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'Address, intersection ("24th St & Harrison St") or "lat,lng". "San Francisco, CA" is added if missing.' },
        headings: { type: 'array', items: { type: 'number' }, maxItems: 4, description: 'Compass headings to view, up to 4.' },
        fov: { type: 'number', description: 'Field of view 20–120. Default 90; use 40–60 to zoom on a wall.' },
        pitch: { type: 'number', description: 'Camera pitch -90–90. Default 5; raise for tall buildings.' },
        address: { type: 'string', description: 'The street address of the building, e.g. "7 Day St", whenever location is a lat,lng for one. The camera is then placed on that street, in front of that number.' },
      },
      required: ['location'],
    },
  },
  {
    name: 'street_view_walk',
    description:
      'Walk a stretch of street in Street View in one call: give up to 8 buildings (use the "lat,lng" from find_addresses, nearest first) and get one frame per building, aimed straight at it from the nearest panorama and labelled with its address. Use it to scan a block for the facade in the photo (colour, siding, bay windows, cornice, brackets, stairs) when a source names a block or a point, then confirm the best one with street_view. Counts as 2 Street View checks.',
    input_schema: {
      type: 'object',
      properties: {
        stops: {
          type: 'array',
          maxItems: 8,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Address to show, e.g. "849 Cole St".' },
              location: { type: 'string', description: '"lat,lng" from find_addresses (best), or an address.' },
            },
            required: ['label', 'location'],
          },
        },
        pitch: { type: 'number', description: 'Camera pitch. Default 12, which shows the whole facade of a 2–3 storey building from across the street.' },
        fov: { type: 'number', description: 'Field of view. Default 75.' },
      },
      required: ['stops'],
    },
  },
  {
    name: 'fetch_page',
    description:
      'This app\'s own page reader. Prefer web_fetch for reading pages; use fetch_page for long list pages (utility box lists, stairway lists), passing `find` to get only the passages that mention your terms, for plain http:// sites such as sfmuralarts.com, and as a fallback when web_fetch fails. Some sites block this reader (HTTP 403); use web_fetch for those.',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        find: { type: 'string', description: 'Optional. Comma-separated terms; returns only passages around matches.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'view_image',
    description:
      "Look at an image from the web (a Lens or Vision match, an artist's post image, an archive photo) to compare it visually with the submitted photo. Instagram and Facebook image URLs often expire; use thumbnails from search results when possible.",
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        why: { type: 'string', description: 'What you are checking for.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'crop_photo',
    description:
      'Zoom into part of the submitted photo at full original resolution. Use it to read artist signatures (often lower right of a mural), street signs, house numbers, storefront names and small text. Region is fractions of the image: x,y = top-left corner, w,h = size, all 0–1. Lower-right quarter: x=0.6,y=0.6,w=0.4,h=0.4.',
    input_schema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        w: { type: 'number' },
        h: { type: 'number' },
        why: { type: 'string' },
      },
      required: ['x', 'y', 'w', 'h'],
    },
  },
  {
    name: 'sf_open_data',
    description:
      `Query San Francisco's open data portal (${config.openDataDomain}, Socrata). action "search" finds datasets by keyword (e.g. "addresses", "registered business locations", "landmarks", "public art", "street trees", "street sweeping"). action "query" queries one dataset by id with full-text $q or a SoQL $where, e.g. find a business name from a storefront sign, or the full address for a house number and street.`,
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'query'] },
        q: { type: 'string', description: 'Keywords (search) or full-text search within the dataset (query).' },
        dataset_id: { type: 'string', description: 'For query: the 4x4 id, e.g. "g8m3-pdis".' },
        where: { type: 'string', description: 'For query: optional SoQL $where clause.' },
        select: { type: 'string', description: 'For query: optional $select columns.' },
        limit: { type: 'number', description: 'Rows, max 50. Default 15.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'submit_findings',
    description:
      'Submit your final answer. Call this exactly once, at the end. Every evidence item must have a real URL you saw in a tool result — never invent links. Include evidence that argues against the answer too.',
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['solved', 'likely', 'unsolved'], description: 'solved = location confirmed by Street View or an exact independent source; likely = strong but unconfirmed; unsolved = no confident location.' },
        identification: {
          type: 'object',
          properties: {
            what: { type: 'string', description: 'Short name of what the photo shows, e.g. "“Carnaval” mural by Daniel Galvez".' },
            category: { type: 'string', enum: ['mural', 'sign', 'building', 'sculpture', 'utility_box', 'stairway', 'storefront', 'landmark', 'street_scene', 'historic_photo', 'other'] },
            description: { type: 'string', description: '2–4 sentences on what it is and what makes it identifiable.' },
            artist: { type: 'string' },
            year: { type: 'string' },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          },
          required: ['what', 'category', 'description', 'confidence'],
        },
        location: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            address: { type: 'string' },
            cross_streets: { type: 'string' },
            neighborhood: { type: 'string' },
            lat: { type: 'number' },
            lng: { type: 'number' },
            heading: { type: 'number', description: 'Compass heading that looks at the subject from the street, if known.' },
            notes: { type: 'string', description: 'Which wall/side, how to see it, if it still exists.' },
          },
        },
        candidates: {
          type: 'array',
          maxItems: 40,
          description:
            'Every specific address or spot you considered, one entry each — including the final answer, the ones you ruled out and the ones you could not check. Use exact addresses from find_addresses or street_view. List the best candidates first.',
          items: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Street address or intersection, e.g. "44 Belvedere St".' },
              neighborhood: { type: 'string' },
              lat: { type: 'number' },
              lng: { type: 'number' },
              heading: { type: 'number', description: 'Compass heading from the street that faces the subject, if known.' },
              status: { type: 'string', enum: ['confirmed', 'likely', 'possible', 'ruled_out', 'unchecked'], description: 'ruled_out for anything that doesn\'t fit the user\'s request (e.g. not a school when they asked for schools, a business when they asked for homes, the wrong house number), even if you never looked at it in Street View. unchecked only for places that fit the request but that you couldn\'t look at.' },
              fits: { type: 'string', description: 'Which clues this candidate matches (number, street, neighborhood, style…).' },
              street_view_note: { type: 'string', description: 'What Street View showed, or why it was ruled out. Empty if not checked.' },
            },
            required: ['address', 'status', 'fits'],
          },
        },
        signature: {
          type: 'object',
          properties: {
            found: { type: 'boolean' },
            text: { type: 'string' },
            position: { type: 'string' },
          },
        },
        verification: {
          type: 'object',
          properties: {
            lens: { type: 'string', enum: ['match', 'partial', 'no_match', 'not_run'] },
            street_view: { type: 'string', enum: ['match', 'partial', 'mismatch', 'not_checked', 'unavailable'] },
            summary: { type: 'string', description: 'How the sources agree or disagree, 2–4 sentences.' },
          },
          required: ['lens', 'street_view', 'summary'],
        },
        evidence: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: SOURCE_KINDS },
              title: { type: 'string' },
              url: { type: 'string' },
              detail: { type: 'string', description: 'What this source shows and why it matters (1–2 sentences).' },
              supports: { type: 'string', enum: ['location', 'identity', 'artist', 'context', 'contradicts'] },
              strength: { type: 'string', enum: ['strong', 'moderate', 'weak'] },
              image: { type: 'string', description: 'Optional thumbnail URL from a tool result.' },
            },
            required: ['kind', 'title', 'url', 'detail', 'supports', 'strength'],
          },
        },
        sources_checked: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              source: { type: 'string' },
              result: { type: 'string', enum: ['found', 'nothing', 'skipped'] },
              note: { type: 'string' },
            },
            required: ['source', 'result'],
          },
          description: 'Each SF-specific source and social platform you checked, and what came of it.',
        },
        alternatives: {
          type: 'array',
          items: { type: 'object', properties: { place: { type: 'string' }, why: { type: 'string' } }, required: ['place', 'why'] },
          description: 'Other candidate locations if not solved.',
        },
        next_steps: { type: 'array', items: { type: 'string' }, description: 'Concrete manual checks for the user.' },
        reddit_comment: { type: 'string', description: 'A short, friendly comment the user could post as the answer, with the location and one supporting link. Empty if unsolved.' },
      },
      required: ['status', 'identification', 'verification', 'evidence'],
    },
  },
];

// ---------- handlers ----------

const txt = (text) => ({ type: 'text', text });
const img = (buf) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buf.toString('base64') } });

function withCity(loc) {
  if (/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(loc.trim())) return loc.trim();
  return /san francisco/i.test(loc) ? loc : `${loc}, San Francisco, CA`;
}

export async function geocode(location) {
  const loc = withCity(location);
  const m = loc.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (m) return { lat: Number(m[1]), lng: Number(m[2]), formatted: loc };
  const params = new URLSearchParams({ address: loc, key: config.mapsKey, bounds: '37.70,-122.52|37.83,-122.35' });
  const g = await fetchJson(`https://maps.googleapis.com/maps/api/geocode/json?${params}`);
  if (g.status !== 'OK' || !g.results?.length) throw new Error(`Geocoding found nothing for "${loc}" (${g.status}${g.error_message ? `: ${g.error_message}` : ''})`);
  const r = g.results[0];
  return { lat: r.geometry.location.lat, lng: r.geometry.location.lng, formatted: r.formatted_address };
}

// With a panorama id, Google Maps opens exactly that panorama (the viewpoint is
// only a fallback if the id has gone), so the link shows what the app chose.
export function mapsLinks({ lat, lng, heading, id, pitch }) {
  const vp = `${lat},${lng}`;
  const extra = [
    id && /^[\w-]+$/.test(id) ? `&pano=${encodeURIComponent(id)}` : '',
    heading != null ? `&heading=${Math.round(heading)}` : '',
    pitch != null ? `&pitch=${Math.round(pitch)}` : '',
  ].join('');
  return {
    maps: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(vp)}`,
    streetView: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${vp}${extra}`,
  };
}

// Compass bearing from a to b, 0=N, 90=E.
export function bearing(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return ((Math.round((Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360;
}

const clampFov = (f) => Math.min(120, Math.max(20, Number(f) || 90));
const clampPitch = (p) => Math.min(90, Math.max(-90, Number(p) || 0));

// Google's own Street View only, never a photo someone uploaded.
export async function panoNear(point, radius = 60) {
  return googlePanoNear(`${point.lat},${point.lng}`, radius);
}

async function svImage(panoId, { heading, fov, pitch, size = '480x360' }) {
  const params = new URLSearchParams({
    size, pano: panoId, heading: String(heading), fov: String(clampFov(fov)), pitch: String(clampPitch(pitch)), source: 'outdoor', key: config.mapsKey,
  });
  const res = await fetch(`https://maps.googleapis.com/maps/api/streetview?${params}`, { signal: AbortSignal.timeout(20000) });
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}

const NO_KEY = { content: [txt('Street View is not configured (no GOOGLE_MAPS_API_KEY). Give the user the Google Maps link to check manually and mark street_view as "unavailable".')], summary: 'Street View unavailable (no key)' };
const shortAddr = (s) => String(s).replace(/, San Francisco, CA \d{5}, USA$/, '').replace(/, USA$/, '');

const isCoords = (s) => /^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/.test(String(s || ''));
const addressOf = (...xs) => xs.find((x) => x && !isCoords(x) && houseNumber(x) != null) || null;

async function streetView({ location, address, headings, fov, pitch }) {
  if (!config.mapsKey) return NO_KEY;
  const point = await geocode(location);
  const addr = addressOf(address, location);
  // For a building, the panorama in front of that address on its own street.
  const front = !headings?.length && addr ? await frontView({ address: addr, lat: point.lat, lng: point.lng }) : null;
  const pano = front?.pano || (await panoNear(point));
  if (!pano) {
    return { content: [txt(`No outdoor Street View within 60 m of ${point.formatted}. Geocoded to ${point.lat},${point.lng}.`)], summary: `No Street View at ${point.formatted}` };
  }
  const dist = Math.round(metresBetween(pano, point));
  const aimed = !headings?.length && (dist >= 4 || front?.heading != null);
  const toward = front?.heading ?? bearing(pano, point);
  let plan;
  if (aimed) {
    // Aim at the building: one frame of the whole facade, one zoomed on the upper storey.
    plan = [
      { heading: toward, fov: fov ?? 80, pitch: pitch ?? 10, label: `Facing the building (${toward}°)` },
      { heading: toward, fov: 45, pitch: Math.max(20, (pitch ?? 10) + 12), label: `Zoomed on the upper facade (${toward}°)` },
    ];
  } else {
    const hs = (headings?.length ? headings : [0, 90, 180, 270]).slice(0, 4).map((h) => ((Math.round(h) % 360) + 360) % 360);
    plan = hs.map((h) => ({ heading: h, fov: fov ?? 90, pitch: pitch ?? 5, label: `Heading ${h}°` }));
  }
  const content = [
    txt(`Geocoded "${location}" → ${point.formatted} (${point.lat.toFixed(6)}, ${point.lng.toFixed(6)}). Nearest panorama ${dist} m away at ${pano.lat.toFixed(6)}, ${pano.lng.toFixed(6)}, captured ${pano.date || 'unknown date'}; the building is at heading ${toward}° from it. Street View link facing it: ${mapsLinks({ ...pano, heading: toward }).streetView}${front ? ` (panorama chosen in front of ${addr} on its own street: ${front.method})` : ''}`),
  ];
  const shots = [];
  for (const p of plan) {
    const buf = await svImage(pano.id, p);
    if (!buf) continue;
    content.push(txt(`${p.label}:`), img(buf));
    shots.push({ heading: p.heading, fov: p.fov, pitch: p.pitch });
  }
  const title = addr ? addr.replace(/, San Francisco.*$/i, '') : /^-?\d/.test(location.trim()) && point.formatted === withCity(location) ? location : point.formatted;
  return {
    content,
    summary: `Street View at ${shortAddr(title)} (${aimed ? `aimed at ${toward}°` : `${plan.map((p) => p.heading).join('°, ')}°`})`,
    ui: {
      kind: 'street_view',
      title,
      lat: pano.lat,
      lng: pano.lng,
      target: { lat: point.lat, lng: point.lng },
      pano: pano.id,
      date: pano.date,
      shots,
      links: mapsLinks({ ...pano, heading: shots[0]?.heading ?? toward }),
    },
  };
}

// One aimed frame per building along a block. Each frame is its own image with
// a text label, which reads more reliably than a stitched contact sheet.
async function streetViewWalk({ stops = [], fov = 75, pitch = 12 }) {
  if (!config.mapsKey) return NO_KEY;
  const list = stops.filter((s) => s?.location).slice(0, 8);
  if (!list.length) return { content: [txt('Give at least one stop with a location.')], summary: 'Street View walk: no stops' };
  const content = [];
  const frames = [];
  const lines = [];
  for (const [i, s] of list.entries()) {
    const label = s.label || s.location;
    try {
      const point = await geocode(s.location);
      const addr = addressOf(s.label, s.location);
      const front = addr ? await frontView({ address: addr, lat: point.lat, lng: point.lng }) : null;
      const pano = front?.pano || (await panoNear(point, 50));
      if (!pano) {
        lines.push(`${i + 1}. ${label}: no Street View within 50 m`);
        continue;
      }
      const heading = front?.heading ?? bearing(pano, point);
      const buf = await svImage(pano.id, { heading, fov, pitch, size: '512x384' });
      if (!buf) {
        lines.push(`${i + 1}. ${label}: image failed`);
        continue;
      }
      const links = mapsLinks({ ...pano, heading });
      content.push(txt(`Frame ${i + 1}: ${label} (heading ${heading}°, imagery ${pano.date || 'undated'}, ${links.streetView})`), img(buf));
      frames.push({ kind: 'street_view', title: label, lat: pano.lat, lng: pano.lng, pano: pano.id, target: { lat: point.lat, lng: point.lng }, date: pano.date, shots: [{ heading, fov, pitch }], links });
      lines.push(`${i + 1}. ${label}: frame ${i + 1}`);
    } catch (e) {
      lines.push(`${i + 1}. ${label}: ${e.message}`);
    }
  }
  content.unshift(txt(`Street View walk, ${frames.length} of ${list.length} buildings, each frame aimed straight at the building:\n${lines.join('\n')}\nCompare each frame with the photo. To confirm the best one in detail, call street_view with its lat,lng.`));
  return {
    content,
    summary: `Walked ${frames.length} buildings in Street View${frames.length ? `: ${frames.map((f) => f.title).slice(0, 4).join(', ')}${frames.length > 4 ? '…' : ''}` : ''}`,
    ui: { kind: 'street_view_walk', frames },
  };
}

async function fetchPage({ url, find }) {
  const res = await safeFetch(url, { headers: { Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5' } });
  const finalUrl = res.finalUrl || url;
  const type = res.headers.get('content-type') || '';
  if (!res.ok) {
    const blocked = [401, 403, 429].includes(res.status);
    return {
      content: [txt(`HTTP ${res.status} from ${finalUrl}.${blocked ? ' This site blocks this app\'s reader. Read the same URL with web_fetch instead.' : ''}`)],
      summary: `HTTP ${res.status} ${new URL(finalUrl).hostname}${blocked ? ' (will retry with web_fetch)' : ''}`,
    };
  }
  const raw = await res.text();
  let title = '';
  let text = raw;
  let links = [];
  let images = [];
  if (type.includes('html') || /^\s*</.test(raw)) {
    const $ = cheerio.load(raw);
    title = $('title').first().text().trim();
    const ogDesc = $('meta[property="og:description"], meta[name="description"]').attr('content') || '';
    $('script, style, noscript, svg, iframe, form').remove();
    $('a[href]').each((_, a) => {
      const href = $(a).attr('href');
      const label = $(a).text().replace(/\s+/g, ' ').trim();
      if (!href || href.startsWith('#') || href.startsWith('javascript:') || !label) return;
      try { links.push(`${label.slice(0, 80)} → ${new URL(href, finalUrl)}`); } catch { /* bad href */ }
    });
    $('img').each((_, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src');
      if (!src || src.startsWith('data:')) return;
      try { images.push(`${($(el).attr('alt') || '').slice(0, 80)} → ${new URL(src, finalUrl)}`); } catch { /* bad src */ }
    });
    $('br').replaceWith('\n');
    $('p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article').each((_, el) => { $(el).append('\n'); });
    text = (ogDesc ? `${ogDesc}\n\n` : '') + $('body').text();
  }
  text = text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

  let bodyOut;
  if (find) {
    const terms = find.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const lower = text.toLowerCase();
    const hits = [];
    for (const t of terms) {
      let i = lower.indexOf(t);
      let n = 0;
      while (i !== -1 && n < 8) {
        hits.push([Math.max(0, i - 350), Math.min(text.length, i + t.length + 350)]);
        i = lower.indexOf(t, i + t.length);
        n++;
      }
    }
    hits.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const h of hits) {
      const last = merged[merged.length - 1];
      if (last && h[0] <= last[1]) last[1] = Math.max(last[1], h[1]);
      else merged.push([...h]);
    }
    bodyOut = merged.length
      ? merged.slice(0, 20).map(([s, e]) => `…${text.slice(s, e)}…`).join('\n---\n')
      : `None of [${terms.join(', ')}] appear in the page text (${text.length} chars). Page starts:\n${text.slice(0, 1500)}`;
    const linkHits = links.filter((l) => terms.some((t) => l.toLowerCase().includes(t)));
    links = linkHits.length ? linkHits : links.slice(0, 20);
  } else {
    bodyOut = text.length > 8000 ? `${text.slice(0, 8000)}\n…[truncated, ${text.length} chars total — use find to search the rest]` : text;
  }
  const out = [
    `URL: ${finalUrl}`,
    title && `Title: ${title}`,
    `\n${bodyOut}`,
    links.length && `\nLinks (${Math.min(links.length, 80)} of ${links.length}):\n${links.slice(0, 80).join('\n')}`,
    images.length && `\nImages (${Math.min(images.length, 30)} of ${images.length}):\n${images.slice(0, 30).join('\n')}`,
  ].filter(Boolean).join('\n');
  return { content: [txt(out)], summary: `Read ${new URL(finalUrl).hostname}${find ? ` (find: ${find})` : ''}` };
}

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
};

// Archive sites often block plain readers and serve photos from a "display"
// page rather than a bare file, so: retry once like a browser (with the site as
// referrer), and if the URL is a web page, follow its main image.
async function loadImage(url, depth = 0) {
  const host = new URL(url).hostname;
  let res = await safeFetch(url, { headers: { Accept: 'image/*,text/html;q=0.5' } });
  if ([401, 403, 429].includes(res.status)) {
    res = await safeFetch(url, { headers: { ...BROWSER_HEADERS, Referer: `${new URL(url).origin}/` } });
  }
  if (!res.ok) return { status: res.status, host };
  const type = res.headers.get('content-type') || '';
  if (type.startsWith('image/')) return { buf: Buffer.from(await res.arrayBuffer()), url: res.finalUrl || url, host };
  if (type.includes('html') && depth === 0) {
    const $ = cheerio.load(await res.text());
    const src = $('meta[property="og:image"]').attr('content') || $('meta[name="twitter:image"]').attr('content') ||
      $('img').toArray().map((el) => $(el).attr('src')).find((s) => s && /\.(jpe?g|png|webp)(\?|$)/i.test(s) && !/logo|icon|sprite/i.test(s));
    if (src) return loadImage(new URL(src, res.finalUrl || url).toString(), 1);
    return { status: 'no image on that page', host };
  }
  return { status: `not an image (${type || 'unknown type'})`, host };
}

async function viewImage({ url }) {
  const r = await loadImage(url);
  if (!r.buf) {
    const blocked = typeof r.status === 'number' && [401, 403, 429].includes(r.status);
    return {
      content: [txt(`Couldn't load that image (${typeof r.status === 'number' ? `HTTP ${r.status}` : r.status}). ${blocked ? `${r.host} blocks this app from downloading images.` : ''} This is not an error in the investigation: don't retry it; rely on the page's text (web_fetch), thumbnails from search results, and Street View instead, and list the image link in next_steps so the user can open it.`)],
      summary: blocked ? `Couldn't open the image on ${r.host} (the site blocks downloads), carrying on` : `Couldn't open that image (${r.status}), carrying on`,
      soft: true,
    };
  }
  const buf = await normalizeForModel(r.buf, 768);
  return { content: [txt(`Image from ${r.url}:`), img(buf)], summary: `Viewed image from ${r.host}` };
}

async function sfOpenData({ action, q, dataset_id, where, select, limit = 15 }) {
  const headers = config.socrataToken ? { 'X-App-Token': config.socrataToken } : {};
  const domain = config.openDataDomain;
  if (action === 'search') {
    const params = new URLSearchParams({ domains: domain, search_context: domain, q: q || '', limit: '10', only: 'dataset' });
    const body = await fetchJson(`https://api.us.socrata.com/api/catalog/v1?${params}`, { headers });
    const rows = (body.results || []).map((r) => `${r.resource.id} — ${r.resource.name}: ${(r.resource.description || '').replace(/\s+/g, ' ').slice(0, 200)}\n  columns: ${(r.resource.columns_field_name || []).slice(0, 25).join(', ')}`);
    return { content: [txt(rows.length ? rows.join('\n') : `No datasets matched "${q}".`)], summary: `Searched DataSF for "${q}"` };
  }
  if (!dataset_id || !/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(dataset_id)) {
    return { content: [txt('query needs a dataset_id like "g8m3-pdis". Use action "search" first.')], summary: 'DataSF: missing dataset id' };
  }
  const params = new URLSearchParams({ $limit: String(Math.min(50, Math.max(1, limit))) });
  if (q) params.set('$q', q);
  if (where) params.set('$where', where);
  if (select) params.set('$select', select);
  let rows;
  try {
    rows = await fetchJson(`https://${domain}/resource/${dataset_id}.json?${params}`, { headers });
  } catch (err) {
    // A guessed column name: hand back the real ones so the next query works, instead of failing.
    // A query DataSF refuses (a guessed column, a SoQL function it doesn't take, HTTP 428 and the
    // like): hand back the real column names and what was refused, so the next query works.
    const status = Number(/^HTTP (\d{3})/.exec(String(err.message))?.[1]);
    if (!(status >= 400 && status < 500)) throw err;
    const bad = /no-such-column; No such column: ([\w:@-]+)/.exec(String(err.message));
    const view = await fetchJson(`https://${domain}/api/views/${dataset_id}.json`, { headers }).catch(() => null);
    const cols = (view?.columns || []).map((c) => c.fieldName).filter((c) => c && !c.startsWith(':'));
    const tree = dataset_id === 'tkzw-k3nq' ? ' For street trees, use the street_trees tool instead: it already knows this dataset, including trees filed under the cross street at a corner.' : '';
    return {
      content: [txt(`DataSF refused this query (HTTP ${status}${bad ? `: no column "${bad[1]}"` : String(err.message).replace(/^HTTP \d{3}:?\s*/, '') ? `: ${String(err.message).replace(/^HTTP \d{3}:?\s*/, '').slice(0, 200)}` : ''}). Query sent: ${[q && `$q=${q}`, where && `$where=${where}`, select && `$select=${select}`].filter(Boolean).join(' ; ') || '(none)'}. Dataset ${dataset_id} columns: ${cols.join(', ') || '(unknown; use action "search" to see them)'}. Use only those columns and plain SoQL (upper(col) like '%X%', =, AND/OR); fix the query and try again.${tree}`)],
      summary: bad ? `DataSF ${dataset_id}: no column "${bad[1]}", gave the agent the real column names` : `DataSF ${dataset_id}: query refused (HTTP ${status}), gave the agent the columns to retry`,
    };
  }
  const json = JSON.stringify(rows, null, 1);
  return {
    content: [txt(`${rows.length} rows from https://${domain}/resource/${dataset_id}.json?${params}\n${json.length > 12000 ? `${json.slice(0, 12000)}…[truncated]` : json}`)],
    summary: `Queried DataSF ${dataset_id}${q ? ` for "${q}"` : ''} → ${rows.length} rows`,
  };
}

// ---------- every business of one kind ----------

async function findBusinessesTool(input) {
  const { list, terms, source } = await findBusinesses({ ...input, words: input.words || (input.word ? [input.word] : []), metresBetween });
  const max = Math.min(300, Math.max(1, Number(input.limit) || 120));
  const shown = list.slice(0, max);
  const filters = [input.nhood && `neighborhood ${input.nhood}`, input.street && `street ${input.street}`, input.near && `within ${input.near.radius_m || 2000} m of ${input.near.lat},${input.near.lng}`].filter(Boolean);
  const what = terms.map((t) => `"${t.toLowerCase()}"`).join(' or ');
  const counts = {};
  for (const b of list) counts[b.nhood || 'unknown'] = (counts[b.nhood || 'unknown'] || 0) + 1;
  const byHood = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ');
  const lines = shown.map((b, i) => `${i + 1}. ${b.address} — ${b.name || '?'}${b.nhood ? ` — ${b.nhood}` : ''}${b.lat != null ? ` — ${b.lat.toFixed(6)},${b.lng.toFixed(6)}` : ''}${b.dist != null ? ` — ${b.dist} m away` : ''}`);
  const head = `${list.length} open SF business location${list.length === 1 ? '' : 's'} with ${what} in the name${filters.length ? ` (${filters.join(', ')})` : ''}. Source: ${source}\nBy neighborhood: ${byHood || 'none'}`;
  const tail = list.length > shown.length ? `\n…and ${list.length - shown.length} more (all of them are on the user's case page).` : '';
  const advice = list.length
    ? `\nAll ${list.length} are added to the user's case page with Street View links. Next: rank these by how well the street and storefront fit the photo (commercial corridor vs. corner store, building era, hills, sign style) and submit the best as candidates, most likely first, with the store name in the address, e.g. "1800 19th Ave (Nineteenth Avenue Liquors)". Use these coordinates. The registry lists registrations, so a few may have closed or changed names.`
    : '\nNothing matched. Try a shorter word or another spelling.';
  return {
    content: [txt(`${head}\n${lines.join('\n')}${tail}${advice}`)],
    summary: `Found ${list.length} SF business${list.length === 1 ? '' : 'es'} with ${what} in the name${filters.length ? ` (${filters.join(', ')})` : ''}`,
    ui: {
      kind: 'addresses',
      source: 'business',
      query: terms.join(', ').toLowerCase(),
      count: list.length,
      addresses: list.map((b) => ({ address: b.address, name: b.name || null, lat: b.lat, lng: b.lng, nhood: b.nhood, source: 'business' })),
    },
  };
}

// ---------- Google Places photos of a place Lens pointed to ----------

async function placePhotosTool(input, ctx, state = { next: 1, byId: new Map() }) {
  if (!config.mapsKey) return NO_KEY;
  const query = String(input.query || '').trim();
  if (!query) throw new Error('Give the place to look up, e.g. "Balboa Skatepark, 2096 San Jose Ave".');
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': config.mapsKey,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.location,places.photos,places.googleMapsUri',
    },
    body: JSON.stringify({ textQuery: /san francisco/i.test(query) ? query : `${query}, San Francisco, CA`, maxResultCount: 3, locationBias: { circle: { center: { latitude: 37.7749, longitude: -122.4194 }, radius: 20000 } } }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 403) throw new Error('Google refused the Places lookup: Places API (New) is not enabled for this key, or the key is restricted. The user can enable it in Google Cloud Console.');
    throw new Error(`Google Places answered HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const places = (await res.json()).places || [];
  const place = places.find((p) => p.location && p.location.latitude > 37.70 && p.location.latitude < 37.84 && p.location.longitude > -122.52 && p.location.longitude < -122.35);
  if (!place) return { content: [txt(`Google Places found no place in San Francisco for "${query}".`)], summary: `Place photos: nothing in SF for "${query}"` };
  const name = place.displayName?.text || query;
  const photos = (place.photos || []).slice(0, 10);
  const tiles = await Promise.all(photos.map(async (p, i) => {
    const img = await fetch(`https://places.googleapis.com/v1/${p.name}/media?maxWidthPx=480&key=${encodeURIComponent(config.mapsKey)}`, { signal: AbortSignal.timeout(20000) })
      .then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? Buffer.from(b) : null)).catch(() => null);
    const credit = (p.authorAttributions || []).map((a) => a.displayName).filter(Boolean).join(', ');
    return { id: `P${state.next + i}`, img, credit, photoName: p.name, link: p.googleMapsUri || (p.authorAttributions || [])[0]?.uri || null };
  }));
  state.next += tiles.length;
  const lat = place.location.latitude;
  const lng = place.location.longitude;
  for (const t of tiles) state.byId.set(t.id, { ...t, img: null, place: name, address: place.formattedAddress || '', lat, lng, mapsUri: place.googleMapsUri || null });
  const content = [txt(`Google Places: ${name}, ${place.formattedAddress || ''} — ${lat.toFixed(6)},${lng.toFixed(6)}${place.googleMapsUri ? ` — ${place.googleMapsUri}` : ''}\n${tiles.length ? `${tiles.length} photo${tiles.length === 1 ? '' : 's'} (Google picks which; owner and visitor photos):\n${tiles.map((t) => `${t.id}: photo by ${t.credit || 'unknown'}${t.img ? '' : ' (failed to load)'}`).join('\n')}` : 'Google has no photos for this place.'}`)];
  // The sheets go to the agent only; the case page shows just the photos it marks as matches.
  for (let k = 0; k < tiles.length; k += 12) content.push(img(await garageSheet(tiles.slice(k, k + 12))));
  if (tiles.length) content.push(txt('Compare each photo with the user\'s photo. For every photo that shows the same thing (not just the same kind of place), call place_photo_match with its label, "likely" or "possible", and what matches: only marked photos are shown to the user. If one matches, this place is the location: submit it with these coordinates and credit the photo (e.g. "Google Maps photo P3 by …").'));
  return {
    content,
    summary: `Place photos: ${name} (${tiles.filter((t) => t.img).length} Google Maps photo${tiles.length === 1 ? '' : 's'} compared)`,
  };
}

async function placePhotoMatchTool(input, ctx, state) {
  let id = String(input.photo || '').trim().toUpperCase();
  if (/^\d+$/.test(id)) id = `P${id}`;
  const t = state.byId.get(id);
  if (!t) return { content: [txt(`No photo "${input.photo}" in this case. Use a label from place_photos or page_photos (${[...state.byId.keys()].join(', ') || 'none yet'}).`)], summary: `Photo match: unknown ${input.photo}` };
  const verdict = input.verdict === 'likely' ? 'likely' : 'possible';
  const why = String(input.why || '').trim().slice(0, 300);
  const fromPage = t.kind === 'page';
  const buf = fromPage
    ? (await loadImage(t.url).catch(() => ({}))).buf || null
    : await fetch(`https://places.googleapis.com/v1/${t.photoName}/media?maxWidthPx=1600&key=${encodeURIComponent(config.mapsKey)}`, { signal: AbortSignal.timeout(30000) })
      .then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? Buffer.from(b) : null)).catch(() => null);
  const src = buf ? await saveForPage(ctx.jobId, `photomatch-${id}`, await normalizeForModel(buf, 1600).catch(() => buf)).catch(() => null) : null;
  const sourceLabel = fromPage ? t.credit : 'Google Maps';
  const caption = `${id} ${fromPage ? `from ${t.credit}` : `by ${t.credit || 'a Google Maps user'}`}: ${verdict} match${why ? ` (${why})` : ''}`;
  return {
    content: [txt(`Marked ${id} (${t.place}) as a ${verdict} match${src ? '; the user will see it full size' : ', but the full-size photo failed to load; the user gets the link'}.${fromPage ? ' Now find where this work is (its caption, the page text, a search) and confirm it in Street View.' : ''}`)],
    summary: `${fromPage ? `Photo ${id} from ${t.credit}` : `Google Maps photo ${id} of ${t.place}`}: ${verdict} match`,
    ui: {
      kind: 'place_match',
      match: { id, verdict, why, credit: fromPage ? (t.caption || null) : t.credit, link: t.link, place: t.place, address: t.address, lat: t.lat, lng: t.lng, mapsUri: t.mapsUri, src, source: fromPage ? 'page' : 'maps', sourceLabel },
    },
  };
}

// ---------- photos on a web page (artist sites, articles, archives) ----------

const SKIP_IMG = /logo|icon|sprite|avatar|badge|emoji|pixel|spinner|placeholder|blank|loader|banner-ad|\/ads?\/|gravatar|facebook\.com\/tr|doubleclick/i;
function biggestFromSrcset(srcset = '') {
  let best = null;
  for (const part of String(srcset).split(',')) {
    const [u, d] = part.trim().split(/\s+/);
    const w = parseInt(d, 10) || (d && d.endsWith('x') ? parseFloat(d) * 1000 : 1);
    if (u && (!best || w > best.w)) best = { u, w };
  }
  return best?.u || null;
}
function pageImages(html, base) {
  const $ = cheerio.load(html);
  const out = [];
  const seen = new Set();
  const add = (src, caption) => {
    if (!src || src.startsWith('data:')) return;
    let u;
    try { u = new URL(src, base).toString(); } catch { return; }
    if (!/^https?:/.test(u) || /\.(svg|gif)(\?|$)/i.test(u) || SKIP_IMG.test(u)) return;
    const key = u.replace(/[?#].*$/, '').replace(/-\d+x\d+(?=\.\w+$)/, '').replace(/_(?:thumb|small|medium)(?=\.\w+$)/i, '').toLowerCase();
    const cap = String(caption || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (seen.has(key)) {
      const prev = out.find((o) => o.key === key);
      if (prev && !prev.caption && cap) prev.caption = cap; // same photo again, now with its caption
      return;
    }
    seen.add(key);
    out.push({ url: u, caption: cap, key });
  };
  add($('meta[property="og:image"]').attr('content'), $('meta[property="og:title"]').attr('content'));
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href') || '';
    if (/\.(jpe?g|png|webp)(\?|$)/i.test(href)) add(href, $(a).attr('title') || $(a).find('img').attr('alt') || $(a).text());
  });
  $('img, source').each((_, el) => {
    const e = $(el);
    const w = parseInt(e.attr('width'), 10);
    if (w && w < 150) return;
    if (/\.(jpe?g|png|webp)(\?|$)/i.test(e.closest('a').attr('href') || '')) return; // a thumbnail linking to its full photo, added above
    const src = biggestFromSrcset(e.attr('srcset') || e.attr('data-srcset')) || e.attr('data-src') || e.attr('data-lazy-src') || e.attr('data-original') || e.attr('src');
    const fig = e.closest('figure').find('figcaption').first().text();
    add(src, fig || e.attr('alt') || e.attr('title'));
  });
  return { images: out, title: $('title').first().text().trim().slice(0, 120) };
}

async function pagePhotosTool(input, ctx, state) {
  let url;
  try { url = new URL(String(input.url || '').trim()).toString(); } catch { throw new Error('Give the page\'s full URL, e.g. https://example.com/murals'); }
  const host = new URL(url).hostname.replace(/^www\./, '');
  if (/(^|\.)(instagram\.com|facebook\.com|threads\.net)$/.test(host)) {
    return {
      content: [txt(`${host} needs a login, so its photos can't be read here. Look for the same work on the artist's own website, in news articles or mural archives, and call page_photos on those. In next_steps, ask the user to paste links to specific posts or screenshots of the account if they want them checked.`)],
      summary: `Skipped ${host}: it needs a login`,
      soft: true,
    };
  }
  state.pages ||= new Map();
  let entry = state.pages.get(url);
  if (!entry) {
    let res = await safeFetch(url, { headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' } });
    if ([401, 403, 429].includes(res.status)) res = await safeFetch(url, { headers: { ...BROWSER_HEADERS, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' } });
    if (!res.ok) {
      return { content: [txt(`HTTP ${res.status} from ${url}: the page couldn't be opened. Try another page that shows the same work.`)], summary: `Couldn't open ${host} (HTTP ${res.status}), carrying on`, soft: true };
    }
    const { images, title } = pageImages(await res.text(), res.finalUrl || url);
    entry = { images, title: title || host, tags: new Map() };
    state.pages.set(url, entry);
  }
  if (!entry.images.length) return { content: [txt(`No photos found on ${url}. Its pictures may load with JavaScript; try the artist's other pages or an article about the work.`)], summary: `No photos on ${host}` };
  const per = 24;
  const pages = Math.ceil(entry.images.length / per);
  const page = Math.min(pages, Math.max(1, Math.round(Number(input.page) || 1)));
  const slice = entry.images.slice((page - 1) * per, page * per);
  const sharp = (await import('sharp')).default;
  const tiles = [];
  for (let k = 0; k < slice.length; k += 6) {
    tiles.push(...(await Promise.all(slice.slice(k, k + 6).map(async (im) => {
      const r = await loadImage(im.url).catch(() => ({}));
      if (!r.buf || r.buf.length < 6000) return null;
      const meta = await sharp(r.buf).metadata().catch(() => null);
      if (!meta || (meta.width || 0) < 200 || (meta.height || 0) < 150) return null; // icons and thumbnails of thumbnails
      let tag = entry.tags.get(im.url);
      if (!tag) {
        tag = `W${state.nextW || 1}`;
        state.nextW = (state.nextW || 1) + 1;
        entry.tags.set(im.url, tag);
      }
      state.byId.set(tag, { id: tag, kind: 'page', url: r.url || im.url, pageUrl: url, caption: im.caption, credit: host, place: entry.title, address: '', lat: null, lng: null, mapsUri: null, link: url });
      return { id: tag, img: r.buf, caption: im.caption, url: im.url };
    }))));
  }
  const shown = tiles.filter(Boolean);
  const content = [txt(`${entry.title} (${url}): ${entry.images.length} photo${entry.images.length === 1 ? '' : 's'} found; page ${page} of ${pages} shows ${shown.length} (tiny images and icons skipped).\n${shown.map((t) => `${t.id}: ${t.caption || '(no caption)'} — ${t.url}`).join('\n')}`)];
  for (let k = 0; k < shown.length; k += 12) content.push(img(await garageSheet(shown.slice(k, k + 12))));
  content.push(txt(`Compare each photo with the user's photo (same wall, same painted shapes and colours, same signature placement; not just the same artist's style). For each match, call place_photo_match with its label, then find where it is from its caption, the page text (fetch_page with find) or a follow-up search, and confirm in Street View.${page < pages ? ` For more photos from this page, call page_photos with page ${page + 1}.` : ''}`));
  return { content, summary: `Photos on ${host}: compared ${shown.length} of ${entry.images.length}${pages > 1 ? ` (page ${page} of ${pages})` : ''}` };
}

// ---------- mural archives: FindMASA and Street Art Cities ----------

async function muralArchivesTool(input, ctx, state) {
  const site = ['findmasa', 'streetartcities'].includes(input.site) ? input.site : 'both';
  const artist = String(input.artist || '').replace(/^@/, '').replace(/sf$/i, (m) => m).trim();
  const notes = [];
  let works = [];
  let pagesInfo = '';
  if (artist) {
    // A handle like "camer1sf" is often listed as "Camer1": try both.
    const names = [...new Set([artist, artist.replace(/(sf|_sf|\.sf)$/i, '')])].filter(Boolean);
    if (site !== 'streetartcities') {
      let r = { artist: null, works: [] };
      for (const n of names) { r = await masaArtist(n).catch((e) => ({ artist: null, works: [], error: e.message })); if (r.artist) break; }
      notes.push(r.artist ? `FindMASA: ${r.artist.name} (${r.artist.url}), ${r.works.length} SF mural${r.works.length === 1 ? '' : 's'}${r.outside ? `, ${r.outside} elsewhere left out` : ''}` : `FindMASA: no SF artist matching "${artist}"${r.error ? ` (${r.error})` : ''}`);
      works.push(...r.works);
    }
    if (site !== 'findmasa') {
      let r = { artist: null, works: [] };
      for (const n of names) { r = await sacArtist(n).catch(() => ({ artist: null, works: [] })); if (r.works.length) break; }
      notes.push(r.works.length ? `Street Art Cities: ${r.artist.url}, ${r.works.length} SF artwork${r.works.length === 1 ? '' : 's'}${r.outside ? `, ${r.outside} elsewhere left out` : ''}` : `Street Art Cities: no SF artworks found for "${artist}" (artist pages are at streetartcities.com/artists/<name>)`);
      works.push(...r.works);
    }
  } else {
    if (site !== 'streetartcities') {
      const n = Math.max(1, Math.round(Number(input.page) || 1));
      const r = await masaCityPage(n);
      notes.push(`FindMASA SF list page ${n} of ${r.pages}${r.total ? ` (${r.total} murals in all)` : ''}: ${r.works.length} murals`);
      if (n < r.pages) pagesInfo = ` For older FindMASA murals, call mural_archives with page ${n + 1}.`;
      works.push(...r.works);
    }
    if (site !== 'findmasa' && !(Number(input.page) > 1)) {
      const r = await sacRecent().catch(() => ({ works: [] }));
      notes.push(`Street Art Cities recent SF additions: ${r.works.length}`);
      works.push(...r.works);
    }
  }
  // The same mural in both archives: keep one (the one with a photo).
  const seen = new Map();
  for (const w of works) {
    const key = w.lat != null ? `${w.lat.toFixed(4)},${w.lng.toFixed(4)}|${norm2(w.artist)}` : `${w.url}`;
    if (!seen.has(key) || (!seen.get(key).photo && w.photo)) seen.set(key, w);
  }
  works = [...seen.values()];
  if (input.near && Number.isFinite(input.near.lat) && Number.isFinite(input.near.lng)) {
    const rad = Math.min(5000, Math.max(50, Number(input.near.radius_m) || 1000));
    works = works.filter((w) => w.lat != null).map((w) => ({ ...w, dist: Math.round(metresBetween(input.near, w)) })).filter((w) => w.dist <= rad).sort((a, b) => a.dist - b.dist);
  }
  if (!works.length) return { content: [txt(`${notes.join('\n')}\nNo murals to show.`)], summary: `Mural archives: nothing${artist ? ` for ${artist}` : ''}` };

  // Photos, 24 per page when browsing one artist.
  const per = 24;
  const pages = artist ? Math.ceil(works.length / per) : 1;
  const pg = artist ? Math.min(pages, Math.max(1, Math.round(Number(input.page) || 1))) : 1;
  const slice = artist ? works.slice((pg - 1) * per, pg * per) : works.slice(0, 48);
  state.archiveTags ||= new Map();
  const tagged = slice.map((w) => {
    const k = w.url || w.photo;
    let tag = state.archiveTags.get(k);
    if (!tag) { tag = `M${(state.nextM || 1)}`; state.nextM = (state.nextM || 1) + 1; state.archiveTags.set(k, tag); }
    state.byId.set(tag, { id: tag, kind: 'page', url: w.photo, pageUrl: w.url, caption: [w.title, w.artist && `by ${w.artist}`, w.address].filter(Boolean).join(', '), credit: w.source, place: [w.title || 'Mural', w.address].filter(Boolean).join(', '), address: w.address || '', lat: w.lat, lng: w.lng, mapsUri: null, link: w.url });
    return { ...w, tag };
  });
  const line = (w) => `${w.tag}. ${w.title ? `"${w.title}" ` : ''}by ${w.artist || '?'} — ${w.address || 'no address'}${w.neighborhood ? ` (${w.neighborhood})` : ''}${w.lat != null ? ` — ${w.lat.toFixed(6)},${w.lng.toFixed(6)}` : ''}${w.dist != null ? ` — ${w.dist} m away` : ''} — ${w.source}: ${w.url}`;
  const content = [txt(`${notes.join('\n')}\n${tagged.map(line).join('\n')}`)];
  const tiles = [];
  for (let k = 0; k < tagged.length; k += 6) {
    tiles.push(...(await Promise.all(tagged.slice(k, k + 6).map(async (w) => ({ id: w.tag, img: w.photo ? (await loadImage(w.photo.includes('imagekit.io') ? `${w.photo}?tr=w-600` : w.photo).catch(() => ({}))).buf || null : null })))));
  }
  for (let k = 0; k < tiles.length; k += 12) content.push(img(await garageSheet(tiles.slice(k, k + 12))));
  content.push(txt(`Compare each photo with the user's photo (same wall and painted shapes, not just the artist's style). For a match, call place_photo_match with its label, then confirm its address in Street View.${artist && pg < pages ? ` For more of this artist's murals, call mural_archives with artist "${artist}" and page ${pg + 1}.` : ''}${pagesInfo}`));
  return {
    content,
    summary: `Mural archives${artist ? ` for ${artist}` : ''}: ${works.length} SF mural${works.length === 1 ? '' : 's'} (${notes.map((n) => n.split(':')[0]).join(', ')})`,
    ui: {
      kind: 'addresses',
      source: 'murals',
      count: works.length,
      addresses: works.filter((w) => w.address).slice(0, 300).map((w) => ({ address: w.address, name: `${w.title ? `"${w.title}" ` : ''}${w.artist ? `by ${w.artist}` : 'mural'}, ${w.source}`, lat: w.lat, lng: w.lng, nhood: w.neighborhood || null, source: 'murals' })),
    },
  };
}
const norm2 = (s = '') => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------- places the user solved before ----------

async function solvedCasesTool(input, ctx = {}) {
  const { cases } = await listSolved();
  let list = cases.filter((c) => c.answer && c.id !== ctx.jobId && (c.answer.address || c.answer.name));
  if (!list.length) return { content: [txt('No solved cases yet: the user hasn\'t marked any earlier answers. Carry on with the other sources.')], summary: 'Solved cases: none yet' };
  const words = (input.words || []).map((w) => String(w).toLowerCase().trim()).filter((w) => w.length > 1);
  const textOf = (c) => [c.what, c.description, c.title, c.instructions, c.note, c.answer?.name, c.answer?.address, c.answer?.neighborhood, c.category].filter(Boolean).join(' ').toLowerCase();
  if (words.length) {
    list = list.map((c) => ({ ...c, score: words.filter((w) => textOf(c).includes(w)).length })).filter((c) => c.score > 0).sort((a, b) => b.score - a.score);
  }
  if (input.near && Number.isFinite(input.near.lat) && Number.isFinite(input.near.lng)) {
    const rad = Math.min(8000, Math.max(100, Number(input.near.radius_m) || 1500));
    list = list.filter((c) => Number.isFinite(c.answer.lat)).map((c) => ({ ...c, dist: Math.round(metresBetween(input.near, c.answer)) })).filter((c) => c.dist <= rad).sort((a, b) => a.dist - b.dist);
  }
  list = list.map((c, i) => ({ ...c, tag: `S${i + 1}` }));
  const line = (c) => `${c.tag}. ${[c.answer.name, c.answer.address].filter(Boolean).join(', ')} — ${c.what || '?'}${c.answer.neighborhood ? ` — ${c.answer.neighborhood}` : ''}${Number.isFinite(c.answer.lat) ? ` — ${c.answer.lat.toFixed(6)},${c.answer.lng.toFixed(6)}` : ''}${c.dist != null ? ` — ${c.dist} m away` : ''} — user marked: ${c.verdict === 'correct' ? 'the app\'s answer was correct' : `real answer entered (app was ${c.verdict})`}${c.note ? ` — note: "${c.note}"` : ''} — case ${c.id}`;
  const content = [txt(`${list.length} place${list.length === 1 ? '' : 's'} the user solved before${words.length ? ` matching ${words.map((w) => `"${w}"`).join(', ')}` : ''}:\n${list.slice(0, 60).map(line).join('\n') || '(none match)'}`)];
  if (input.show_photos && list.length) {
    const per = 24;
    const pages = Math.ceil(list.length / per);
    const page = Math.min(pages, Math.max(1, Math.round(Number(input.page) || 1)));
    const slice = list.slice((page - 1) * per, page * per);
    const tiles = await Promise.all(slice.map(async (c) => ({ id: c.tag, img: await fs.readFile(caseImagePath(c.id)).catch(() => null) })));
    for (let k = 0; k < tiles.length; k += 12) content.push(img(await garageSheet(tiles.slice(k, k + 12))));
    content.push(txt(`Photos page ${page} of ${pages}. If one shows the same place as this photo, check that address in Street View and say in your findings that it matches the user's earlier solved case (its id).${page < pages ? ` For more, call solved_cases with show_photos and page ${page + 1}.` : ''}`));
  } else if (list.length) {
    content.push(txt('Pass show_photos to compare their photos with this one.'));
  }
  return {
    content,
    summary: `Solved cases: ${list.length} earlier answer${list.length === 1 ? '' : 's'}${words.length ? ` matching ${words.join(', ')}` : ''}${input.show_photos ? ', photos compared' : ''}`,
    ui: {
      kind: 'addresses',
      source: 'solved',
      count: list.length,
      addresses: list.filter((c) => c.answer.address).slice(0, 200).map((c) => ({ address: c.answer.address, name: `solved before: ${c.what || 'case'} ${c.id}`, lat: c.answer.lat, lng: c.answer.lng, nhood: c.answer.neighborhood || null, source: 'solved' })),
    },
  };
}

// ---------- Hearts in SF sculptures ----------

async function heartsTool(input, ctx) {
  let hearts = (await loadHearts()).map((h, i) => ({ ...h, tag: `H${i + 1}` }));
  if (input.near && Number.isFinite(input.near.lat) && Number.isFinite(input.near.lng)) {
    const rad = Math.min(8000, Math.max(100, Number(input.near.radius_m) || 1500));
    hearts = hearts.map((h) => ({ ...h, dist: Math.round(metresBetween(input.near, h)) })).filter((h) => h.dist <= rad).sort((a, b) => a.dist - b.dist);
  }
  const line = (h) => `${h.tag}. "${h.title}" by ${h.artist || '?'}${h.year ? ` (${h.year})` : ''} — ${h.venue ? `${h.venue}, ` : ''}${h.address} — ${h.lat.toFixed(6)},${h.lng.toFixed(6)}${h.dist != null ? ` — ${h.dist} m away` : ''}`;
  const content = [txt(`Hearts in SF sculptures on display in San Francisco (${HEARTS_SOURCE}): ${hearts.length}${input.near ? ' near that point' : ''}.\n${hearts.map(line).join('\n')}`)];
  let ui;
  if (input.show_photos && hearts.length) {
    const per = 24;
    const pages = Math.ceil(hearts.length / per);
    const page = Math.min(pages, Math.max(1, Math.round(Number(input.page) || 1)));
    const slice = hearts.slice((page - 1) * per, page * per);
    const tiles = await Promise.all(slice.map(async (h) => {
      const img = await fetch(h.small || h.photo, { headers: { ...BROWSER_HEADERS, Referer: HEARTS_SOURCE }, signal: AbortSignal.timeout(15000) })
        .then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? Buffer.from(b) : null)).catch(() => null);
      return { id: h.tag, img };
    }));
    const pics = [];
    for (let k = 0; k < tiles.length; k += 12) {
      const group = tiles.slice(k, k + 12);
      const jpg = await garageSheet(group);
      content.push(img(jpg));
      const src = await saveForPage(ctx.jobId, `hearts-${page}-${k / 12 + 1}`, jpg).catch(() => null);
      if (src) pics.push({ src, caption: `Hearts in SF, ${group[0].id}–${group[group.length - 1].id}`, link: HEARTS_SOURCE });
    }
    const failed = tiles.filter((t) => !t.img).length;
    content.push(txt(`Photos page ${page} of ${pages}${failed ? ` (${failed} failed to load)` : ''}. If one matches the user's photo, its line above gives the venue, address and coordinates: check it in Street View (many are in lobbies, so the street view shows the building, not the heart).${page < pages ? ` For more, call hearts_sf with show_photos and page ${page + 1}.` : ''}`));
    ui = pics.length ? { kind: 'gallery', group: 'Hearts in SF sculptures compared', items: pics } : undefined;
  }
  return { content, summary: `Hearts in SF: ${hearts.length} heart${hearts.length === 1 ? '' : 's'} in San Francisco${input.show_photos ? ', photos compared' : ''}`, ui };
}
const HEARTS_SOURCE = 'https://sfghf.org/hearts-in-sf-sculptures/';

// ---------- sfgarages.com galleries ----------

const GARAGE_GALLERIES = {
  mission: { path: '/', label: 'Mission District' },
  soma: { path: '/soma', label: 'SOMA' },
  'haight-castro': { path: '/haight-castro', label: 'Haight / Castro' },
  'north-beach': { path: '/north-beach', label: 'North Beach' },
  'pacific-heights': { path: '/pacific-hieights', label: 'Pacific Heights' }, // the site's own spelling
  sunset: { path: '/sunset-district', label: 'Sunset District' },
  'cole-valley': { path: '/cole-valley', label: 'Cole Valley' },
  'here-and-there': { path: '/here-and-there', label: 'Here and There' },
};
const GARAGES_PER_PAGE = 24;
const garageCache = new Map(); // neighborhood → { at, photos }

async function garagePhotos(key) {
  const hit = garageCache.get(key);
  if (hit && Date.now() - hit.at < 12 * 3600 * 1000) return hit.photos;
  const res = await fetch(`https://www.sfgarages.com${GARAGE_GALLERIES[key].path}`, {
    headers: { ...BROWSER_HEADERS, Accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`sfgarages.com answered HTTP ${res.status}`);
  const html = await res.text();
  const photos = [...new Set(html.match(/https:\/\/images\.squarespace-cdn\.com\/content\/v1\/[^"'\s<>?]+/g) || [])].filter((u) => /\.(jpe?g|png|webp)$/i.test(u));
  garageCache.set(key, { at: Date.now(), photos });
  return photos;
}

async function garageSheet(tiles) {
  const sharp = (await import('sharp')).default;
  const [w, h, label, gap, cols] = [300, 225, 22, 6, 4];
  const rows = Math.ceil(tiles.length / cols);
  const layers = [];
  for (const [i, t] of tiles.entries()) {
    const x = gap + (i % cols) * (w + gap);
    const y = gap + Math.floor(i / cols) * (h + label + gap);
    layers.push({ input: Buffer.from(`<svg width="${w}" height="${label}"><rect width="${w}" height="${label}" fill="#111"/><text x="7" y="16" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#fff">${t.id}</text></svg>`), left: x, top: y });
    const pic = t.img
      ? await sharp(t.img).resize(w, h, { fit: 'cover' }).jpeg().toBuffer().catch(() => null)
      : null;
    layers.push({ input: pic || (await sharp({ create: { width: w, height: h, channels: 3, background: '#dddddd' } }).jpeg().toBuffer()), left: x, top: y + label });
  }
  return sharp({ create: { width: cols * w + (cols + 1) * gap, height: rows * (h + label + gap) + gap, channels: 3, background: '#777777' } })
    .composite(layers).jpeg({ quality: 78 }).toBuffer();
}

async function sfGaragesTool(input, ctx) {
  const key = input.neighborhood && GARAGE_GALLERIES[input.neighborhood] ? input.neighborhood : null;
  if (!key) {
    const counts = await Promise.all(Object.keys(GARAGE_GALLERIES).map(async (k) => [k, await garagePhotos(k).then((p) => p.length).catch(() => null)]));
    const lines = counts.map(([k, n]) => `- ${k} (${GARAGE_GALLERIES[k].label}): ${n == null ? 'could not be opened' : `${n} photos, ${Math.ceil(n / GARAGES_PER_PAGE)} page${n > GARAGES_PER_PAGE ? 's' : ''}`}`);
    return {
      content: [txt(`sfgarages.com galleries (photos of artsy garages and garage-door art, no addresses):\n${lines.join('\n')}\nCall sf_garages with the neighborhood that fits best (the user's area, or what the photo suggests) and look through it page by page; try "here-and-there" for the rest of the city.`)],
      summary: 'Listed the sfgarages.com neighborhood galleries',
    };
  }
  const photos = await garagePhotos(key);
  const pages = Math.max(1, Math.ceil(photos.length / GARAGES_PER_PAGE));
  const page = Math.min(pages, Math.max(1, Math.round(Number(input.page) || 1)));
  const first = (page - 1) * GARAGES_PER_PAGE;
  const slice = photos.slice(first, first + GARAGES_PER_PAGE);
  const tiles = await Promise.all(
    slice.map(async (u, i) => {
      const img = await fetch(`${u}?format=300w`, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(15000) })
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((b) => (b ? Buffer.from(b) : null))
        .catch(() => null);
      return { id: `G${first + i + 1}`, url: u, img };
    }),
  );
  const loaded = tiles.filter((t) => t.img).length;
  const content = [txt(`sfgarages.com, ${GARAGE_GALLERIES[key].label}: ${photos.length} photos; page ${page} of ${pages} (${tiles[0]?.id}–${tiles[tiles.length - 1]?.id})${loaded < tiles.length ? `, ${tiles.length - loaded} failed to load` : ''}. The site gives no addresses; a match tells you the neighborhood. Compare each photo with the user's photo (door design, colours, the house around it).`)];
  const pics = [];
  for (let k = 0; k < tiles.length; k += 12) {
    const group = tiles.slice(k, k + 12);
    const jpg = await garageSheet(group);
    content.push(img(jpg));
    const src = await saveForPage(ctx.jobId, `garages-${key}-${page}-${k / 12 + 1}`, jpg).catch(() => null);
    if (src) pics.push({ src, caption: `sfgarages.com ${GARAGE_GALLERIES[key].label}, ${group[0].id}–${group[group.length - 1].id}`, link: `https://www.sfgarages.com${GARAGE_GALLERIES[key].path}` });
  }
  content.push(txt(`Full-size photos (open one with view_image to compare closely): ${tiles.map((t) => `${t.id} ${t.url}?format=1000w`).join(' ; ')}\n${page < pages ? `If nothing matches, call sf_garages with neighborhood "${key}" and page ${page + 1}.` : 'That was the last page of this gallery.'} If one matches, cite it as "sfgarages.com ${GARAGE_GALLERIES[key].label}, photo G…" (its number) with its link, then find the house in that neighborhood with Street View.`));
  return {
    content,
    summary: `Looked at sfgarages.com ${GARAGE_GALLERIES[key].label}, photos ${tiles[0]?.id}–${tiles[tiles.length - 1]?.id} of ${photos.length}${loaded < tiles.length ? ` (${tiles.length - loaded} failed to load)` : ''}`,
    ui: pics.length ? { kind: 'gallery', group: 'sfgarages.com photos compared', items: pics } : undefined,
  };
}

// ---------- an area bounded by streets → exact address ranges ----------

async function areaBlocksTool(input) {
  const line = (b) => `- ${b.street}, ${b.between.join(' to ')}: numbers ${b.from}–${b.to} (${b.blocks} block${b.blocks === 1 ? '' : 's'})${b.crossings.length ? `; crosses ${b.crossings.join(', ')}` : ''}`;
  let blocks;
  let errors = [];
  let what;
  if (Array.isArray(input.bounds_a) && input.bounds_a.length === 2 && Array.isArray(input.bounds_b) && input.bounds_b.length === 2) {
    ({ blocks, errors } = await areaBlocks(input.bounds_a, input.bounds_b));
    what = `the area between ${input.bounds_a.join(' and ')}, and between ${input.bounds_b.join(' and ')}`;
  } else if (input.street && Array.isArray(input.between) && input.between.length === 2) {
    blocks = [await blocksBetween(input.street, input.between[0], input.between[1])];
    what = `${input.street} between ${input.between.join(' and ')}`;
  } else {
    throw new Error('Give bounds_a and bounds_b (two streets each), or a street and between (two cross streets).');
  }
  if (!blocks.length) throw new Error(`Couldn't place ${what} on the city's street map. ${errors.join(' ')}`);
  const total = blocks.reduce((n, b) => n + b.blocks, 0);
  return {
    content: [txt(`Address ranges for ${what}, from the city's street map (${blocks.length} street${blocks.length === 1 ? '' : 's'}, ${total} block faces):\n${blocks.map(line).join('\n')}${errors.length ? `\nNot placed: ${errors.join(' ')}` : ''}\nUse exactly these ranges: pass number_from/number_to to find_addresses, find_buildings and street_scan for each street, and don't search outside them unless the user widens the area.`)],
    summary: `Area ${what}: ${blocks.map((b) => `${b.street} ${b.from}–${b.to}`).join(', ')}`,
  };
}

// ---------- street scan ----------

const SCAN_SPACING = 30; // metres between stops
const SCAN_COLS = 4; // stops per contact sheet; two rows, one per side of the street
const SCAN_TILE = { w: 360, h: 236, label: 24 };
const SCAN_SHEETS_PER_PART = 6;
const compassSide = (h) => ['north', 'east', 'south', 'west'][Math.round((((h % 360) + 360) % 360) / 90) % 4];

// Stops every `spacing` metres along a line of [lng, lat] points, with the street's bearing there.
function stopsAlong(line, spacing) {
  const pts = line.map(([lng, lat]) => ({ lat, lng }));
  const legs = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = metresOf(pts[i - 1], pts[i]);
    if (d > 0) legs.push({ a: pts[i - 1], b: pts[i], d, start: total });
    total += d;
  }
  if (!legs.length) return [];
  const n = Math.max(1, Math.round(total / spacing));
  const out = [];
  for (let k = 0; k < n; k++) {
    const at = ((k + 0.5) * total) / n;
    const leg = legs.find((l) => at <= l.start + l.d) || legs[legs.length - 1];
    const f = Math.min(1, Math.max(0, (at - leg.start) / leg.d));
    out.push({ lat: leg.a.lat + (leg.b.lat - leg.a.lat) * f, lng: leg.a.lng + (leg.b.lng - leg.a.lng) * f, bearing: bearingOf(leg.a, leg.b), t: at / total });
  }
  return out;
}

// The house number about this far along one side's range, on that side's parity.
function numberAt([a, b], t) {
  if (!a && !b) return null;
  let n = Math.round(a + (b - a) * t);
  if ((n - a) % 2) n += b >= a ? 1 : -1;
  return Math.min(Math.max(a, b), Math.max(Math.min(a, b), n));
}

async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

async function scanSheet(tiles, cols) {
  const sharp = (await import('sharp')).default;
  const { w, h, label } = SCAN_TILE;
  const gap = 6;
  const sheet = sharp({ create: { width: cols * w + (cols + 1) * gap, height: 2 * (h + label) + 3 * gap, channels: 3, background: '#777777' } });
  const layers = [];
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < cols; col++) {
      const t = tiles[row][col];
      const x = gap + col * (w + gap);
      const y = gap + row * (h + label + gap);
      const text = t ? `${t.id} · ${t.side[0].toUpperCase()} side${t.number ? ` · ${t.number}` : ''}` : '—';
      layers.push({ input: Buffer.from(`<svg width="${w}" height="${label}"><rect width="${w}" height="${label}" fill="#111"/><text x="7" y="17" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#fff">${text}</text></svg>`), left: x, top: y });
      const pic = t?.img ? await sharp(t.img).resize(w, h, { fit: 'cover' }).jpeg().toBuffer() : await sharp({ create: { width: w, height: h, channels: 3, background: '#dddddd' } }).jpeg().toBuffer();
      layers.push({ input: pic, left: x, top: y + label });
    }
  }
  return sheet.composite(layers).jpeg({ quality: 78 }).toBuffer();
}

async function buildScan({ street, number_from, number_to, look_for }, ctx, allowance) {
  const segs = await streetSegments(street);
  if (!segs.length) throw new Error(`No street called "${street}" in the city's street map. Check the spelling, e.g. "Haight St".`);
  const lo = Number.isFinite(Number(number_from)) && number_from != null ? Number(number_from) : 0;
  const hi = Number.isFinite(Number(number_to)) && number_to != null ? Number(number_to) : 1e6;
  const name = titleCase(segs[0].name || street);
  let stops = [];
  for (const seg of segs) {
    for (const line of seg.lines) {
      for (const p of stopsAlong(line, SCAN_SPACING)) {
        const sides = [
          { key: 'left', heading: (p.bearing + 270) % 360, number: numberAt(seg.left, p.t) },
          { key: 'right', heading: (p.bearing + 90) % 360, number: numberAt(seg.right, p.t) },
        ].filter((x) => x.number == null || (x.number >= lo && x.number <= hi));
        if (sides.length) stops.push({ seg, p, sides });
      }
    }
  }
  if (!stops.length) throw new Error(`Nothing on ${name} between numbers ${lo} and ${hi}.`);
  let cut = '';
  if (stops.length * 2 > allowance) {
    const keep = Math.max(0, Math.floor(allowance / 2));
    if (!keep) throw new Error('The street scan picture allowance for this case is used up (MAX_SCAN_PICTURES).');
    cut = `Only the first ${keep} of ${stops.length} stops fit this case's picture allowance; scan the rest with number_from/number_to in a later case.`;
    stops = stops.slice(0, keep);
  }
  // Google's own panorama nearest each stop (free lookups); drop repeats.
  const withPano = await inBatches(stops, 8, async (s) => {
    const b = (s.p.bearing * Math.PI) / 180;
    const dir = { dLat: Math.cos(b) / 111320, dLng: Math.sin(b) / (111320 * Math.cos((s.p.lat * Math.PI) / 180)) };
    const pano = await closestGooglePano(s.p, dir, 25).catch(() => null);
    return { ...s, pano };
  });
  const kept = [];
  for (const s of withPano) if (s.pano && s.pano.id !== kept[kept.length - 1]?.pano.id) kept.push(s);
  // The street's real addresses, to name what each picture shows.
  let addresses = [];
  try {
    addresses = (await findAddresses({ street, number_from: Math.max(1, lo), number_to: Math.min(hi, 99999) })).list;
  } catch {
    /* tiles keep their estimated numbers */
  }
  const nearestAddress = (n) => {
    if (n == null) return null;
    let best = null;
    for (const a of addresses) if (a.num % 2 === n % 2 && (!best || Math.abs(a.num - n) < Math.abs(best.num - n))) best = a;
    return best && Math.abs(best.num - n) <= 40 ? best : null;
  };
  let id = 0;
  const tiles = [];
  for (const [si, s] of kept.entries()) {
    for (const side of s.sides) {
      const real = nearestAddress(side.number);
      tiles.push({
        id: `T${++id}`,
        stop: si,
        row: side.key === 'left' ? 0 : 1,
        side: compassSide(side.heading),
        heading: Math.round(side.heading),
        number: real?.num ?? side.number,
        address: real?.address || (side.number ? `${side.number} ${name}` : null),
        lat: real?.lat ?? s.p.lat,
        lng: real?.lng ?? s.p.lng,
        block: `${titleCase(s.seg.from)} → ${titleCase(s.seg.to)}`,
        pano: s.pano,
      });
    }
  }
  await inBatches(tiles, 8, async (t) => {
    t.img = await svImage(t.pano.id, { heading: t.heading, fov: 85, pitch: 6, size: '400x262' }).catch(() => null);
  });
  // Contact sheets: SCAN_COLS stops each, one side per row.
  const sheets = [];
  for (let k = 0; k < kept.length; k += SCAN_COLS) {
    const stopIdx = [...Array(Math.min(SCAN_COLS, kept.length - k)).keys()].map((i) => k + i);
    const grid = [0, 1].map((row) => stopIdx.map((si) => tiles.find((t) => t.stop === si && t.row === row) || null));
    const jpg = await scanSheet(grid, SCAN_COLS);
    const n = sheets.length + 1;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const src = await saveForPage(ctx.jobId, `scan-${slug}-${lo}-${n}`, jpg).catch(() => null);
    const own = grid.flat().filter(Boolean);
    sheets.push({ n, jpg, src, tiles: own, block: [...new Set(own.map((t) => t.block))].join('; ') });
  }
  const pictures = tiles.filter((t) => t.img).length;
  return { name, look_for, lo, hi, tiles, sheets, parts: Math.ceil(sheets.length / SCAN_SHEETS_PER_PART), hits: new Set(), pictures, cut, missing: stops.length - kept.length };
}

async function streetScanTool(input, ctx, state) {
  if (!config.mapsKey) return NO_KEY;
  if (!input.street) throw new Error('Give the street to scan, e.g. "Haight St".');
  const key = [String(input.street).toLowerCase().trim(), input.number_from ?? '', input.number_to ?? ''].join('|');
  let scan = state.scans.get(key);
  let fresh = false;
  if (!scan) {
    try {
      scan = await buildScan(input, ctx, config.maxScanPictures - state.pictures);
    } catch (err) {
      if (/^No street|Nothing on|allowance/.test(err.message)) throw err;
      // A busy server (e.g. HTTP 428/429/503): wait a moment and try once more.
      await new Promise((res) => setTimeout(res, 2500));
      scan = await buildScan(input, ctx, config.maxScanPictures - state.pictures);
    }
    state.pictures += scan.pictures;
    state.scans.set(key, scan);
    fresh = true;
  }
  const unknown = [];
  for (const h of input.hits || []) {
    const t = scan.tiles.find((x) => x.id.toLowerCase() === String(h).trim().toLowerCase());
    if (t) scan.hits.add(t.id);
    else unknown.push(h);
  }
  const lookFor = scan.look_for || input.look_for;
  const stretch = scan.lo || scan.hi < 1e6 ? ` (numbers ${scan.lo}–${scan.hi < 1e6 ? scan.hi : '…'})` : '';
  const head = fresh
    ? `Street scan of ${scan.name}${stretch}: ${scan.pictures} pictures from ${new Set(scan.tiles.map((t) => t.stop)).size} stops ~${SCAN_SPACING} m apart, on ${scan.sheets.length} contact sheets in ${scan.parts} part${scan.parts === 1 ? '' : 's'}.${scan.missing ? ` ${scan.missing} stops had no Google Street View.` : ''}${scan.cut ? ` ${scan.cut}` : ''}`
    : '';
  const part = input.finish ? null : Math.max(1, Math.round(Number(input.part) || 1));
  if (part && part <= scan.parts) {
    const shown = scan.sheets.slice((part - 1) * SCAN_SHEETS_PER_PART, part * SCAN_SHEETS_PER_PART);
    const content = [txt(`${head ? `${head}\n` : ''}Part ${part} of ${scan.parts}. Look for: "${lookFor}". Each sheet: top row one side of the street, bottom row the other; every picture is labelled with its tile id, side and address number.${unknown.length ? ` (Ignored unknown tile ids: ${unknown.join(', ')}.)` : ''}`)];
    for (const sh of shown) {
      content.push(txt(`Sheet ${sh.n} — ${sh.block}: ${sh.tiles.map((t) => `${t.id} ${t.side} side ${t.address || '?'}`).join('; ')}`), img(sh.jpg));
    }
    const next = part < scan.parts
      ? `call street_scan again with street "${input.street}", part ${part + 1}, and hits: the tile ids from these sheets that show it`
      : `call street_scan with street "${input.street}", finish: true, and hits: the tile ids from these sheets that show it`;
    content.push(txt(`Note every picture that shows "${lookFor}", including partial views and near matches in colour, then ${next}. Hits so far: ${[...scan.hits].join(', ') || 'none'}.`));
    return {
      content,
      summary: `${fresh ? `Street scan of ${scan.name}${stretch} for "${lookFor}": ${scan.pictures} pictures. ` : ''}Looked at sheets ${shown[0]?.n}–${shown[shown.length - 1]?.n} of ${scan.sheets.length}${scan.hits.size ? ` (${scan.hits.size} hits so far)` : ''}`,
      ui: { kind: 'gallery', group: `Street scan of ${scan.name}: ${lookFor}`, items: shown.filter((sh) => sh.src).map((sh) => ({ src: sh.src, caption: `Sheet ${sh.n}: ${sh.block}` })) },
    };
  }
  // Finish: the hits, as addresses to check up close.
  const hits = scan.tiles.filter((t) => scan.hits.has(t.id));
  const byAddr = new Map();
  for (const t of hits) {
    const k = t.address || t.id;
    if (!byAddr.has(k)) byAddr.set(k, { ...t, ids: [t.id] });
    else byAddr.get(k).ids.push(t.id);
  }
  const list = [...byAddr.values()];
  const lines = list.map((t, i) => `${i + 1}. ${t.address || '(no address)'} — ${t.side} side, ${t.block} — tiles ${t.ids.join(', ')} — ${t.lat.toFixed(6)},${t.lng.toFixed(6)}`);
  const text = list.length
    ? `Street scan of ${scan.name}${stretch} for "${lookFor}": ${list.length} place${list.length === 1 ? '' : 's'} flagged.\n${lines.join('\n')}\nNow check them up close with street_view_walk (8 per walk, using these addresses and coordinates) and pick the one that matches the photo. These go onto the user's case page with Street View links.`
    : `Street scan of ${scan.name}${stretch} for "${lookFor}": nothing flagged in ${scan.pictures} pictures. The feature may be newer than Google's pictures, hidden by trucks or trees, or on another street.`;
  return {
    content: [txt(text)],
    summary: `Street scan of ${scan.name}: ${list.length} place${list.length === 1 ? '' : 's'} showing "${lookFor}"`,
    ui: {
      kind: 'addresses',
      source: 'scan',
      count: list.length,
      addresses: list.map((t) => ({ address: t.address || `${t.lat.toFixed(5)},${t.lng.toFixed(5)}`, name: `${t.side} side, ${t.block}`, lat: t.lat, lng: t.lng, source: 'scan' })),
    },
  };
}

// ---------- buildings by type and size ----------

async function findBuildingsTool(input) {
  const { list, year, kinds, source } = await findBuildings({ ...input, metresBetween });
  const max = Math.min(200, Math.max(1, Number(input.limit) || 80));
  const shown = list.slice(0, max);
  const filters = [
    input.street && `street ${input.street}`,
    input.nhood && `neighborhood ${input.nhood}`,
    input.block != null && `${input.block} block`,
    input.number_from != null && `numbers ${input.number_from}–${input.number_to ?? Number(input.number_from) + 99}`,
    input.number_ends && `house number ending in ${String(input.number_ends).replace(/\D/g, '')}`,
    kinds.length && kinds.map((k) => BUILDING_KINDS[k].label.toLowerCase()).join(' or '),
    (input.stories_min != null || input.stories_max != null) && `stories ${input.stories_min ?? '?'}–${input.stories_max ?? '?'}`,
    (input.units_min != null || input.units_max != null) && `units ${input.units_min ?? 0}–${input.units_max ?? '?'}`,
    (input.built_from || input.built_to) && `built ${input.built_from || '…'}–${input.built_to || '…'}`,
    input.near && `within ${input.near.radius_m || 800} m of ${input.near.lat},${input.near.lng}`,
  ].filter(Boolean);
  const lines = shown.map((b, i) => `${i + 1}. ${b.address}${b.range ? ` (${b.range})` : ''} — ${describeBuilding(b)}${b.nhood ? ` — ${b.nhood}` : ''}${b.lat != null ? ` — ${b.lat.toFixed(6)},${b.lng.toFixed(6)}` : ''}${b.dist != null ? ` — ${b.dist} m away` : ''}`);
  const head = `${list.length} building${list.length === 1 ? '' : 's'} (${filters.join(', ')}), from the Assessor's ${year || 'latest'} roll. Source: ${source}`;
  const tail = list.length > shown.length ? `\n…and ${list.length - shown.length} more (all on the user's case page).` : '';
  const advice = list.length
    ? `\nAll of them go onto the user's case page with Street View links. Walk them in order with street_view_walk (8 per walk) and judge colour, windows and trim from the frames; the roll has no colour. If none fits, loosen the filters (stories ±1, a neighbouring kind) before giving up.`
    : '\nNothing matched. Loosen the filters: stories ±1, a neighbouring kind (house ↔ flats), or a wider year range.';
  return {
    content: [txt(`${head}\n${lines.join('\n')}${tail}${advice}`)],
    summary: `Found ${list.length} building${list.length === 1 ? '' : 's'} (${filters.join(', ')})`,
    ui: {
      kind: 'addresses',
      source: 'buildings',
      count: list.length,
      addresses: list.slice(0, 3000).map((b) => ({ address: b.address, range: b.range || null, name: describeBuilding(b), lat: b.lat, lng: b.lng, nhood: b.nhood || null, source: 'buildings' })),
    },
  };
}

// ---------- street trees ----------

async function streetTreesTool(input) {
  const found = await findTrees({ ...input, kinds: input.kinds || (input.kind ? [input.kind] : []), metresBetween });
  const { trees, terms, source } = found;
  // Dozens of the same tree at one address are a boulevard median, a park or school grounds, not a front yard.
  const ROW = 8;
  const rows = input.include_rows ? [] : found.list.filter((a) => a.count >= ROW);
  const list = input.include_rows ? found.list : found.list.filter((a) => a.count < ROW);
  const max = Math.min(200, Math.max(1, Number(input.limit) || 60));
  const shown = list.slice(0, max);
  const filters = [
    input.number && `number ${input.number}`,
    input.street && `street ${input.street}`,
    input.nhood && `neighborhood ${input.nhood}`,
    input.near && `within ${input.near.radius_m || 1500} m of ${input.near.lat},${input.near.lng}`,
    Number(input.min_count) > 1 && `at least ${input.min_count} trees`,
  ].filter(Boolean);
  const what = (input.kinds || [input.kind]).filter(Boolean).join(' / ');
  const lines = shown.map((a, i) => `${i + 1}. ${a.address} — ${a.trees}${a.nhood ? ` — ${a.nhood}` : ''}${a.lat != null ? ` — ${a.lat.toFixed(6)},${a.lng.toFixed(6)}` : ''}${a.dist != null ? ` — ${a.dist} m away` : ''}`);
  const head = `${list.length} address${list.length === 1 ? '' : 'es'} with street trees matching "${what}" in front${filters.length ? ` (${filters.join(', ')})` : ''}, from ${trees} matching tree${trees === 1 ? '' : 's'} (species matched: ${terms.join(', ').toLowerCase()}). Source: ${source}`;
  const tail = (list.length > shown.length ? `\n…and ${list.length - shown.length} more (all on the user's case page).` : '')
    + (rows.length ? `\nLeft out ${rows.length} address${rows.length === 1 ? '' : 'es'} with ${ROW}+ matching trees each (boulevard medians, parks, school grounds, e.g. ${rows.slice(0, 3).map((a) => a.address).join('; ')}). Pass include_rows to keep them.` : '');
  const advice = list.length
    ? '\nThe inventory lists street trees only (sidewalk and right-of-way). Front-yard trees are often missing, so rank these hits first but keep the other candidates. Compare the species with the photo (fan palm vs. date palm, trunk height) and check the best in Street View.'
    : '\nNo street trees of that kind matched. The trees in the photo may be in a front yard, which the inventory usually leaves out, so this does not rule out any address.';
  return {
    content: [txt(`${head}\n${lines.join('\n')}${tail}${advice}`)],
    summary: `Street trees: ${list.length} address${list.length === 1 ? '' : 'es'} with "${what}" trees in front${filters.length ? ` (${filters.join(', ')})` : ''}`,
    ui: {
      kind: 'addresses',
      source: 'trees',
      query: what,
      count: list.length,
      addresses: list.slice(0, 3000).map((a) => ({ address: a.address, name: a.trees, lat: a.lat, lng: a.lng, nhood: a.nhood || null, source: 'trees' })),
    },
  };
}

// ---------- street sweeping schedule ----------

const SWEEP_DATASET = 'yhqp-riqs';
const DAY_PREFIX = { mon: 'MON', tue: 'TUE', wed: 'WED', thu: 'THU', fri: 'FRI', sat: 'SAT', sun: 'SUN', hol: 'HOL' };

function dayPrefix(day = '') {
  const d = day.trim().toLowerCase().slice(0, 3);
  if (!DAY_PREFIX[d]) throw new Error(`Couldn't read the day "${day}". Use e.g. "Tues" or "Thursday".`);
  return DAY_PREFIX[d];
}

const hourOf = (v) => {
  const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : null;
};

function midpoint(geom) {
  const g = typeof geom === 'string' ? null : geom;
  let pts = g?.coordinates || [];
  if (g?.type === 'MultiLineString') pts = pts.flat();
  if (!pts.length || !Array.isArray(pts[0])) return null;
  const lng = pts.reduce((a, p) => a + p[0], 0) / pts.length;
  const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function querySweeping(where) {
  const headers = config.socrataToken ? { 'X-App-Token': config.socrataToken } : {};
  const domains = [...new Set([config.openDataDomain, 'data.sfgov.org', 'data.sf.gov'])];
  let lastErr;
  for (const d of domains) {
    try {
      const params = new URLSearchParams({ $where: where, $limit: '20000' });
      const rows = await fetchJson(`https://${d}/resource/${SWEEP_DATASET}.json?${params}`, { headers, timeoutMs: 60000 });
      return { rows, url: `https://${d}/resource/${SWEEP_DATASET}.json` };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export async function findSweepingBlocks({ day, from_hour, to_hour, weeks, street, near, limit = 60 }) {
  const prefix = dayPrefix(day);
  const clauses = [`upper(weekday) like '${prefix}%'`];
  if (street) {
    const frag = street.toUpperCase().replace(STREET_SUFFIX, '').replace(/[^A-Z0-9 ]/g, '').trim();
    if (frag) clauses.push(`upper(corridor) like '%${soqlStr(frag)}%'`);
  }
  let res;
  try {
    res = await querySweeping(clauses.join(' AND '));
  } catch (e) {
    // Fall back to full-text search if the column names differ.
    res = await querySweeping(`upper(fullname) like '${prefix}%'`).catch(() => {
      throw e;
    });
  }
  const want = Array.isArray(weeks) && weeks.length ? new Set(weeks.map(Number)) : null;
  let rows = res.rows.filter((r) => {
    if (from_hour != null && hourOf(r.fromhour) !== Number(from_hour)) return false;
    if (to_hour != null && hourOf(r.tohour) !== Number(to_hour)) return false;
    if (want) {
      for (let w = 1; w <= 5; w++) {
        const on = String(r[`week${w}`] ?? '') === '1' || r[`week${w}`] === true;
        if (want.has(w) !== on && w <= 4) return false; // week 5 is irregular on signs
      }
    }
    return true;
  });
  // one entry per block side
  const seen = new Map();
  for (const r of rows) {
    const key = `${r.cnn}|${r.blockside}|${r.cnnrightleft}`;
    if (seen.has(key)) continue;
    const mid = midpoint(r.line || r.the_geom || r.geometry);
    seen.set(key, {
      street: titleCase(r.corridor || ''),
      limits: r.limits || '',
      side: r.blockside || r.cnnrightleft || '',
      schedule: `${r.weekday || r.fullname || ''} ${hourOf(r.fromhour)}–${hourOf(r.tohour)}h${[1, 2, 3, 4, 5].filter((w) => String(r[`week${w}`]) === '1').length < 5 ? ` (weeks ${[1, 2, 3, 4, 5].filter((w) => String(r[`week${w}`]) === '1').join(', ')})` : ''}`,
      lat: mid?.lat ?? null,
      lng: mid?.lng ?? null,
    });
  }
  let list = [...seen.values()];
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const rad = Math.min(6000, Math.max(100, Number(near.radius_m) || 1500));
    list = list
      .filter((b) => b.lat != null)
      .map((b) => ({ ...b, dist: Math.round(metresBetween(near, b)) }))
      .filter((b) => b.dist <= rad)
      .sort((a, b) => a.dist - b.dist);
  } else {
    list.sort((a, b) => a.street.localeCompare(b.street) || a.limits.localeCompare(b.limits));
  }
  const max = Math.min(150, Math.max(1, Number(limit) || 60));
  return { list, shown: list.slice(0, max), source: res.url };
}

async function streetSweepingTool(input) {
  const { list, shown, source } = await findSweepingBlocks(input);
  const sched = `${input.day}${input.from_hour != null ? ` ${input.from_hour}–${input.to_hour ?? '?'}h` : ''}${input.weeks?.length ? `, weeks ${input.weeks.join(' & ')}` : ''}`;
  const filters = [input.street && `street ${input.street}`, input.near && `within ${input.near.radius_m || 1500} m of ${input.near.lat},${input.near.lng}`].filter(Boolean);
  const head = `${list.length} block side${list.length === 1 ? '' : 's'} swept ${sched}${filters.length ? ` (${filters.join(', ')})` : ''}. Source: ${source}`;
  const lines = shown.map(
    (b, i) => `${i + 1}. ${b.street} ${b.limits ? `(${b.limits})` : ''} — ${b.side || '?'} side — ${b.schedule}${b.lat != null ? ` — ${b.lat.toFixed(6)},${b.lng.toFixed(6)}` : ''}${b.dist != null ? ` — ${b.dist} m away` : ''}`,
  );
  const tail = list.length > shown.length ? `\n…and ${list.length - shown.length} more. Narrow with street or near.` : '';
  return {
    content: [txt(`${head}\n${lines.join('\n')}${tail}`)],
    summary: `Street sweeping: ${list.length} block${list.length === 1 ? "" : "s"} swept ${sched}${filters.length ? ` (${filters.join(', ')})` : ''}`,
    ui: { kind: 'sweeping', count: list.length },
  };
}

// ---------- address registry lookup ----------

const STREET_SUFFIX = /\b(ST|STREET|AVE|AV|AVENUE|BLVD|BOULEVARD|WAY|TER|TERRACE|CT|COURT|PL|PLACE|LN|LANE|DR|DRIVE|RD|ROAD|ALY|ALLEY|HWY|PLZ|PARK|CIR)\b\.?/g;
const soqlStr = (s) => String(s).replace(/'/g, "''");

function metresBetween(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function queryAddressRegistry(where, { offset = 0 } = {}) {
  const headers = config.socrataToken ? { 'X-App-Token': config.socrataToken } : {};
  const params = new URLSearchParams({
    $where: where,
    $select: 'address_number,address_number_suffix,street_name,street_type,nhood,zip_code,latitude,longitude',
    $limit: '3000',
  });
  if (offset) {
    params.set('$offset', String(offset));
    params.set('$order', ':id');
  }
  const domains = [...new Set([config.openDataDomain, 'data.sfgov.org', 'data.sf.gov'])];
  let lastErr;
  for (const d of domains) {
    try {
      return { rows: await fetchJson(`https://${d}/resource/ramy-di5m.json?${params}`, { headers }), url: `https://${d}/resource/ramy-di5m.json` };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

// The numbers to look for: one house number, a hundred block, or a range.
export function numberRange({ number, block, number_from, number_to }) {
  const n = String(number ?? '').replace(/\D/g, '');
  if (n && block == null && number_from == null) return { exact: Number(n) };
  const b = Number(String(block ?? '').replace(/\D/g, ''));
  if (block != null && Number.isFinite(b) && String(block).replace(/\D/g, '') !== '') {
    const lo = Math.floor(b / 100) * 100;
    return { from: lo, to: lo + 99 };
  }
  if (number_from != null && Number.isFinite(Number(number_from))) {
    const lo = Number(number_from);
    const hi = number_to != null && Number.isFinite(Number(number_to)) ? Number(number_to) : lo + 99;
    return { from: Math.min(lo, hi), to: Math.max(lo, hi) };
  }
  return null;
}

export async function findAddresses({ number, block, number_from, number_to, number_ends, suffix, street, nhood, zip, near, per_block, limit = 80 }) {
  const ends = String(number_ends ?? '').replace(/\D/g, '');
  const frag = street ? street.toUpperCase().replace(STREET_SUFFIX, '').replace(/[^A-Z0-9 ]/g, '').trim() : '';
  let range = numberRange({ number, block, number_from, number_to });
  if (!range && ends) {
    // Every number ending in these digits, in a street, neighbourhood or ZIP.
    if (!frag && !nhood && !(zip && /^\d{5}$/.test(zip))) throw new Error('number_ends needs a street, a neighborhood (nhood) or a ZIP to look in.');
    range = { from: 0, to: 99999, ends };
  }
  if (!range) {
    // A street on its own: the whole street, sampled one address per block.
    if (!frag) throw new Error('Give a house number, a street (to get one address per block along it), or a street plus a block (e.g. block 800) or a number range.');
    range = { from: 0, to: 99999, whole: true };
  }
  if (range.exact == null && !frag && !range.ends) throw new Error('A block or range search needs a street, e.g. street "Cole".');
  const extra = [];
  if (frag) extra.push(`upper(street_name) like '%${soqlStr(frag)}%'`);
  if (nhood) extra.push(`upper(nhood) like '%${soqlStr(nhood.toUpperCase())}%'`);
  if (zip && /^\d{5}$/.test(zip)) extra.push(`zip_code='${zip}'`);

  // address_number may be stored as a number or as text; try a numeric query,
  // then fall back to filtering the street's rows here.
  let res;
  if (range.exact != null) {
    try {
      res = await queryAddressRegistry([`address_number=${range.exact}`, ...extra].join(' AND '));
    } catch {
      res = await queryAddressRegistry([`address_number='${range.exact}'`, ...extra].join(' AND '));
    }
  } else if (range.whole || range.ends) {
    // Every row on the street (one per unit, so a long street runs to thousands).
    res = await queryAddressRegistry(extra.join(' AND '));
    for (let offset = 3000; res.rows.length === offset && offset < 30000; offset += 3000) {
      const more = await queryAddressRegistry(extra.join(' AND '), { offset });
      res = { ...res, rows: res.rows.concat(more.rows) };
      if (more.rows.length < 3000) break;
    }
  } else {
    try {
      res = await queryAddressRegistry([`address_number>=${range.from}`, `address_number<=${range.to}`, ...extra].join(' AND '));
    } catch {
      res = await queryAddressRegistry(extra.join(' AND '));
    }
  }

  const lo = range.exact ?? range.from;
  const hi = range.exact ?? range.to;
  let rows = res.rows.filter((r) => {
    const v = parseInt(r.address_number, 10);
    return Number.isFinite(v) && v >= lo && v <= hi && (!ends || String(v).endsWith(ends));
  });
  // "Cole" also matches "Coleridge": when the exact street exists, keep only it.
  if (frag) {
    const exactStreet = rows.filter((r) => String(r.street_name || '').toUpperCase().trim() === frag);
    if (exactStreet.length) rows = exactStreet;
  }

  const seen = new Map();
  for (const r of rows) {
    const sfx = (r.address_number_suffix || '').trim();
    if (suffix && sfx.toUpperCase() !== suffix.toUpperCase()) continue;
    const streetPart = `${titleCase(r.street_name)}${r.street_type ? ` ${titleCase(r.street_type)}` : ''}`;
    const addr = `${r.address_number}${sfx ? ` ${sfx}` : ''} ${streetPart}`;
    // "118 A Fair Oaks" is usually the lower flat or back unit of 118 Fair Oaks:
    // unless a suffix was asked for, one entry per building, under its main address.
    const key = suffix ? addr : `${r.address_number} ${streetPart}`;
    const cur = seen.get(key);
    if (cur && (cur.suffixed === false || sfx)) continue;
    const lat = parseFloat(r.latitude);
    const lng = parseFloat(r.longitude);
    const num = parseInt(r.address_number, 10);
    seen.set(key, {
      address: addr, num, side: num % 2 ? 'odd' : 'even', nhood: r.nhood || '', zip: r.zip_code || '',
      lat: Number.isFinite(lat) ? lat : null, lng: Number.isFinite(lng) ? lng : null,
      suffixed: !!sfx,
    });
  }
  let list = [...seen.values()].map(({ suffixed, ...a }) => a);
  const streetTotal = list.length;
  if (range.whole || per_block) list = onePerBlock(list, Number(per_block) === 2 ? 2 : 1);
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const r = Math.min(5000, Math.max(50, Number(near.radius_m) || (range.exact == null ? 400 : 800)));
    list = list
      .filter((a) => a.lat != null)
      .map((a) => ({ ...a, dist: Math.round(metresBetween(near, a)) }))
      .filter((a) => a.dist <= r)
      .sort((a, b) => a.dist - b.dist);
  } else if (range.exact == null) {
    list.sort((a, b) => a.num - b.num || a.address.localeCompare(b.address));
  } else {
    list.sort((a, b) => a.address.localeCompare(b.address));
  }
  const max = Math.min(200, Math.max(1, Number(limit) || 80));
  return { list, shown: list.slice(0, max), source: res.url, range, streetTotal };
}

// One address per hundred block (or one per side with perSide 2), picked near
// the middle of the block so a Street View frame there shows most of it. With
// one per block, sides alternate block by block so both get seen.
function onePerBlock(list, perSide = 1) {
  const groups = new Map();
  for (const a of list) {
    if (a.lat == null) continue;
    const street = a.address.replace(/^\S+\s+(?:(?:[A-Z]|1\/2)\s+)?/, '');
    const key = `${street}|${Math.floor(a.num / 100)}`;
    if (!groups.has(key)) groups.set(key, { street, block: Math.floor(a.num / 100) * 100, rows: [] });
    groups.get(key).rows.push(a);
  }
  const blocks = [...groups.values()].sort((x, y) => x.street.localeCompare(y.street) || x.block - y.block);
  const out = [];
  blocks.forEach((g, i) => {
    const mid = g.block + 50;
    const best = (side) =>
      g.rows.filter((a) => !side || a.side === side).sort((x, y) => Math.abs(x.num - mid) - Math.abs(y.num - mid) || x.num - y.num)[0];
    const picks = perSide === 2 ? [best('odd'), best('even')] : [best(i % 2 ? 'odd' : 'even') || best()];
    for (const p of picks) if (p) out.push({ ...p, block: g.block, blockSize: g.rows.length });
  });
  return out;
}

function titleCase(s = '') {
  return String(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

async function unitTool(input) {
  const { list, shown, source } = await buildingsWithUnit(input, metresBetween);
  const filters = ['street', 'nhood'].filter((k) => input[k]).map((k) => `${k}=${input[k]}`);
  if (input.near) filters.push(`within ${input.near.radius_m || 600} m of ${input.near.lat},${input.near.lng}`);
  const lines = shown.map((a, i) => `${i + 1}. ${a.address} — ${a.nhood || '?'} ${a.zip}${a.lat != null ? ` — ${a.lat.toFixed(6)},${a.lng.toFixed(6)}` : ''}${a.dist != null ? ` — ${a.dist} m away` : ''}`);
  const tail = list.length > shown.length ? `\n…and ${list.length - shown.length} more. Narrow with street, nhood or a smaller near radius.` : '';
  return {
    content: [txt(`${list.length} building${list.length === 1 ? '' : 's'} with a unit ${String(input.unit).toUpperCase()}${filters.length ? ` (${filters.join(', ')})` : ''}${input.near ? ', nearest first' : ''}. Source: ${source}\n${lines.join('\n')}${tail}`)],
    summary: `Found ${list.length} buildings with a unit ${String(input.unit).toUpperCase()}${filters.length ? ` (${filters.join(', ')})` : ''}`,
    ui: { kind: 'addresses', number: `unit ${String(input.unit).toUpperCase()}`, count: list.length, addresses: list.slice(0, 200).map((a) => ({ address: a.address, lat: a.lat, lng: a.lng, nhood: a.nhood })) },
  };
}

async function utilityBoxesTool({ query, neighborhood, near, show_photos, page = 1 }, ctx = {}) {
  const { boxes, mid } = await loadBoxes();
  const boxPics = [];
  let loaded = 0;
  const words = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  let list = boxes.filter((b) => {
    const hay = `${b.name} ${b.folder} ${b.artist}`.toLowerCase();
    if (words.length && !words.every((w) => hay.includes(w))) return false;
    if (neighborhood && !b.folder.toLowerCase().includes(String(neighborhood).toLowerCase().split(/[ (]/)[0])) return false;
    return true;
  });
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lng)) {
    const r = Math.min(5000, Math.max(50, Number(near.radius_m) || 800));
    list = list.filter((b) => b.lat != null).map((b) => ({ ...b, dist: Math.round(metresBetween(near, b)) })).filter((b) => b.dist <= r).sort((a, b) => a.dist - b.dist);
  }
  const groups = [...new Set(boxes.map((b) => b.folder).filter(Boolean))];
  const head = `${list.length} of ${boxes.length} Paint the City boxes match${words.length || neighborhood || near ? '' : ' (all)'}; ${list.filter((b) => b.photo).length} have a photo. Map: ${mapViewerUrl(mid)}\nNeighborhood groups: ${groups.join(', ')}`;
  const line = (b, i) => `${i + 1}. ${b.name} — ${b.folder || '?'}${b.artist ? ` — artist: ${b.artist}` : ''}${b.lat != null ? ` — ${b.lat.toFixed(6)},${b.lng.toFixed(6)}` : ''}${b.dist != null ? ` — ${b.dist} m` : ''}${b.photo ? ' — photo' : ''}`;
  const content = [];
  let summary;
  if (show_photos) {
    const withPhoto = list.filter((b) => b.photo);
    const per = 8;
    const p = Math.max(1, Math.floor(Number(page) || 1));
    const slice = withPhoto.slice((p - 1) * per, p * per);
    content.push(txt(`${head}\nPhotos ${(p - 1) * per + 1}–${(p - 1) * per + slice.length} of ${withPhoto.length}${withPhoto.length > p * per ? ` (ask for page ${p + 1} for more)` : ''}. Compare each with the submitted photo: design, colours, figures, lettering, the box's shape and surroundings.`));
    for (const [i, b] of slice.entries()) {
      try {
        const res = await fetch(photoAt(b.photo, 512), { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await normalizeForModel(Buffer.from(await res.arrayBuffer()), 512);
        content.push(txt(`Photo ${(p - 1) * per + i + 1}: ${b.name} — ${b.folder}${b.artist ? ` — artist: ${b.artist}` : ''} — ${b.lat},${b.lng}`), img(buf));
        loaded++;
        // A copy for the case page: browsers can't load these photos straight from Google.
        const src = await saveForPage(ctx.jobId, `box-${(b.name || 'box').replace(/[^\w]+/g, '-').slice(0, 40)}`, buf).catch(() => null);
        if (src) boxPics.push({ src, caption: `${b.name}${b.artist ? ` — ${b.artist}` : ''}`, link: mapsLinks({ lat: b.lat, lng: b.lng }).maps });
      } catch (e) {
        content.push(txt(`Photo ${(p - 1) * per + i + 1}: ${b.name} — couldn't load (${e.message}).`));
      }
    }
    const noPhoto = list.filter((b) => !b.photo);
    if (noPhoto.length && p === 1) content.push(txt(`Boxes in this selection without a photo (${noPhoto.length}); check them with street_view at the intersection if the photos don't match:\n${noPhoto.slice(0, 60).map(line).join('\n')}${noPhoto.length > 60 ? '\n…' : ''}`));
    summary = `Looked at ${loaded} Paint the City box photo${loaded === 1 ? '' : 's'}${loaded < slice.length ? ` (${slice.length - loaded} failed to load)` : ''}${query ? ` for "${query}"` : ''}${neighborhood ? ` in ${neighborhood}` : ''} (page ${p} of ${Math.max(1, Math.ceil(withPhoto.length / per))})`;
  } else {
    content.push(txt(`${head}\n${list.slice(0, 120).map(line).join('\n')}${list.length > 120 ? `\n…and ${list.length - 120} more; narrow with query, neighborhood or near.` : ''}`));
    summary = `Listed ${list.length} Paint the City boxes${query ? ` for "${query}"` : ''}${neighborhood ? ` in ${neighborhood}` : ''}`;
  }
  return {
    content,
    summary,
    ui: { kind: 'utility_boxes', ...(boxPics.length ? { gallery: { group: 'Paint the City map photos', items: boxPics } } : {}), count: list.length, addresses: list.slice(0, 200).filter((b) => b.lat != null).map((b) => ({ address: b.name, lat: b.lat, lng: b.lng, nhood: b.folder })) },
  };
}

// Pictures the assistant compared, saved so the case page can show them too.
async function saveForPage(jobId, name, buf) {
  if (!jobId) return null;
  const file = `${jobId}-${name}.jpg`;
  await fs.writeFile(path.join(IMAGES_DIR, file), buf);
  return `/api/cases/${jobId}/files/${encodeURIComponent(file)}`;
}

async function boxDesignsTool({ deck, query, pages, sheets }, ctx = {}) {
  const words = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  const picked = deck ? [deckFor(deck)].filter(Boolean) : BOX_DECKS;
  if (!picked.length) return { content: [txt(`Unknown deck "${deck}". Use ${BOX_DECKS.map((d) => d.id).join(', ')} or an sf.gov / sfmta.com PDF URL.`)], summary: 'Box designs: unknown deck' };

  // Skim the deck as contact sheets.
  if (sheets?.length && !pages?.length) {
    const entry = await openDeck(picked[0]);
    const total = Math.ceil(entry.pages.length / 9);
    const pics = [];
    const content = [txt(`${entry.deck.title} (${entry.deck.url}): ${entry.pages.length} pages, ${total} contact sheets of 9. Each thumbnail is labelled with its page number; open promising pages full size with pages.`)];
    const shown = [];
    for (const k of [...new Set(sheets.map((x) => Math.round(x)))].slice(0, 3)) {
      if (k < 1 || k > total) {
        content.push(txt(`Sheet ${k}: out of range (1–${total}).`));
        continue;
      }
      const first = (k - 1) * 9 + 1;
      const { jpg, pages: ns } = await contactSheet(entry, first, 9);
      const notes = ns.map((n) => `p.${n}: ${entry.pages[n - 1].text.slice(0, 90) || '(picture only)'}`).join('\n');
      content.push(txt(`Sheet ${k} (pages ${ns[0]}–${ns[ns.length - 1]}), left to right, top to bottom:\n${notes}`), img(jpg));
      shown.push(k);
      const src = await saveForPage(ctx.jobId, `${entry.deck.id}-sheet${k}`, jpg).catch(() => null);
      if (src) pics.push({ src, caption: `${entry.deck.id}, pages ${ns[0]}–${ns[ns.length - 1]}`, link: entry.deck.url });
    }
    return {
      content,
      summary: `Skimmed ${entry.deck.id} contact sheet${shown.length === 1 ? '' : 's'} ${shown.join(', ')} of ${total} (pages ${(shown[0] - 1) * 9 + 1}–${Math.min(entry.pages.length, shown[shown.length - 1] * 9)})`,
      ui: pics.length ? { kind: 'gallery', group: 'Utility-box design decks', items: pics } : undefined,
    };
  }

  // Show pages as pictures.
  if (pages?.length) {
    const entry = await openDeck(picked[0]);
    const pics = [];
    const content = [txt(`${entry.deck.title} (${entry.deck.url}), ${entry.pages.length} pages.`)];
    for (const n of [...new Set(pages.map((p) => Math.round(p)))].slice(0, 6)) {
      if (n < 1 || n > entry.pages.length) {
        content.push(txt(`Page ${n}: out of range.`));
        continue;
      }
      try {
        const png = await renderPage(entry, n, 1000);
        const jpg = await normalizeForModel(png, 1000);
        content.push(txt(`Page ${n} text: ${entry.pages[n - 1].text.slice(0, 600) || '(no text)'}`), img(jpg));
        const src = await saveForPage(ctx.jobId, `${entry.deck.id}-p${n}`, jpg).catch(() => null);
        if (src) pics.push({ src, caption: `${entry.deck.id}, page ${n}${entry.pages[n - 1].text ? `: ${entry.pages[n - 1].text.slice(0, 80)}` : ''}`, link: `${entry.deck.url}#page=${n}` });
      } catch (e) {
        content.push(txt(`Page ${n}: couldn't render (${e.message}). Text: ${entry.pages[n - 1].text.slice(0, 600)}`));
      }
    }
    return {
      content,
      summary: `Looked at box design pages ${pages.slice(0, 6).join(', ')} of ${entry.deck.id}`,
      ui: pics.length ? { kind: 'gallery', group: 'Utility-box design decks', items: pics } : undefined,
    };
  }

  // List pages, with their text.
  const blocks = [];
  const status = [];
  let matches = 0;
  for (const d of picked) {
    try {
      const entry = await openDeck(d);
      const withText = entry.pages.filter((p) => p.text.length > 20).length;
      const hits = entry.pages.filter((p) => !words.length || words.every((w) => p.text.toLowerCase().includes(w)));
      matches += hits.length;
      status.push(`${d.id} ${hits.length}/${entry.pages.length}`);
      blocks.push(`${d.id} — ${d.title} — ${entry.pages.length} pages (${withText} with text, ${Math.ceil(entry.pages.length / 9)} contact sheets) — ${d.url}\n${hits.slice(0, 150).map((p) => `  p.${p.n}: ${p.text.slice(0, words.length ? 220 : 120) || '(picture only)'}`).join('\n')}${hits.length > 150 ? '\n  …' : ''}`);
    } catch (e) {
      status.push(`${d.id} failed to open`);
      blocks.push(`${d.id} — ${d.title}: couldn't open (${e.message})`);
    }
  }
  const tip = words.length && !matches
    ? 'No page text matched. The decks are mostly pictures, so skim them instead: call box_designs with deck and sheets (e.g. [1, 2, 3]).'
    : 'Pages with little or no text are usually design mock-ups following the location page before them. Skim with sheets, or open pages (up to 6) full size.';
  return {
    content: [txt(`${blocks.join('\n\n')}\n\n${tip}`)],
    summary: `Searched the utility-box design decks${query ? ` for "${query}"` : ''} → ${matches} page${matches === 1 ? '' : 's'} (${status.join(', ')})`,
  };
}

async function parkingAreaTool(input) {
  const { areas, notes } = await rppArea(input);
  const f = (x) => x.toFixed(5);
  const blocks = areas.map((a) => {
    const n = a.blockfaces ?? a.parcels ?? 0;
    if (!n) return `Area ${a.area}: not found in the city data.`;
    const b = a.box;
    return [
      `Area ${a.area}: ${n} ${a.blockfaces != null ? 'street sides' : 'parcels'} (${a.source}).`,
      b ? `  Extent: lat ${f(b.south)}–${f(b.north)}, lng ${f(b.west)}–${f(b.east)}; center ${f(b.center.lat)},${f(b.center.lng)}.` : '',
      a.streets.length ? `  Streets: ${a.streets.slice(0, 40).join(', ')}${a.streets.length > 40 ? '…' : ''}` : '',
      a.samples.length ? `  Sample points: ${a.samples.map((p) => `${f(p.lat)},${f(p.lng)}`).join('; ')}` : '',
    ].filter(Boolean).join('\n');
  });
  return {
    content: [txt(`${blocks.join('\n')}${notes.length ? `\nNotes: ${notes.join(' | ')}` : ''}\nNext: use find_addresses near the center or sample points (with unit or number when the photo shows one), then rank and walk the candidates.`)],
    summary: `Looked up parking area${areas.length === 1 ? '' : 's'} ${areas.map((a) => `${a.area} (${a.blockfaces ?? a.parcels ?? 0})`).join(', ')}`,
  };
}

async function findAddressesTool(input, ctx = {}) {
  if (input.unit && !input.number && input.block == null && input.number_from == null) return unitTool(input);
  let { list, shown, source, range, streetTotal } = await findAddresses(input);
  // The user asked for homes only: keep the addresses the Assessor's roll lists as homes (not shops,
  // offices, hotels or a shop with flats above); the address registry itself doesn't know a building's use.
  let homesNote = '';
  if (ctx.homesOnly && list.length && (input.street || input.nhood || input.near)) {
    try {
      const { list: homes } = await findBuildings({ street: input.street, nhood: input.nhood, near: input.near, kinds: ['residential'], homes_only: true, number_ends: input.number_ends, metresBetween });
      const byNumber = (a) => homes.some((b) => {
        const pa = addrParts(a.address);
        const pb = addrParts(b.range ? `${b.range} ${b.address.replace(/^\d+[A-Z]?\s+/i, '')}` : b.address);
        return pa && pb && pa.street === pb.street && pa.lo >= pb.lo && pa.lo <= pb.hi;
      });
      const before = list.length;
      list = list.filter((a) => byNumber(a));
      shown = shown.filter((a) => list.includes(a));
      homesNote = `\nHomes only, as the user asked: left out ${before - list.length} of ${before} addresses that the Assessor's roll doesn't list as homes (shops, offices, hotels, shops with flats above, or no residential record).`;
    } catch (err) {
      homesNote = `\n(The user wants homes only, but the homes check failed: ${err.message}. Skip any address whose Street View shows a business.)`;
    }
  }
  const filters = ['street', 'nhood', 'zip'].filter((k) => input[k]).map((k) => `${k}=${input[k]}`);
  if (input.near) filters.push(`within ${input.near.radius_m || (range.exact == null ? 400 : 800)} m of ${input.near.lat},${input.near.lng}`);
  const sampled = range.whole || input.per_block;
  // A block or the neighbours pulled around a lead, not a list matched on the user's clues.
  const nearby = !sampled && range.exact == null && Boolean(input.around || input.near);
  const nearbyLabel = input.around ? `near ${String(input.around).trim().slice(0, 60)}` : `${range.from}–${range.to}${input.street ? ` ${input.street}` : ''}`;
  const what = range.exact != null
    ? `numbered ${range.exact}${input.suffix ? ` ${input.suffix}` : ''}`
    : range.ends
      ? `with a house number ending in ${range.ends}`
    : range.whole
      ? `along the whole street, one per block (of ${streetTotal} addresses)`
      : `numbered ${range.from}–${range.to}${sampled ? `, one per block (of ${streetTotal} addresses)` : ''}`;
  const head = `${list.length} San Francisco address${list.length === 1 ? '' : 'es'} ${what}${filters.length ? ` (${filters.join(', ')})` : ''}${input.near ? ', nearest first' : ''}. Source: ${source}`;
  const lines = shown.map(
    (a, i) => `${i + 1}. ${a.block != null ? `[${a.block} block, ${a.blockSize} addresses] ` : ''}${a.address} (${a.side} side) — ${a.nhood || '?'} ${a.zip}${a.lat != null ? ` — ${a.lat.toFixed(6)},${a.lng.toFixed(6)}` : ''}${a.dist != null ? ` — ${a.dist} m away` : ''}`,
  );
  const tail = list.length > shown.length ? `\n…and ${list.length - shown.length} more. Narrow with street, nhood, zip or near.` : '';
  const hint = sampled && list.length
    ? `\nEach is mid-block, so a Street View frame there shows most of that block face; sides alternate block by block. Walk them in order with street_view_walk, 8 per walk (each walk shows 8 blocks), until a block matches the photo; then call find_addresses with this street and that block to walk its buildings one by one. Pass per_block 2 to get one address on each side of every block.`
    : range.exact == null && list.length
    ? `\nOdd and even numbers are on opposite sides of the street. ${input.near ? 'Walk the nearest ones first' : 'If a source gives a point, search again with near so the list is nearest-first'}: pass up to 8 of these lat,lng to street_view_walk.`
    : '';
  return {
    content: [txt(`${head}${homesNote}\n${lines.join('\n')}${tail}${hint}`)],
    summary: `Found ${list.length} addresses ${what}${filters.length ? ` (${filters.join(', ')})` : ''}`,
    ui: {
      kind: 'addresses',
      ...(sampled ? { source: 'street', query: input.street } : nearby ? { source: 'nearby', query: nearbyLabel } : {}),
      number: range.exact != null ? String(range.exact) : range.whole ? 'street' : `${range.from}–${range.to}`,
      count: list.length,
      // All of them, not just the ones shown to the assistant, so the case page has the complete list.
      addresses: list.slice(0, 3000).map((a) => ({
        address: a.address,
        lat: a.lat,
        lng: a.lng,
        nhood: a.nhood,
        ...(sampled ? { source: 'street', name: `${a.block} block` } : nearby ? { source: 'nearby', name: nearbyLabel } : {}),
      })),
    },
  };
}

// Which tools each search option adds. Tools not listed here are always on.
export { metresBetween };

const TOOL_OPTION = { place_photos: 'placephotos', mural_archives: 'murals', hearts_sf: 'murals', area_blocks: 'sfdata', street_scan: 'streetview', street_trees: 'trees', find_buildings: 'sfdata', find_addresses: 'sfdata', find_businesses: 'sfdata', sf_open_data: 'sfdata', street_view: 'streetview', street_view_walk: 'streetview', street_sweeping: 'sweeping', parking_area: 'sweeping', utility_boxes: 'murals', box_designs: 'murals' };

export function toolDefsFor(options = {}) {
  return TOOL_DEFS.filter((t) => !TOOL_OPTION[t.name] || options[TOOL_OPTION[t.name]]);
}

// ---------- cross-reference: street trees × buildings ----------

const XREF_SUFFIX = [[/\b(STREET|ST)\.?$/, 'ST'], [/\b(AVENUE|AVE|AV)\.?$/, 'AVE'], [/\b(BOULEVARD|BLVD)\.?$/, 'BLVD'], [/\b(TERRACE|TER)\.?$/, 'TER'], [/\b(PLACE|PL)\.?$/, 'PL'], [/\b(COURT|CT)\.?$/, 'CT'], [/\b(DRIVE|DR)\.?$/, 'DR'], [/\b(LANE|LN)\.?$/, 'LN'], [/\b(ROAD|RD)\.?$/, 'RD'], [/\b(HIGHWAY|HWY)\.?$/, 'HWY']];
export function addrParts(a = '') {
  const s = String(a).replace(/\s*\(.*?\)\s*/g, ' ').replace(/,.*$/, '').replace(/\s+(#|UNIT\b|APT\b).*$/i, '').toUpperCase().replace(/\s+/g, ' ').trim();
  const m = /^(\d+)[A-Z]?(?:\s*[-–]\s*(\d+)[A-Z]?)?\s+(.+)$/.exec(s);
  if (!m) return null;
  let street = m[3].replace(/\b0+(\d)/g, '$1');
  for (const [re, to] of XREF_SUFFIX) if (re.test(street)) { street = street.replace(re, to); break; }
  return { lo: Number(m[1]), hi: m[2] ? Math.max(Number(m[1]), Number(m[2])) : Number(m[1]), street };
}

// Tree addresses that are also buildings on the other list (same street, number inside the lot's range).
export function crossReference(trees = [], buildings = []) {
  const byStreet = new Map();
  for (const b of buildings) {
    const p = addrParts(b.range ? `${b.range} ${b.address.replace(/^\d+[A-Z]?\s+/i, '')}` : b.address);
    if (!p) continue;
    if (!byStreet.has(p.street)) byStreet.set(p.street, []);
    byStreet.get(p.street).push({ ...p, b });
  }
  const out = [];
  const seen = new Set();
  for (const t of trees) {
    const p = addrParts(t.address);
    if (!p) continue;
    const hit = (byStreet.get(p.street) || []).find((x) => p.lo >= x.lo && p.lo <= x.hi);
    if (!hit || seen.has(hit.b.address)) continue;
    seen.add(hit.b.address);
    out.push({ address: hit.b.address, name: `${t.name || 'street tree'}; ${hit.b.name || 'building'}`, lat: hit.b.lat ?? t.lat, lng: hit.b.lng ?? t.lng, nhood: hit.b.nhood || t.nhood || null, source: 'both' });
  }
  return out;
}

function crossText(both, trees, buildings) {
  if (both.length) {
    return `Cross-reference: ${both.length} address${both.length === 1 ? ' is' : 'es are'} on both lists (matching street trees in front AND a building that fits). These are the strongest candidates: check them in Street View first (street_view_walk, 8 at a time) before anything else, and list them first in your findings.\n${both.slice(0, 80).map((a, i) => `${i + 1}. ${a.address} — ${a.name}${a.lat != null ? ` — ${a.lat.toFixed(6)},${a.lng.toFixed(6)}` : ''}`).join('\n')}${both.length > 80 ? `\n…and ${both.length - 80} more (all on the user's case page).` : ''}`;
  }
  return `Cross-reference: none of the ${trees.length} street-tree addresses is among the ${buildings.length} buildings that fit. The tree list covers sidewalk trees only, so a front-yard tree or clipped shrub is usually not in it: don't rely on the tree list. Fall back to the building list: walk those that fit best (street_scan along their streets, or street_view_walk), starting nearest any Lens or other lead. Don't switch to the neighbours of a weak lead unless that block is on the building list. Tell the user in your findings that the two lists didn't overlap.`;
}

export function makeHandlers(ctx) {
  let streetViews = 0;
  let placeLookups = 0;
  const placePhotoState = { next: 1, byId: new Map() };
  // The latest street-tree and building lists; once both exist, every new one is cross-referenced.
  const lists = { trees: null, buildings: null };
  const withCross = (kind, fn) => async (input) => {
    const out = await fn(input);
    if (out.ui?.kind !== 'addresses') return out;
    lists[kind] = out.ui.addresses || [];
    if (!lists.trees || !lists.buildings) return out;
    const both = crossReference(lists.trees, lists.buildings);
    out.content.push(txt(crossText(both, lists.trees, lists.buildings)));
    out.summary += ` — ${both.length ? `${both.length} on both the tree and building lists` : 'no overlap with the ' + (kind === 'trees' ? 'building' : 'tree') + ' list'}`;
    out.ui = { ...out.ui, both: both.length, addresses: [...both, ...out.ui.addresses] };
    return out;
  };
  const scanState = { scans: new Map(), pictures: 0 };
  return {
    street_scan: (input) => streetScanTool(input, ctx, scanState),
    area_blocks: areaBlocksTool,
    sf_garages: (input) => sfGaragesTool(input, ctx),
    hearts_sf: (input) => heartsTool(input, ctx),
    solved_cases: (input) => solvedCasesTool(input, ctx),
    place_photos: async (input) => {
      if (placeLookups >= config.maxPlaceLookups) {
        return { content: [txt(`The place-photo limit for this case is used up (${config.maxPlaceLookups} lookups). Work with what you have.`)], summary: 'Place-photo limit reached' };
      }
      placeLookups++;
      return placePhotosTool(input, ctx, placePhotoState);
    },
    place_photo_match: (input) => placePhotoMatchTool(input, ctx, placePhotoState),
    page_photos: (input) => pagePhotosTool(input, ctx, placePhotoState),
    mural_archives: (input) => muralArchivesTool(input, ctx, placePhotoState),
    streetViewsLeft: () => config.maxStreetViews - streetViews,
    find_addresses: (input) => findAddressesTool(input, ctx),
    find_businesses: findBusinessesTool,
    find_buildings: withCross('buildings', (input) => findBuildingsTool(ctx.homesOnly ? { ...input, homes_only: true } : input)),
    street_trees: withCross('trees', streetTreesTool),
    street_sweeping: streetSweepingTool,
    parking_area: parkingAreaTool,
    utility_boxes: (input) => utilityBoxesTool(input, ctx),
    box_designs: (input) => boxDesignsTool(input, ctx),
    street_view: async (input) => {
      if (streetViews >= config.maxStreetViews) {
        return {
          content: [txt(`Street View limit for this case reached (${config.maxStreetViews} checks). Don't request more. List the spots you still wanted to check as "unchecked" candidates so the user can open them, and submit your findings.`)],
          summary: 'Street View limit reached for this case',
        };
      }
      streetViews++;
      return streetView(input);
    },
    street_view_walk: async (input) => {
      if (streetViews + 2 > config.maxStreetViews) {
        return {
          content: [txt(`Not enough Street View checks left for a walk (${config.maxStreetViews - streetViews} left; a walk takes 2). Use street_view on the single strongest building, or list the rest as "unchecked" candidates and submit.`)],
          summary: 'Street View limit reached for this case',
        };
      }
      streetViews += 2;
      return streetViewWalk(input);
    },
    fetch_page: fetchPage,
    view_image: viewImage,
    sf_open_data: sfOpenData,
    crop_photo: async ({ x, y, w, h, why }) => {
      const buf = await cropOriginal(ctx.image.originalPath, { x, y, w, h });
      return {
        content: [txt(`Zoomed crop x=${x} y=${y} w=${w} h=${h}${why ? ` (${why})` : ''}:`), img(buf)],
        summary: `Zoomed into the photo${why ? `: ${why}` : ''}`,
        ui: { kind: 'crop', x, y, w, h, why },
      };
    },
  };
}
