import test from "node:test";
import assert from "node:assert/strict";
import handler, { esc, renderSharePage } from "../api/share.js";
import { pickBest, scoreVideo } from "../api/_lib/match.js";

function fakeRes() {
  const r = { headers: {}, code: 200, body: null };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  return r;
}
let ip = 0;
const get = (query, host = "dkd.example.com") => {
  const res = fakeRes();
  handler({ method: "GET", headers: { host, "x-real-ip": `7.7.7.${++ip}` }, query }, res);
  return res;
};

// ── share page ──
test("share page carries the song title, thumbnail and a redirect into the app", () => {
  const res = get({ t: "Kesariya", a: "Arijit Singh", f: "Brahmastra", v: "AbCdEfGhIjK" });
  assert.equal(res.code, 200);
  assert.match(res.headers["Content-Type"], /text\/html/);
  assert.match(res.body, /og:title" content="Kesariya · Arijit Singh/);
  assert.match(res.body, /og:image" content="https:\/\/i\.ytimg\.com\/vi\/AbCdEfGhIjK\/hqdefault\.jpg"/);
  assert.match(res.body, /og:url" content="https:\/\/dkd\.example\.com\/s\?/);
  // No meta-refresh: some crawlers follow it and read the home page instead of this preview.
  assert.equal(/http-equiv="refresh"/i.test(res.body), false);
  assert.match(res.body, /<script src="\/assets\/go\.js" defer><\/script>/);
  assert.match(res.body, /href="\/\?t=Kesariya&amp;a=Arijit\+Singh&amp;f=Brahmastra&amp;v=AbCdEfGhIjK"/);
});

test("share page for the whole site uses the site picture and goes to the home page", () => {
  const res = get({});
  assert.match(res.body, /og:image" content="https:\/\/dkd\.example\.com\/assets\/og\.png"/);
  assert.match(res.body, /href="\/"/);
});

test("share page cannot be used to inject markup", () => {
  const res = get({ t: '"><script>alert(1)</script>', a: "<img src=x onerror=alert(1)>", v: "not-an-id" });
  assert.equal(/<script(?! src="\/assets\/go\.js" defer>)/i.test(res.body), false);
  assert.equal(/<img/i.test(res.body), false);
  assert.equal(res.body.includes("ytimg.com"), false); // a bad video id is ignored
});

test("share page ignores a hostile Host header and only answers GET", () => {
  const res = get({ t: "x" }, 'evil.com"><script>');
  assert.equal(/<script(?! src="\/assets\/go\.js" defer>)/i.test(res.body), false);
  assert.equal(res.body.includes("evil.com"), false);
  const post = fakeRes();
  handler({ method: "POST", headers: { host: "a.b", "x-real-ip": "7.7.7.250" }, query: {} }, post);
  assert.equal(post.code, 405);
});

test("esc handles all five special characters", () => {
  assert.equal(esc(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.equal(renderSharePage({ origin: "", t: "" }).includes("Dil Ki Dawa"), true);
});

// ── singer must really match (the "right title, wrong singer" bug) ──
const want = { song: "Tum Hi Ho", singer: "Arijit Singh", film: "Aashiqui 2" };

test("a same-title upload by a stranger is rejected when nothing else points at the right recording", () => {
  const c = [{ id: "aaaaaaaaaaa", title: "Tum Hi Ho (Lyrics)", channel: "Random Uploads" }];
  assert.equal(pickBest(c, want), null);
});

test("the singer-confirmed video beats a higher-ranked one without the singer", () => {
  const c = [
    { id: "aaaaaaaaaaa", title: "Tum Hi Ho - Aashiqui 2 (Female Version)", channel: "Some Channel" },
    { id: "bbbbbbbbbbb", title: "Tum Hi Ho Full Song | Arijit Singh", channel: "Fan Channel" },
  ];
  const pick = pickBest(c, want);
  assert.equal(pick.id, "bbbbbbbbbbb");
  assert.equal(pick.singerMatch, true);
});

test("an official label upload is accepted even when the title leaves the singer out, and is flagged", () => {
  const c = [{ id: "ccccccccccc", title: "Tum Hi Ho Video Song", channel: "T-Series" }];
  const pick = pickBest(c, want);
  assert.equal(pick.id, "ccccccccccc");
  assert.equal(pick.singerMatch, false);
});

test("female/male version markers lower a video's score", () => {
  const plain = scoreVideo({ title: "Tum Hi Ho - Aashiqui 2", channel: "T-Series" }, want).score;
  const alt = scoreVideo({ title: "Tum Hi Ho - Aashiqui 2 (Female Version)", channel: "T-Series" }, want).score;
  assert.ok(alt < plain);
});

test("with no singer or film known, the song name alone still works", () => {
  const c = [{ id: "ddddddddddd", title: "Tum Hi Ho", channel: "Anyone" }];
  assert.equal(pickBest(c, "Tum Hi Ho").id, "ddddddddddd");
});

test("a shared surname alone does not confirm the singer", () => {
  const c = [{ id: "eeeeeeeeeee", title: "Tum Hi Ho - Sonu Singh", channel: "Fan Channel" }];
  assert.equal(pickBest(c, want), null);
  const ok = [{ id: "fffffffffff", title: "Tum Hi Ho - Arijit Singh", channel: "Fan Channel" }];
  assert.equal(pickBest(ok, want).singerMatch, true);
});
