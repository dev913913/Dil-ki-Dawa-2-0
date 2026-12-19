// Pure helpers that check a YouTube video really is the song we are showing.
// No network here, so everything is easy to unit-test.

const STOP = new Set(["a", "the", "of", "from", "and", "in", "on", "to"]);

// Videos that are never what a listener wants.
const HARD_BAD = /karaoke|ringtone|whatsapp status|#shorts|\bshorts\b/i;
// Other versions of a song or long compilations. Allowed, but they rank lower.
const SOFT_BAD =
  /\b(cover|remix|mashup|lofi|lo-fi|slowed|reverb|8d|instrumental|reprise|unplugged|acoustic|live|dj|trailer|teaser|reaction|jukebox|full movie|making|behind the scenes)\b/gi;
// Other-voice versions of the same song ("Female Version") are a common cause of a wrong singer.
const VERSION_BAD = /\b(female|male|sad|film|club|dance|duet|unwind|chill)\s+(version|mix)\b/i;
// Channels that are record labels or official music channels. Their titles often leave the singer out.
const LABEL_CHANNEL =
  /t[- ]?series|saregama|zee music|sony music|\btips\b|\byrf\b|yash raj|think music|aditya music|lahari|speed records|times music|eros|vevo|universal music|warner|junglee|white hill|ptc|official|jiocinema|jiosaavn|t series/i;
const OFFICIAL_HINT =
  /official|full song|video song|lyrical|t-series|saregama|zee music|sony music|tips|yrf|think music|aditya music|lahari|speed records|times music/i;

/** Turns "&amp;" and "&#39;" in YouTube titles back into plain characters. */
export function decodeEntities(text) {
  return String(text ?? "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Lowercases, drops accents and punctuation, keeps letters (any script) and digits. */
export function normalize(text) {
  if (typeof text !== "string") return "";
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Hindi names are spelled many ways in English ("kesariya", "kesaria", "keshariya"), so we compare loosely.
const canon = (t) => t.replace(/(.)\1+/g, "$1");

function oneEdit(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1); // one letter changed
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.slice(i) === long.slice(i + 1); // one letter added or removed
}

function tokenHit(token, others) {
  const c = canon(token);
  for (const o of others) {
    const d = canon(o);
    if (d === c) return true;
    if (c.length >= 5 && d.length >= 5 && oneEdit(c, d)) return true;
  }
  return false;
}

/** Words of the song name that a matching video title must contain. Ignores "(From ...)" notes. */
export function songTokens(song) {
  const bare = String(song || "").replace(/\([^)]*\)|\[[^\]]*\]/g, " ");
  const all = normalize(bare).split(" ").filter(Boolean);
  const useful = all.filter((t) => !STOP.has(t) && (t.length >= 2 || /\d/.test(t)));
  return useful.length ? useful : all;
}

/**
 * Decides whether a video is the wanted song.
 * video: { title, channel }   wanted: { song, singer, film }
 * Returns { ok, score }. ok needs at least 3 of 4 song words in the video title.
 */
export function scoreVideo(video, wanted) {
  const songToks = songTokens(wanted?.song);
  if (!songToks.length) return { ok: false, score: 0 };

  const titleTokens = normalize(video?.title || "").split(" ").filter(Boolean);
  const channelTokens = normalize(video?.channel || "").split(" ").filter(Boolean);
  const raw = `${video?.title || ""} ${video?.channel || ""}`;
  const wantedText = normalize(`${wanted.song || ""} ${wanted.film || ""}`);

  if (HARD_BAD.test(raw) && !HARD_BAD.test(String(wanted.song || ""))) return { ok: false, score: 0 };

  const matched = songToks.filter((t) => tokenHit(t, titleTokens)).length;
  const frac = matched / songToks.length;
  let score = frac * 10;

  // The singer is a bonus, not a must: label channels often leave the singer out of the title.
  // Each singer is checked as a whole name: "Arijit Singh" needs both words, so a shared
  // surname ("Sonu Singh") is not enough.
  const singerNames = String(wanted.singer || "")
    .split(/[,&]|\band\b|\bfeat\.?\b|\bft\.?\b/i)
    .map((s) => normalize(s).split(" ").filter((t) => t.length >= 2))
    .filter((toks) => toks.length > 0);
  const singerHit = singerNames.some((toks) =>
    toks.every((t) => tokenHit(t, titleTokens) || tokenHit(t, channelTokens))
  );
  if (singerHit) score += 3;

  const filmToks = normalize(String(wanted.film || ""))
    .split(" ")
    .filter((t) => t.length >= 4 && !songToks.includes(t));
  const filmHit =
    filmToks.length > 0 && filmToks.filter((t) => tokenHit(t, titleTokens)).length / filmToks.length >= 0.5;
  if (filmHit) score += 1.5;
  const labelChannel = LABEL_CHANNEL.test(String(video?.channel || ""));

  if (OFFICIAL_HINT.test(raw)) score += 1;

  const seen = new Set();
  for (const m of raw.match(SOFT_BAD) || []) {
    const word = m.toLowerCase();
    if (!seen.has(word) && !wantedText.includes(word)) {
      seen.add(word);
      score -= 4;
    }
  }

  if (VERSION_BAD.test(raw) && !VERSION_BAD.test(String(wanted.song || ""))) score -= 4;

  // "confident" = something besides the song name points at the right recording: the singer,
  // the film, or an official label channel. A title match alone can be a stranger's re-upload.
  const confident = singerHit || filmHit || labelChannel;
  return { ok: frac >= 0.75, score, singerHit, filmHit, confident };
}

/** True when a video title is really the named song (see scoreVideo for the rules). */
export function titleMatches(songName, title) {
  if (typeof songName !== "string" || typeof title !== "string" || !songName || !title) return false;
  return scoreVideo({ title }, { song: songName }).ok;
}

/**
 * Picks the best-matching video from search results (best-ranked first), or null when none fit.
 * `wanted` is a song name or { song, singer, film }. With no song name it returns the first result.
 * A little weight goes to YouTube's own ranking so ties keep the top result.
 *
 * When the singer or film is known, the song name alone is not enough: a video must also show the
 * singer, the film, or come from an official label channel. Videos that show the singer always win
 * over ones that do not. The returned video carries `singerMatch` so the page can say so.
 */
export function pickBest(candidates, wanted) {
  const list = Array.isArray(candidates) ? candidates : [];
  const want = typeof wanted === "string" ? { song: wanted } : wanted || {};
  if (!want.song) return list[0] || null;
  const strict = Boolean(want.singer || want.film);

  let best = null;
  let bestRank = -Infinity;
  list.forEach((c, i) => {
    const r = scoreVideo(c, want);
    if (!r.ok) return;
    if (strict && !r.confident) return;
    // Singer-confirmed videos sit in a higher tier than everything else.
    const rank = r.score - i * 0.15 + (r.singerHit ? 100 : 0);
    if (rank > bestRank) {
      best = { ...c, singerMatch: r.singerHit };
      bestRank = rank;
    }
  });
  return best;
}
