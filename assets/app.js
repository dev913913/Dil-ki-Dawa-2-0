(() => {
  "use strict";

  const MAX_TEXT = 600;
  const RECENT_LIMIT = 8;
  const FAV_LIMIT = 30;
  const FAV_KEY = "dkd2:favs:v1";
  const AVOID_LIMIT = 10; // the server keeps the last 10 of these
  const MAX_ATTEMPTS = 3; // songs to try before giving up on finding a playable one
  const SEARCH_BUDGET_MS = 30000; // stop starting new attempts after this long
  const CHAT_TIMEOUT_MS = 20000;
  const VIDEO_TIMEOUT_MS = 10000;
  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  const YT_ORIGIN = "https://www.youtube-nocookie.com";

  const $ = (id) => document.getElementById(id);
  const els = {
    chips: $("moodChips"),
    langChips: $("langChips"),
    eraGroup: $("eraGroup"),
    input: $("userInput"),
    count: $("charCount"),
    submit: $("submitBtn"),
    clear: $("clearBtn"),
    card: $("songCard"),
    result: $("resultBlock"),
    placeholder: $("placeholder"),
    placeholderText: $("placeholderText"),
    retry: $("retryBtn"),
    loading: $("loading"),
    loadingText: $("loadingText"),
    info: $("songInfo"),
    name: $("songName"),
    meta: $("songMeta"),
    why: $("songWhy"),
    care: $("careNote"),
    again: $("againBtn"),
    save: $("saveBtn"),
    copy: $("copyBtn"),
    play: $("playBtn"),
    share: $("shareBtn"),
    wrong: $("wrongBtn"),
    shareSite: $("shareSite"),
    toast: $("toast"),
    ytControls: $("ytControls"),
    dockControls: $("dockControls"),
    dockShare: $("dockShare"),
    yt: $("ytEmbed"),
    ytStatus: $("ytStatus"),
    ytLink: $("ytLink"),
    favSection: $("favSection"),
    favList: $("favList"),
    favStatus: $("favStatus"),
    dock: $("dock"),
    dockTitle: $("dockTitle"),
    dockSub: $("dockSub"),
    dockVideo: $("dockVideo"),
    dockLink: $("dockLink"),
    dockClose: $("dockClose"),
  };

  const DEFAULT_PLACEHOLDER = "Pick a symptom above and your song will show up here.";
  const DEFAULT_LOADING = "Mixing your dose…";

  // Same wording check as the server (api/_lib/song.js). Running it here too means
  // the support note still appears when the network or the server is down.
  const CARE_EN =
    /\b(suicid\w*|kill myself|end my life|end it all|want to die|wanna die|don'?t want to (live|be alive)|self[- ]?harm|hurt myself|khud ko (khatam|maar)\w*|jaan de\w*|marna chah\w*|mar jana chah\w*)\b/i;
  const CARE_HI = /(आत्महत्या|मरना चाह|मर जाना चाह|जान दे|खुद को खत्म|खुद को मार)/;
  /** True when the text contains a worrying phrase (English, Hinglish or Hindi). */
  const looksLikeCrisis = (text) => CARE_EN.test(text) || CARE_HI.test(text);

  let selectedMoods = [];
  let selectedLangs = [];
  let recentSongs = [];
  let currentSong = null;
  let currentVideoId = ""; // video found for the current song ("" until found)
  let currentVideoTitle = ""; // that video's own YouTube title, shown so a mismatch is easy to spot
  let currentSingerMatch = true; // false when the video's title/channel does not show the singer
  let rejectedIds = new Set(); // videos the listener marked "Wrong video?" for the current song
  let wrongOp = 0; // identifies the running "Wrong video?" lookup; changes when it should be ignored
  let currentUnchecked = false; // true for a video that came from a shared link and was never looked up
  let dockFav = null; // saved song in the dock (for its Share button)
  let dockVideoId = "";
  let inFlight = false;
  let chatController = null;
  let requestId = 0; // lets us ignore answers that arrive after Clear / a newer request
  let nowPlayingKey = ""; // favourite currently in the dock ("" when the dock is closed)
  let findingKey = ""; // favourite whose video is being looked up

  // ── tiny safe storage helpers (storage can throw in private mode) ──
  /** Reads saved songs from this browser; returns [] if storage is empty, blocked or corrupt. */
  function loadFavs() {
    try {
      const raw = JSON.parse(localStorage.getItem(FAV_KEY) || "[]");
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((f) => f && typeof f.song === "string" && f.song)
        .slice(0, FAV_LIMIT)
        .map((f) => ({
          song: String(f.song).slice(0, 120),
          singer: String(f.singer || "").slice(0, 100),
          film: String(f.film || "").slice(0, 100),
          year: String(f.year || "").slice(0, 4),
          language: String(f.language || "").slice(0, 30),
          searchQuery: String(f.searchQuery || f.song).slice(0, 150),
          videoId: VIDEO_ID.test(String(f.videoId || "")) ? String(f.videoId) : "",
        }));
    } catch {
      return [];
    }
  }

  /** Saves favourites to this browser; returns false if storage is unavailable. */
  function storeFavs(list) {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify(list));
      return true;
    } catch {
      return false;
    }
  }

  let favs = loadFavs();
  const favKey = (s) => `${s.song}|${s.singer}`.toLowerCase();

  // ── helpers ──
  /** Builds a YouTube search link for a song. */
  function ytSearchUrl(query) {
    return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  }

  /** Singer, film, year that are present, in order (used for the short saved-song line). */
  function metaParts(song) {
    return [song.singer, song.film, song.year].filter(Boolean);
  }

  /** Builds a YouTube player iframe. Only ever called with an id that passed VIDEO_ID. */
  function buildFrame(id, title, autoplay) {
    const params = new URLSearchParams({ rel: "0", playsinline: "1", enablejsapi: "1", origin: location.origin });
    if (autoplay) params.set("autoplay", "1");
    const frame = document.createElement("iframe");
    frame.src = `https://www.youtube-nocookie.com/embed/${id}?${params}`;
    frame.title = `${title} - video player`;
    frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    frame.allowFullscreen = true;
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    return frame;
  }

  /**
   * Looks up an embeddable video for a song. The server only answers with a video whose title
   * contains the song name. Resolves to { id, title }; id is "" when no matching video is found.
   */
  async function fetchVideo(song, excludeIds = []) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), VIDEO_TIMEOUT_MS);
    try {
      const params = new URLSearchParams({ q: song.searchQuery, t: song.song, s: song.singer || "", f: song.film || "" });
      const skip = excludeIds.filter((id) => VIDEO_ID.test(id)).slice(-10);
      if (skip.length) params.set("x", skip.join(","));
      const url = `/api/video?${params}`;
      const res = await fetch(url, { signal: controller.signal });
      const data = res.ok ? await res.json() : null;
      const id = data && typeof data.videoId === "string" ? data.videoId : "";
      if (!VIDEO_ID.test(id)) return { id: "", title: "", singerMatch: false };
      return {
        id,
        title: typeof data.title === "string" ? data.title.slice(0, 150) : "",
        singerMatch: data.singerMatch === true,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Shows or hides the support note. It lives outside the song area, so it also works on errors. */
  function setCare(on) {
    els.care.hidden = !on;
  }

  function setBusy(busy) {
    inFlight = busy;
    els.card.setAttribute("aria-busy", String(busy));
    els.again.disabled = busy;
    updateSubmitState();
  }

  /** Updates the "n / 600" counter. */
  function updateCharCount() {
    const n = els.input.value.length;
    els.count.textContent = `${n} / ${MAX_TEXT}`;
    els.count.classList.toggle("warn", n > MAX_TEXT * 0.87);
  }

  /** Enables the main button only when there is a mood or text and nothing is loading. */
  function updateSubmitState() {
    const hasInput = els.input.value.trim().length > 0 || selectedMoods.length > 0;
    els.submit.disabled = inFlight || !hasInput;
  }

  /** Shows a message in the song card (also used for errors). canRetry adds a Try again button right there. */
  function showPlaceholder(text, isError, canRetry) {
    els.placeholderText.textContent = text;
    els.placeholder.classList.toggle("is-error", Boolean(isError));
    els.retry.hidden = !canRetry;
    els.placeholder.style.display = "block";
  }

  /** The era radio that is currently chosen. */
  function currentEra() {
    const checked = els.eraGroup.querySelector('input[name="era"]:checked');
    return checked ? checked.value : "any";
  }

  // ── chips ──
  /** Wires a group of toggle chips; calls onChange with the list of pressed chip values. */
  function wireChips(container, valueOf, onChange) {
    container.addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip || !container.contains(chip)) return;
      chip.setAttribute("aria-pressed", String(chip.getAttribute("aria-pressed") !== "true"));
      onChange([...container.querySelectorAll('.chip[aria-pressed="true"]')].map(valueOf));
    });
  }

  wireChips(els.chips, (c) => c.textContent.trim(), (list) => {
    selectedMoods = list;
    updateSubmitState();
  });
  wireChips(els.langChips, (c) => c.dataset.lang, (list) => {
    selectedLangs = list;
  });

  /** Scrolls so the prescription box sits at the top of the screen (instantly if motion is reduced). */
  function scrollToResult() {
    const calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    els.result.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  }

  // ── find a song ──
  /** One entry for the "avoid" list: song plus singer, so the AI also varies the singers. */
  const avoidEntry = (s) => (s.singer ? `${s.song} (${s.singer})` : s.song);

  /** Cleans a song object from the server into the shape the page uses. */
  function normalizeSong(song) {
    return {
      song: String(song.song || ""),
      singer: String(song.singer || ""),
      film: String(song.film || ""),
      year: String(song.year || ""),
      language: String(song.language || ""),
      why: String(song.why || ""),
      searchQuery: String(song.searchQuery || `${song.song} ${song.singer}`).slice(0, 150),
    };
  }

  /** Asks the server for one song. Resolves to { song, needsCare } or { error, needsCare }; never throws. */
  async function askForSong(userText) {
    chatController = new AbortController();
    const timer = setTimeout(() => chatController.abort(), CHAT_TIMEOUT_MS);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selectedMoods,
          userText,
          era: currentEra(),
          languages: selectedLangs,
          avoidSongs: recentSongs.slice(-AVOID_LIMIT),
        }),
        signal: chatController.signal,
      });

      let data = null;
      try {
        data = await res.json();
      } catch {
        /* non-JSON reply, handled below */
      }
      const needsCare = Boolean(data && data.needsCare === true);

      if (res.ok && data && data.song && typeof data.song.song === "string") {
        return { song: data.song, needsCare };
      }
      if (res.status === 429) {
        return { error: "Too many requests. Please wait a minute, then try again.", needsCare };
      }
      const msg = data && typeof data.error === "string" ? data.error : null;
      return { error: msg || "Couldn't find a song right now. Try again.", needsCare };
    } catch (err) {
      return {
        error:
          err && err.name === "AbortError"
            ? "That took too long. Try again."
            : "Something went wrong. Check your connection, then try again.",
        needsCare: false,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Finds a song AND a video that really matches it. If no matching video turns up, the AI is asked
   * for a different song (up to MAX_ATTEMPTS). If every try fails, the box offers Try again right there.
   */
  async function findSong() {
    if (inFlight) return;

    const userText = els.input.value.trim().slice(0, MAX_TEXT);
    if (!userText && !selectedMoods.length) {
      showPlaceholder("Pick a symptom or write a few words first.", true, false);
      return;
    }

    const myId = ++requestId;
    let care = looksLikeCrisis(userText);
    setCare(care);
    stopMain();

    setBusy(true);
    els.placeholder.style.display = "none";
    els.retry.hidden = true;
    els.info.classList.remove("on");
    els.loadingText.textContent = DEFAULT_LOADING;
    els.loading.classList.add("on");
    scrollToResult();

    const started = Date.now();
    const skipped = []; // names of songs that had no matching video this time

    try {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (attempt > 1) {
          if (Date.now() - started > SEARCH_BUDGET_MS) break;
          els.loadingText.textContent = `Couldn't play that one. Trying another (${attempt} of ${MAX_ATTEMPTS})…`;
        }

        const got = await askForSong(userText);
        if (myId !== requestId) return; // cleared or superseded
        if (got.needsCare && !care) {
          care = true;
          setCare(true);
        }
        if (got.error) {
          showPlaceholder(got.error, true, true);
          return;
        }

        const song = normalizeSong(got.song);
        let video = { id: "", title: "", singerMatch: false };
        try {
          video = await fetchVideo(song);
        } catch {
          /* network or timeout: treated as "no video found" */
        }
        if (myId !== requestId) return;

        if (video.id) {
          showSong(song, video);
          return;
        }
        skipped.push(song.song);
        recentSongs.push(avoidEntry(song)); // so the next try, and "Try another", avoid it
        recentSongs = recentSongs.slice(-RECENT_LIMIT);
      }

      const tried = skipped.map((s) => `"${s}"`).join(", ");
      showPlaceholder(
        `I found songs for this mood but couldn't find a playable video for ${tried || "them"}. Try again for new picks.`,
        true,
        true
      );
    } finally {
      if (myId === requestId) {
        els.loading.classList.remove("on");
        setBusy(false);
      }
    }
  }

  // ── show a song (DOM only, never innerHTML, so AI text can't inject markup) ──
  /** Adds one "label / value" pair to the song details list. */
  function addMeta(label, value) {
    if (!value) return;
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    els.meta.append(dt, dd);
  }

  /** Renders a song (already matched with a video) using DOM text only, never innerHTML. */
  function showSong(song, video, { remember = true, unchecked = false } = {}) {
    rejectedIds = new Set();
    wrongOp++;
    els.wrong.disabled = false;
    currentUnchecked = unchecked;
    currentSong = song;
    currentVideoId = video.id;
    currentVideoTitle = video.title;
    currentSingerMatch = video.singerMatch !== false;

    els.name.textContent = song.song;
    els.meta.textContent = "";
    addMeta("Singer", song.singer);
    addMeta("From", song.film);
    addMeta("Year", song.year);
    addMeta("Language", song.language);

    els.why.textContent = song.why;
    els.why.hidden = !song.why;
    els.placeholder.style.display = "none"; // e.g. when a shared link opens straight on a song

    recentSongs.push(avoidEntry(song));
    recentSongs = recentSongs.slice(-RECENT_LIMIT);

    els.copy.textContent = "Copy details";
    els.play.hidden = true;
    refreshSaveButton();
    els.ytLink.href = `https://www.youtube.com/watch?v=${video.id}`;
    // Opening a shared link must never change a song the person saved themselves.
    if (remember) rememberVideo(song, video.id);
    els.info.classList.add("on");

    if (nowPlayingKey) {
      // A saved song is playing in the dock; don't interrupt it. Offer a button instead.
      els.ytStatus.textContent = "";
      els.play.hidden = false;
    } else {
      mountMain(false);
    }
  }

  // ── the player in the song card ──
  /** Removes the card player so an old video cannot keep playing out of sight. */
  function stopMain() {
    els.yt.textContent = "";
    els.yt.hidden = true;
    els.ytControls.textContent = "";
    els.ytControls.hidden = true;
    els.ytStatus.textContent = "";
    els.play.hidden = !currentVideoId || !currentSong;
  }

  /** Puts the player for the current song in the card. The dock closes so only one song plays. */
  function mountMain(autoplay) {
    if (!currentSong || !currentVideoId) return;
    closeDock();
    els.yt.textContent = "";
    const frame = buildFrame(currentVideoId, currentSong.song, autoplay);
    els.yt.appendChild(frame);
    attachControls(frame, els.ytControls);
    els.yt.hidden = false;
    els.play.hidden = true;
    let status = currentVideoTitle ? `Video: ${currentVideoTitle}` : "";
    if (currentUnchecked) {
      status = `This video came with the shared link and hasn't been checked against ${currentSong.singer || "the song"}. Tap "Wrong video?" if it sounds off.`;
    } else if (!currentSingerMatch && currentSong.singer) {
      status += `${status ? ". " : ""}The title doesn't show ${currentSong.singer}, so this may be another version. Tap "Wrong video?" if it sounds off.`;
    }
    els.ytStatus.textContent = status;
  }

  /** If the song is already saved, keep its video id so it can play later without a new search. */
  function rememberVideo(song, id) {
    const saved = favs.find((f) => favKey(f) === favKey(song));
    if (saved && saved.videoId !== id) {
      saved.videoId = id;
      storeFavs(favs);
    }
  }

  // ── favourites ──
  /** True when this song is already in favourites. */
  function isSaved(song) {
    return favs.some((f) => favKey(f) === favKey(song));
  }

  /** Syncs the Save button label with favourites. */
  function refreshSaveButton() {
    const saved = currentSong ? isSaved(currentSong) : false;
    els.save.setAttribute("aria-pressed", String(saved));
    els.save.textContent = saved ? "Saved" : "Save";
  }

  /** Adds or removes the current song from favourites. */
  function toggleSave() {
    if (!currentSong) return;
    if (isSaved(currentSong)) {
      removeFav(currentSong);
      return;
    }
    favs = [
      {
        song: currentSong.song,
        singer: currentSong.singer,
        film: currentSong.film,
        year: currentSong.year,
        language: currentSong.language,
        searchQuery: currentSong.searchQuery,
        videoId: currentVideoId,
      },
      ...favs,
    ].slice(0, FAV_LIMIT);

    if (!storeFavs(favs)) {
      els.save.textContent = "Can't save here";
      setTimeout(refreshSaveButton, 1500);
    } else {
      refreshSaveButton();
    }
    renderFavs();
  }

  /** Removes a song from favourites and closes the dock if that song was playing. */
  function removeFav(song) {
    const key = favKey(song);
    favs = favs.filter((f) => favKey(f) !== key);
    storeFavs(favs);
    if (nowPlayingKey === key) closeDock();
    refreshSaveButton();
    renderFavs();
  }

  /** Redraws the saved-songs list. The dock is separate, so playing music is never interrupted. */
  function renderFavs() {
    els.favList.textContent = "";
    els.favSection.hidden = favs.length === 0;

    favs.forEach((f) => {
      const key = favKey(f);
      const playing = key === nowPlayingKey;

      const li = document.createElement("li");
      li.className = "fav-item" + (playing ? " playing" : "");

      const text = document.createElement("div");
      text.className = "fav-text";
      const title = document.createElement("div");
      title.className = "fav-title";
      title.textContent = f.song;
      const sub = document.createElement("div");
      sub.className = "fav-sub";
      sub.textContent = metaParts(f).join(", ");
      text.append(title, sub);

      const actions = document.createElement("div");
      actions.className = "fav-actions";

      const play = document.createElement("button");
      play.type = "button";
      play.className = "mini primary";
      play.textContent = playing ? "Playing" : findingKey === key ? "Finding…" : "Play";
      play.disabled = playing || findingKey === key;
      play.setAttribute("aria-label", `Play ${f.song}`);
      play.addEventListener("click", () => playFav(f));

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mini";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${f.song} from saved songs`);
      remove.addEventListener("click", () => removeFav(f));

      const share = document.createElement("button");
      share.type = "button";
      share.className = "mini";
      share.textContent = "Share";
      share.setAttribute("aria-label", `Share ${f.song}`);
      share.addEventListener("click", () => shareSong(f, f.videoId));

      actions.append(play, share, remove);
      li.append(text, actions);
      els.favList.appendChild(li);
    });
  }

  // ── the dock: saved songs play here, on the page ──
  /** Closes the dock player and stops the music. */
  function closeDock() {
    els.dockVideo.textContent = "";
    els.dockControls.textContent = "";
    els.dockControls.hidden = true;
    els.dock.hidden = true;
    dockFav = null;
    dockVideoId = "";
    document.body.classList.remove("has-dock");
    if (nowPlayingKey) {
      nowPlayingKey = "";
      renderFavs();
    }
  }

  /** Plays a saved song in the dock. The card player stops so only one song plays at a time. */
  function openDock(fav, id) {
    stopMain();
    els.dockVideo.textContent = "";
    const frame = buildFrame(id, fav.song, true);
    els.dockVideo.appendChild(frame);
    attachControls(frame, els.dockControls);
    dockFav = fav;
    dockVideoId = id;
    els.dockTitle.textContent = fav.song;
    els.dockSub.textContent = metaParts(fav).join(", ");
    els.dockLink.href = `https://www.youtube.com/watch?v=${id}`;
    els.dock.hidden = false;
    document.body.classList.add("has-dock");
    nowPlayingKey = favKey(fav);
    els.favStatus.textContent = "";
    renderFavs();
  }

  /** Plays a saved song; looks the video up first if it was not stored. */
  async function playFav(fav) {
    if (VIDEO_ID.test(fav.videoId)) {
      openDock(fav, fav.videoId);
      return;
    }

    const key = favKey(fav);
    findingKey = key;
    els.favStatus.textContent = "";
    renderFavs();
    try {
      const { id } = await fetchVideo(fav);
      if (!id) {
        els.favStatus.textContent = `Couldn't find a video that matches "${fav.song}". Try again in a moment.`;
        return;
      }
      fav.videoId = id;
      storeFavs(favs);
      if (favs.includes(fav)) openDock(fav, id); // skip if it was removed while we searched
    } catch {
      els.favStatus.textContent = "Couldn't reach the player. Check your connection and try again.";
    } finally {
      findingKey = "";
      renderFavs();
    }
  }


  // ── big player controls (play/pause, back/forward 10s, a thick seek bar) ──
  // YouTube's own controls are tiny on a phone. The player also takes commands as messages,
  // so we add large buttons under the video. No extra script is loaded, so the strict
  // Content-Security-Policy stays as it was. If the player never answers, these controls stay
  // hidden and YouTube's own controls keep working as before.
  function fmtTime(sec) {
    const t = Math.max(0, Math.floor(Number(sec) || 0));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
  }

  /** Small DOM helper: element with a class and optional text. */
  function node(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text) n.textContent = text;
    return n;
  }

  /** Fills `host` with large controls for the player in `frame`. */
  function attachControls(frame, host) {
    host.textContent = "";
    host.hidden = true;

    let time = 0;
    let dur = 0;
    let state = -1; // YouTube states: -1 not started, 0 ended, 1 playing, 2 paused, 3 buffering
    let dragging = false;
    let ready = false;
    let tries = 0;
    let timer = 0;

    const send = (payload) => {
      try {
        if (frame.contentWindow) frame.contentWindow.postMessage(JSON.stringify(payload), YT_ORIGIN);
      } catch {
        /* player not ready yet */
      }
    };
    const command = (func, args = []) => send({ event: "command", func, args });
    const listen = () => send({ event: "listening", id: 1, channel: "widget" });

    const seekRow = node("div", "pc-seek-row");
    const cur = node("span", "pc-time", "0:00");
    const total = node("span", "pc-time", "0:00");
    const seek = node("input", "pc-seek");
    seek.type = "range";
    seek.min = "0";
    seek.max = "0";
    seek.step = "1";
    seek.value = "0";
    seek.disabled = true;
    seek.setAttribute("aria-label", "Seek in song");
    seekRow.append(cur, seek, total);

    const row = node("div", "pc-row");
    const back = node("button", "pc-btn", "−10s");
    const main = node("button", "pc-btn main", "Play");
    const fwd = node("button", "pc-btn", "+10s");
    for (const b of [back, main, fwd]) b.type = "button";
    back.setAttribute("aria-label", "Back 10 seconds");
    fwd.setAttribute("aria-label", "Forward 10 seconds");
    row.append(back, main, fwd);
    host.append(seekRow, row);

    const isPlaying = () => state === 1 || state === 3;

    function paint() {
      if (!dragging) {
        seek.max = String(Math.floor(dur));
        seek.value = String(Math.floor(time));
        cur.textContent = fmtTime(time);
      }
      total.textContent = fmtTime(dur);
      seek.disabled = !(dur > 0);
      const pct = dur > 0 ? Math.min(100, (Number(seek.value) / dur) * 100) : 0;
      seek.style.setProperty("--pct", `${pct}%`);
      main.textContent = isPlaying() ? "Pause" : state === 0 ? "Replay" : "Play";
      main.setAttribute("aria-label", main.textContent === "Pause" ? "Pause" : "Play");
    }

    function jump(to) {
      const limit = dur > 0 ? dur : Infinity;
      time = Math.min(limit, Math.max(0, to));
      command("seekTo", [time, true]);
      paint();
    }

    back.addEventListener("click", () => jump(time - 10));
    fwd.addEventListener("click", () => jump(time + 10));
    main.addEventListener("click", () => {
      if (isPlaying()) {
        command("pauseVideo");
      } else {
        if (state === 0) command("seekTo", [0, true]);
        command("playVideo");
      }
    });
    seek.addEventListener("input", () => {
      dragging = true;
      cur.textContent = fmtTime(seek.value);
    });
    seek.addEventListener("change", () => {
      dragging = false;
      jump(Number(seek.value));
    });

    function stop() {
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
    }

    function onMessage(e) {
      if (!frame.isConnected) return stop(); // the player was replaced or closed
      if (e.source !== frame.contentWindow || e.origin !== YT_ORIGIN) return;
      let d = e.data;
      if (typeof d === "string") {
        try {
          d = JSON.parse(d);
        } catch {
          return;
        }
      }
      if (!d || typeof d !== "object") return;

      if (d.event === "onStateChange" && typeof d.info === "number") {
        state = d.info;
      } else if (d.info && typeof d.info === "object") {
        if (Number.isFinite(d.info.currentTime)) time = d.info.currentTime;
        if (Number.isFinite(d.info.duration) && d.info.duration > 0) dur = d.info.duration;
        if (Number.isFinite(d.info.playerState)) state = d.info.playerState;
      } else {
        return;
      }
      if (!ready) {
        ready = true;
        host.hidden = false;
        clearInterval(timer);
      }
      paint();
    }

    window.addEventListener("message", onMessage);
    // Say hello until the player answers (it may still be loading), then give up quietly.
    frame.addEventListener("load", () => {
      listen();
      timer = setInterval(() => {
        if (ready || !frame.isConnected || ++tries > 20) return stop();
        listen();
      }, 500);
    });
  }

  // ── sharing ──
  /** Short pop-up message at the bottom of the screen. */
  let toastTimer = 0;
  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2600);
  }

  /** Opens the phone's share sheet when there is one; otherwise copies the link. */
  async function shareLink({ title, text, url }) {
    if (navigator.share) {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return; // the person closed the share sheet
      }
    }
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      toast("Link copied. Paste it in any chat.");
    } catch {
      window.prompt("Copy this link to share:", url);
    }
  }

  /** The link people open. /s serves a preview (title, picture) to chat apps, then opens the song. */
  function songShareUrl(song, id) {
    const p = new URLSearchParams({ t: song.song.slice(0, 120) });
    if (song.singer) p.set("a", song.singer.slice(0, 100));
    if (song.film) p.set("f", song.film.slice(0, 100));
    if (VIDEO_ID.test(id || "")) p.set("v", id);
    return `${location.origin}/s?${p}`;
  }

  /** Shares one song (the one on the card, a saved one, or the one in the dock). */
  function shareSong(song, id) {
    if (!song) return;
    const by = song.singer ? ` by ${song.singer}` : "";
    return shareLink({
      title: `${song.song}${by}`,
      text: `🎵 "${song.song}"${by}. A song prescribed by Dil Ki Dawa 2.0.`,
      url: songShareUrl(song, id),
    });
  }

  function shareSite() {
    return shareLink({
      title: "Dil Ki Dawa 2.0",
      text: "Tell it how you feel and it prescribes a song. Every feeling has a song.",
      url: `${location.origin}/s`,
    });
  }

  /** "Wrong video?" asks for the next best video for the same song. */
  async function tryOtherVideo() {
    if (!currentSong || !currentVideoId) return;
    const mine = requestId;
    const song = currentSong;
    rejectedIds.add(currentVideoId);
    const op = ++wrongOp;
    const owns = () => op === wrongOp && mine === requestId && song === currentSong;
    els.wrong.disabled = true;
    els.ytStatus.textContent = "Looking for another video…";
    try {
      const video = await fetchVideo(song, [...rejectedIds]);
      if (!owns()) return; // the person moved on
      if (!video.id) {
        els.ytStatus.textContent = "No other matching video found for this song.";
        return;
      }
      currentVideoId = video.id;
      currentVideoTitle = video.title;
      currentSingerMatch = video.singerMatch;
      currentUnchecked = false;
      els.ytLink.href = `https://www.youtube.com/watch?v=${video.id}`;
      rememberVideo(song, video.id);
      mountMain(true);
    } catch {
      if (owns()) els.ytStatus.textContent = "Couldn't look for another video. Check your connection.";
    } finally {
      if (owns()) els.wrong.disabled = false;
    }
  }

  /** Opens a song from a shared link (/?t=...&a=...&v=...), then tidies the address bar. */
  async function openSharedSong() {
    const q = new URLSearchParams(location.search);
    const t = (q.get("t") || "").trim().slice(0, 120);
    if (!t) return;
    const singer = (q.get("a") || "").trim().slice(0, 100);
    const film = (q.get("f") || "").trim().slice(0, 100);
    const id = q.get("v") || "";
    history.replaceState(null, "", location.pathname);

    const song = normalizeSong({
      song: t,
      singer,
      film,
      why: "Someone shared this song with you.",
      searchQuery: [t, singer, film].filter(Boolean).join(" ").slice(0, 150),
    });

    if (VIDEO_ID.test(id)) {
      showSong(song, { id, title: "", singerMatch: false }, { remember: false, unchecked: true });
      scrollToResult();
      return;
    }

    const mine = ++requestId;
    setBusy(true);
    els.placeholder.style.display = "none";
    els.loadingText.textContent = "Opening the shared song…";
    els.loading.classList.add("on");
    scrollToResult();
    try {
      const video = await fetchVideo(song);
      if (mine !== requestId) return;
      if (video.id) showSong(song, video, { remember: false });
      else showPlaceholder(`Couldn't find a playable video for "${t}". Pick a symptom to get a new song.`, true, false);
    } catch {
      if (mine === requestId) showPlaceholder("Couldn't open the shared song. Check your connection.", true, false);
    } finally {
      if (mine === requestId) {
        els.loading.classList.remove("on");
        setBusy(false);
      }
    }
  }

  // Keep the page from hiding behind the player: reserve exactly as much room as the dock takes.
  if ("ResizeObserver" in window) {
    new ResizeObserver(() => {
      const px = els.dock.hidden ? 0 : Math.ceil(els.dock.offsetHeight) + 28;
      document.documentElement.style.setProperty("--dock-h", `${px}px`);
    }).observe(els.dock);
  }

  // ── clear / copy ──
  /** Resets the form and result, and cancels any request still running. Saved-song music keeps playing. */
  function clearAll() {
    requestId++; // invalidates anything still in flight
    if (chatController) chatController.abort();

    els.input.value = "";
    document.querySelectorAll("#moodChips .chip, #langChips .chip").forEach((c) => {
      c.setAttribute("aria-pressed", "false");
    });
    const anyEra = els.eraGroup.querySelector('input[value="any"]');
    if (anyEra) anyEra.checked = true;
    selectedMoods = [];
    selectedLangs = [];
    recentSongs = [];
    currentSong = null;
    currentVideoId = "";
    currentVideoTitle = "";
    rejectedIds = new Set();
    wrongOp++;
    els.wrong.disabled = false;

    els.info.classList.remove("on");
    els.loading.classList.remove("on");
    stopMain();
    setCare(false);
    showPlaceholder(DEFAULT_PLACEHOLDER, false, false);

    setBusy(false);
    updateCharCount();
  }

  /** Copies "Song, Singer (Film, Year)" to the clipboard. */
  async function copySong() {
    if (!currentSong) return;
    const line = `${currentSong.song} by ${currentSong.singer || "unknown singer"} (${currentSong.film || "unknown film"}, ${currentSong.year || "unknown year"})`;
    try {
      await navigator.clipboard.writeText(line);
      els.copy.textContent = "Copied";
    } catch {
      els.copy.textContent = "Couldn't copy";
    }
    setTimeout(() => {
      els.copy.textContent = "Copy details";
    }, 1400);
  }

  // ── wire up ──
  els.submit.addEventListener("click", findSong);
  els.retry.addEventListener("click", findSong);
  els.again.addEventListener("click", findSong);
  els.clear.addEventListener("click", clearAll);
  els.save.addEventListener("click", toggleSave);
  els.copy.addEventListener("click", copySong);
  els.play.addEventListener("click", () => mountMain(true));
  els.dockClose.addEventListener("click", closeDock);
  els.share.addEventListener("click", () => shareSong(currentSong, currentVideoId));
  els.wrong.addEventListener("click", tryOtherVideo);
  els.shareSite.addEventListener("click", shareSite);
  els.dockShare.addEventListener("click", () => shareSong(dockFav, dockVideoId));

  els.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      findSong();
    }
  });
  els.input.addEventListener("input", () => {
    updateCharCount();
    updateSubmitState();
  });

  renderFavs();
  updateCharCount();
  updateSubmitState();
  openSharedSong();
})();
