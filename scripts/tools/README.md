# tools.satyam.lol

A few small tools for family, run on the media PC at home and reached through a
Cloudflare Tunnel. The ones that use the PC's compute sit behind one family
password. Like `scripts/door/`, it is a
service, not part of the static site: `scripts/` is left out of the Pages
artifact.

| path | what it does | built on |
|---|---|---|
| `/` | the hub | |
| `/dl` | save a video or its sound from YouTube, Instagram, X, Reddit…, with cobalt's settings under *more settings* | [cobalt](https://github.com/imputnet/cobalt) |
| `/sticker` | a GIF from X, or any short clip, trimmed and framed for a WhatsApp sticker | cobalt + ffmpeg |
| `/song` | a song link from one app, for every app | Spotify's page, iTunes search, YouTube |
| `/scam` | is this a scam? paste a message; it reads it and follows every link | a Cloudflare Worker (`scam/`) |
| `/pdf` | join PDFs and photos, take pages out, turn, sign, save as photos; on the PC, shrink, OCR (english + hindi) and unlock | pdf-lib and pdf.js in the browser; Ghostscript, OCRmyPDF, qpdf |
| films | Seerr, the media request page, on its own hostname | the existing Seerr container |

## How it fits together

```
phone ──https──▶ Cloudflare ─┬─ /api/scam ──▶ Worker tools-scam ──▶ the links it follows, rdap, openphish
                             └─ tunnel ──▶ cloudflared ─┬─▶ tools:3000 ──▶ cobalt:9000
                                                        └─▶ host.docker.internal:5055 (Seerr)
```

- **`app/`** is one Node server with no dependencies (`server.mjs`) plus static
  pages in `app/public/`. It is the only thing that talks to cobalt. Cobalt's
  file links are rewritten to the app's own `/tunnel`, so cobalt is never
  exposed and its `API_URL` stays internal.
- **The password** (`gate.mjs`): downloads, stickers and PDF jobs (`/api/fetch`,
  `/api/sticker/*`, `/api/pdf/*`, `/tunnel`) need `TOOLS_PASSWORD`. The first time, the page
  asks for it in a small dialog; the right answer sets an HttpOnly cookie,
  signed with `SESSION_SECRET`, that lasts six months, so each phone types it
  once. Guesses are limited (8 per address per 15 minutes, 60 an hour
  overall). Changing the password signs everyone out. At home (not through the
  tunnel) nothing is asked, and with no password set the heavy tools are
  home-only. The hub, the pages and song lookups are open; song lookups are
  limited to 20 a minute per address.
- **Stickers** (`sticker.mjs`): a WebP saved on a phone arrives in WhatsApp as
  a photo, not a sticker. What works on a phone is WhatsApp's own sticker
  maker (sticker tray → *Create*), which turns a video or GIF from the photo
  library into an animated sticker. So the page makes, by default, a short
  square silent MP4 to save to Photos; it can also make a GIF, or the finished
  WebP (512×512, under 500 KB, ten seconds at most, encoded down a frame-rate
  and quality ladder until it fits) for attaching in WhatsApp Web or desktop,
  which sends it as a sticker.
- **Download settings** (`fetchOptions` in `cobalt.mjs`): only cobalt's own
  values pass, and never `alwaysProxy` or `localProcessing`. cobalt rejects
  unknown keys, so a new setting is added there and on the page together. The
  page keeps a visitor's choices in their browser.
- **Caching**: Cloudflare gives static files a four-hour browser cache
  whatever the app says, so pages link their CSS and JS with `?v=` and a
  fingerprint of `public/`. A redeploy changes it, and every phone picks up
  the new files on its next page load.
- **Is this a scam?** (`scam/`): a Worker routed at
  `tools.satyam.lol/api/scam`, laid over the tunnel, so the page asks its own
  origin and nothing else on the hostname changes. It runs at Cloudflare rather
  than on the PC so that scam sites see Cloudflare's address, not the house's,
  and so that following a link can never reach a machine at home. `core.mjs` is
  all of it: what the words ask for (english, hindi, hinglish), each link
  followed hop by hop (redirects, meta refreshes, `location =`), whose name the
  address borrows (`BRANDS`, with `1`/`l`/`i` and the like folded together),
  `.gov.in`/`.bank.in` and the other endings only their owners can register,
  free hosts, risky endings, the domain's age from RDAP, what the landing page
  asks for, and the OpenPhish list. Each finding has a weight; 4 or more in all
  is a scam. Nothing is kept. Ten checks a minute per address. At home the
  request reaches the PC instead, which passes it to the public URL
  (`SCAM_URL`). Optionally `wrangler secret put SAFE_BROWSING_KEY` adds Google
  Safe Browsing. To deploy a change: `cd scam && npx wrangler deploy`.
- **PDFs** (`pdf.mjs`, `public/pdfkit.js`): adding, ordering, turning,
  picking, signing and saving happen in the visitor's browser, with pdf-lib and
  pdf.js. They are fetched by exact version by `vendor.sh` when the image is
  built (`public/vendor/` is not committed); run `sh vendor.sh public/vendor`
  in `app/` to try the page on a laptop. Shrinking (Ghostscript), OCR
  (OCRmyPDF; english, hindi, and turning pages the right way up) and unlocking
  (qpdf) run here as jobs: the page uploads the file, gets an id, and asks
  after it every two seconds, because Cloudflare drops a request after 100
  seconds. One job at a time; files are deleted half an hour after they're
  done; a PDF's own password travels in a header and is never stored. 95 MB at
  most (Cloudflare's limit is 100).
- **Songs** (`song.mjs`): song.link closed its free API in 2026, so matching is
  done here. Spotify links for songs from elsewhere are Spotify searches,
  because Spotify's search API needs an account.

## On the PC

Everything lives in `C:\ProgramData\Tools` (a copy of this folder, plus `.env`
and `cookies.json`, which are never committed). **Always run Docker through
`tools.ps1`**: over SSH or from a scheduled task, Docker Desktop's credential
helpers fail with "A specified logon session does not exist", and the script
hides them so anonymous pulls work.

```powershell
powershell -File C:\ProgramData\Tools\tools.ps1 up -d --build   # start or redeploy
powershell -File C:\ProgramData\Tools\tools.ps1 ps
powershell -File C:\ProgramData\Tools\tools.ps1 logs --tail 50 tools
powershell -File C:\ProgramData\Tools\tools.ps1 update          # pull, rebuild, restart, prune
```

`.env` holds `TOOLS_PASSWORD` and `SESSION_SECRET`. To change the password, edit
`TOOLS_PASSWORD` and run `tools.ps1 up -d`; everyone types the new one once.

`tools.ps1` adds the `tunnel` profile (cloudflared) once `TUNNEL_TOKEN` is in
`.env`. The scheduled task **Tools update** runs `update` every Sunday at 04:00
as `satyam` (S4U, like Docker's boot task), which keeps cobalt current; that is
how YouTube breakages get fixed. It logs to `update.log`.

To deploy a change from the Mac:

```bash
scp -r scripts/tools/app scripts/tools/compose.yml scripts/tools/tools.ps1 media-pc:/C:/ProgramData/Tools/
ssh media-pc 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\Tools\tools.ps1 up -d --build'
```

On the LAN it answers at <http://192.168.1.33:8282>.

## Cloudflare, once

satyam.lol's DNS is on Cloudflare. The tunnel, `tools`
(`30380f57-a0d9-492a-9252-7310d86c5cc6`), is locally managed: its routes live
in `cloudflared.yml` in this folder, not in the dashboard. It was made from the
Mac with Homebrew's `cloudflared` (LuLu has to allow it out; the sign-in hangs
with an i/o timeout until it does):

```bash
cloudflared tunnel login                 # open the link within ~10 minutes, pick satyam.lol
cloudflared tunnel create tools
cloudflared tunnel route dns tools tools.satyam.lol
cloudflared tunnel route dns tools films.satyam.lol
cloudflared tunnel token tools           # into the PC's .env as TUNNEL_TOKEN=
rm ~/.cloudflared/cert.pem               # it can manage the whole zone; the tunnel needs only its token
```

`.env` also has `FILMS_URL=https://films.satyam.lol`, so the hub shows the
films row. To add a hostname: sign in again, add it to `cloudflared.yml` above
the 404 line, `route dns` it, copy the file over and run `tools.ps1 up -d`.

Nothing at Cloudflare guards the films hostname: Seerr's own sign-in does.
Give each person a Seerr account (Users → import from Jellyfin, or create
local users), and keep Seerr's sign-in on.

## Cookies

`cookies.json` starts as `{}`. YouTube worked without cookies when this was set
up. If it starts refusing (`youtube is refusing right now`), or Instagram needs a
login, add cookies from a throwaway account in cobalt's
[format](https://github.com/imputnet/cobalt/blob/main/docs/examples/cookies.example.json)
and restart cobalt. Never use your main Google account's cookies.

## Known gaps

- **The phone route is untested.** WhatsApp says its sticker maker turns
  videos into moving stickers; check that the clip (and the GIF) come through
  on an iPhone and an Android phone before telling everyone.
- `/dl` with *no sound* on a silent GIF from X returns an empty file (a cobalt
  quirk; *video* works). The sticker tool asks for *video* for this reason.
- The PDF jobs, the share sheet on the PDF page and the scam page have been
  tried on a laptop, not yet on a phone.
- Jellyfin is not exposed. The plan is a router port-forward with a reverse
  proxy, once there is router access.

Tests: `node scripts/test-tools.mjs` (part of `npm test`).
