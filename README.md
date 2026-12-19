# Dil Ki Dawa 2.0

Tell it how you feel and it prescribes a song: new or old, in any Indian language.

> Every feeling has a song. (हर एहसास का एक गाना होता है।)

The original, classic-Hindi-only version is still live: https://dil-ki-dawa.vercel.app/

## What is new in 2.0
- **All eras, all languages.** Pick an era (any, 2015 to now, 2000 to 2014, 90s, classics) and any Indian languages (Hindi, Punjabi, Tamil, Telugu, Malayalam, Kannada, Bengali, Marathi). Leave them empty for a mix.
- **New look.** A pharmacy-prescription theme: moods are symptoms, era and language are the dose, and the song arrives on a prescription slip.
- **Saved songs play on the page.** The video id is stored with each saved song, so Play opens a player on this page. No jump to YouTube. Only one song plays at a time.
- A Nietzsche quote, a link to the original, and a link to the creator's portfolio.

## Player, sharing and previews
- **Big player controls.** Under every video: a thick seek bar, large -10s / +10s and Play/Pause buttons. They talk to YouTube's player through messages, so no extra script is loaded and the CSP is unchanged. If the player never answers, they stay hidden and YouTube's own controls still work. The video box is taller on phones.
- **Share.** Share buttons on the song card, every saved song and the player, plus a round share icon at the top for the whole site. On phones it opens the share sheet; elsewhere it copies the link.
- **Previews.** Shared links look like `/s?t=...&a=...&v=...` (served by `api/share.js`). Chat apps read the title and the video thumbnail from it, then visitors land on the song. `/s` alone previews the site (`assets/og.png`).
- **Right singer.** A video must now show the singer, the film, or come from an official label channel, not just the song name. Singer-confirmed videos win. If the title does not show the singer, the page says so, and **Wrong video?** finds the next best one.

## How it is built
- Plain HTML, CSS, JavaScript (no build step)
- `api/chat.js`: validates input, asks Gemini (then Groq as backup), checks the answer
- `api/video.js`: finds an embeddable YouTube video, cached at the CDN
- `api/share.js`: preview page for shared links (route `/s`)
- `api/_lib/`: shared code (input rules, prompt, parsing, rate limit)
- `vercel.json`: security headers (CSP and more)

Era and language are checked against fixed lists on the server, so nothing free-form from those controls reaches the AI prompt.

## Deploy (Vercel)
Create a NEW Vercel project from this folder (so the original keeps running), then set these under Settings > Environment Variables:

| Name | Needed? | What for |
|---|---|---|
| `GEMINI_API_KEY` | one of these two | main AI |
| `GROQ_API_KEY` | one of these two | backup AI |
| `YOUTUBE_API_KEY` | recommended | reliable video search (YouTube Data API v3) |
| `GEMINI_MODELS` | optional | e.g. `gemini-2.5-flash,gemini-2.5-flash-lite` |
| `GROQ_MODEL` | optional | default `llama-3.1-8b-instant` |

You can reuse the same keys as the original project.

## Before you go public (5-minute checklist)
1. **Keys live only in Vercel env vars.** Never put them in the code or the zip. `.env` is git-ignored.
2. **Turn on Vercel Firewall rate limiting** for `/api/*` (for example 20 requests per minute per IP). The built-in limiter is per server instance, so it is only a first layer.
3. **Cap spending on every key:** set a quota or budget on the Gemini and Groq keys, and in Google Cloud restrict the YouTube key to "YouTube Data API v3" only.
4. If you use a Git repo, keep it free of `.env` files before pushing.

## Safety built in
- No `innerHTML`, `eval` or inline scripts. AI text is shown as plain text only.
- Strict Content-Security-Policy: only this site's own scripts run, and only YouTube's privacy-friendly player can be embedded.
- Extra headers: no framing (clickjacking), HSTS, no MIME sniffing, camera/mic/location blocked.
- Video ids are checked (11 safe characters) before any player is created. Saved songs are re-checked when loaded.
- Inputs are length-limited and cleaned. Era and language come from fixed lists. User text is treated as data, never as instructions.
- External links use `noopener noreferrer`. The site has no accounts, no cookies of its own and no analytics. Saved songs stay in the visitor's browser.

## Tests
```
npm test
```

## Author
Dev Kumar. Portfolio: https://dev-portfolio-3000.vercel.app/
