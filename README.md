# Where in San Francisco Assistant

A local web app that helps solve [r/WhereInSanFrancisco](https://www.reddit.com/r/WhereInSanFrancisco/) posts. Paste a Reddit link or drop in a photo, add any context or hunch, and the assistant:

1. **Asks Google Lens** (via SerpApi) where in San Francisco the photo was taken, and runs an exact-match reverse image search.
2. **Runs Google Cloud Vision** as a second opinion: web detection, landmarks with coordinates, and OCR for signs and artist signatures.
3. **Hands everything to Claude**, which looks at the photo, zooms into signatures and small text, and corroborates the leads:
   - checks candidate locations against **Google Street View** imagery,
   - searches the web, artists' **Instagram / Facebook** and personal sites,
   - works through the **San Francisco sources**: SF.gov (Planning, Arts Commission, Public Works, Rec & Park), DataSF open data, SF Stairways, Paint the City utility boxes, Civic Joy Fund, DigitalSF, OpenSFHistory, the street-sweeping GIS, sfmuralarts.com, SF Heritage and Art and Architecture SF.
4. **Shows the answer** with a widget per source, each linking to the page, post or Street View it came from, plus a ready-to-paste reply for the thread.

If Lens and Street View agree, the assistant stops early instead of spending searches confirming a confirmed answer. Links the assistant cites that never appeared in any search result or page it read are flagged as **Unconfirmed link**.

## Setup

Requires Node.js 20.19+ (or 22.12+).

```bash
cd ~/Documents/GitHub/Where-In-San-Francisco
npm run install:all
cp .env.example .env     # then add your keys
npm run dev              # opens on http://localhost:5173
```

`npm start` builds the client and serves everything from one port (http://localhost:3001).

## Run it like a website (no Terminal)

Run this once:

```bash
./scripts/install-service.sh
```

It installs dependencies, builds the site, and registers a background service with macOS. From then on the app is always at **http://localhost:3001** while you're logged in, so bookmark it. It restarts itself if it crashes and starts again after a reboot.

- After changing code or `.env`: `./scripts/update-service.sh`
- To stop it for good: `./scripts/uninstall-service.sh`
- Logs: `~/Library/Logs/WhereInSF/server.log`

## API keys

Only the Anthropic key is required; each other key turns on one step. The splash page shows which services are connected.

| Key | Turns on | Where to get it |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Claude investigation (required) | console.anthropic.com |
| `SERPAPI_API_KEY` | Google Lens (2 searches per case) | serpapi.com |
| `GOOGLE_CLOUD_API_KEY` | Cloud Vision | Google Cloud console, enable **Cloud Vision API** |
| `GOOGLE_MAPS_API_KEY` | Street View checks and thumbnails | Enable **Street View Static API** and **Geocoding API** (can be the same key as Vision) |
| `SOCRATA_APP_TOKEN` | Higher DataSF rate limits (optional) | data.sfgov.org developer settings |

`CLAUDE_MODEL` defaults to `claude-sonnet-5-5`; set `claude-opus-5-5` for harder cases. `MAX_AGENT_TURNS` and `MAX_WEB_SEARCHES` cap cost per case.

## How it's built

```
client/   React + Vite. Splash page, live progress over server-sent events, results widgets.
server/   Node + Express, bound to 127.0.0.1 (this Mac only).
  src/reddit.js   Resolves post, share, gallery and i.redd.it links to the image + post text
  src/image.js    Normalizes the photo, reads EXIF GPS, makes zoomed crops
  src/lens.js     Google Lens via SerpApi (URL or uploaded image)
  src/vision.js   Google Cloud Vision
  src/agent.js    Claude agent loop (web search + custom tools), prompt caching
  src/tools.js    street_view, fetch_page, view_image, crop_photo, sf_open_data, submit_findings
  src/sources.js  The San Francisco source list given to the agent
  src/prompt.js   The investigation workflow
```

Uploaded photos and finished cases are saved in `server/data/` (git-ignored) so the **Recent cases** list survives restarts.

## Notes

- Reddit sometimes blocks anonymous JSON requests. If a link fails, save the image and drop it in instead.
- Instagram and Facebook pages rarely load without a login, so the assistant relies on search-result snippets for them and says so.
- HEIC photos: export as JPEG first.
- Fetching pages refuses local-network addresses, so a web page can't steer the agent into your LAN.

## Publishing to GitHub

```bash
gh repo create slinky9andrea/Where-In-San-Francisco --private --source . --push
```

`.env` and `server/data/` are git-ignored, so keys and photos stay local.

## Credit

Vibe-coded with Claude Opus 5.5 Medium, 2026
