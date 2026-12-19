import { guard } from "./_lib/guard.js";
import { clean } from "./_lib/song.js";

// GET /s?t=SONG&a=SINGER&f=FILM&v=VIDEOID   (also reachable as /api/share)
// Chat apps and social sites do not run JavaScript, so they cannot read a preview from the
// main page. This route answers with a tiny page that has the preview tags (title, text and
// image) and then sends real visitors on to the app, which opens the shared song.
// With no song in the link it is the preview page for the whole site.

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/** Escapes text for use inside HTML text and attribute values. */
export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Builds the preview page for a shared song (or for the site when no song is given). */
export function renderSharePage({ origin, t, a, f, v }) {
  const song = clean(t, 120);
  const singer = clean(a, 100);
  const film = clean(f, 100);
  const id = VIDEO_ID.test(v || "") ? v : "";

  const title = song ? `${song}${singer ? ` · ${singer}` : ""} | Dil Ki Dawa 2.0` : "दिल की दवा 2.0 — Dil Ki Dawa";
  const description = song
    ? `A song prescribed for a feeling${film ? `, from ${film}` : ""}. Tap to listen, then get one for your own mood.`
    : "Tell it how you feel and it prescribes a song: new or old, in Hindi, Punjabi, Tamil, English and more. Every feeling has a song.";
  const image = id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : `${origin}/assets/og.png`;
  const imageSize = id ? [480, 360] : [1200, 630];

  const target = new URLSearchParams();
  if (song) target.set("t", song);
  if (singer) target.set("a", singer);
  if (film) target.set("f", film);
  if (id) target.set("v", id);
  const next = song ? `/?${target}` : "/";
  const pageUrl = `${origin}/s${song ? `?${target}` : ""}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}"/>
<meta name="theme-color" content="#0d1b2a"/>
<link rel="canonical" href="${esc(pageUrl)}"/>
<meta property="og:type" content="website"/>
<meta property="og:site_name" content="Dil Ki Dawa 2.0"/>
<meta property="og:title" content="${esc(title)}"/>
<meta property="og:description" content="${esc(description)}"/>
<meta property="og:url" content="${esc(pageUrl)}"/>
<meta property="og:image" content="${esc(image)}"/>
<meta property="og:image:width" content="${imageSize[0]}"/>
<meta property="og:image:height" content="${imageSize[1]}"/>
<meta name="twitter:card" content="summary_large_image"/>
<meta name="twitter:title" content="${esc(title)}"/>
<meta name="twitter:description" content="${esc(description)}"/>
<meta name="twitter:image" content="${esc(image)}"/>
<meta http-equiv="refresh" content="0;url=${esc(next)}"/>
<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg"/>
<link rel="stylesheet" href="/assets/style.css"/>
</head>
<body>
<div class="wrap">
  <p class="notice">Opening Dil Ki Dawa… If nothing happens, <a href="${esc(next)}">tap here</a>.</p>
</div>
</body>
</html>
`;
}

export default function handler(req, res) {
  if (!guard(req, res, { method: "GET", name: "share", limit: 120, windowMs: 60_000 })) return;

  const one = (v) => (Array.isArray(v) ? v[0] : v);
  const q = req.query || {};

  // Absolute links in preview tags need our own address. Only a plain host name is trusted.
  const rawHost = String(req.headers?.["x-forwarded-host"] || req.headers?.host || "").split(",")[0].trim();
  const host = HOST.test(rawHost) ? rawHost : "";
  const proto = /^(localhost|127\.)/.test(host) ? "http" : "https";
  const origin = host ? `${proto}://${host}` : "";

  const html = renderSharePage({ origin, t: one(q.t), a: one(q.a), f: one(q.f), v: one(q.v) });
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
  return res.status(200).send(html);
}