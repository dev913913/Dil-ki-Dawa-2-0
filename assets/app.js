(() => {
  "use strict";

  const MAX_TEXT = 600;
  const RECENT_LIMIT = 8;
  const FAV_LIMIT = 30;
  const FAV_KEY = "dkd2:favs:v1";
  const CHAT_TIMEOUT_MS = 20000;
  const VIDEO_TIMEOUT_MS = 10000;
  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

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
    loading: $("loading"),
    info: $("songInfo"),
    name: $("songName"),
    meta: $("songMeta"),
    why: $("songWhy"),
    care: $("careNote"),
    again: $("againBtn"),
    save: $("saveBtn"),
    copy: $("copyBtn"),
    play: $("playBtn"),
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
    const params = new URLSearchParams({ rel: "0", playsinline: "1" });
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
  async function fetchVideo(song) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), VIDEO_TIMEOUT_MS);
    try {
      const params = new URLSearchParams({ q: song.searchQuery, t: song.song, s: song.singer || "", f: song.film || "" });
      const url = `/api/video?${params}`;
      const res = await fetch(url, { signal: controller.signal });
      const data = res.ok ? await res.json() : null;
      const id = data && typeof data.videoId === "string" ? data.videoId : "";
      if (!VIDEO_ID.test(id)) return { id: "", title: "" };
      return { id, title: typeof data.title === "string" ? data.title.slice(0, 150) : "" };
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

  /** Shows a message in the empty song card (also used for errors). */
  function showPlaceholder(text, isError) {
    els.placeholderText.textContent = text;
    els.placeholder.classList.toggle("is-error", Boolean(isError));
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
  /** Asks the server for a song using the chosen moods, era, languages and typed text. */
  async function findSong() {
    if (inFlight) return;

    const userText = els.input.value.trim().slice(0, MAX_TEXT);
    if (!userText && !selectedMoods.length) {
      showPlaceholder("Pick a symptom or write a few words first.", true);
      return;
    }

    const myId = ++requestId;
    const localCare = looksLikeCrisis(userText);
    setCare(localCare);
    stopMain();
    chatController = new AbortController();
    const timer = setTimeout(() => chatController.abort(), CHAT_TIMEOUT_MS);

    setBusy(true);
    els.placeholder.style.display = "none";
    els.info.classList.remove("on");
    els.loading.classList.add("on");
    scrollToResult();

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selectedMoods,
          userText,
          era: currentEra(),
          languages: selectedLangs,
          avoidSongs: recentSongs.slice(-RECENT_LIMIT),
        }),
        signal: chatController.signal,
      });

      let data = null;
      try {
        data = await res.json();
      } catch {
        /* non-JSON reply, handled below */
      }

      if (myId !== requestId) return; // cleared or superseded

      setCare(localCare || (data && data.needsCare === true));

      if (res.ok && data && data.song && typeof data.song.song === "string") {
        showSong(data.song);
      } else if (res.status === 429) {
        showPlaceholder("Too many requests. Please wait a minute and try again.", true);
      } else {
        const msg = data && typeof data.error === "string" ? data.error : null;
        showPlaceholder(msg || "Couldn't find a song right now. Please try again.", true);
      }
    } catch (err) {
      if (myId !== requestId) return;
      const timedOut = err && err.name === "AbortError";
      showPlaceholder(
        timedOut
          ? "That took too long. Please try again."
          : "Something went wrong. Check your connection and try again.",
        true
      );
    } finally {
      clearTimeout(timer);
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

  /** Renders a song using DOM text only (never innerHTML), then looks for its video. */
  function showSong(song) {
    currentSong = {
      song: String(song.song || ""),
      singer: String(song.singer || ""),
      film: String(song.film || ""),
      year: String(song.year || ""),
      language: String(song.language || ""),
      why: String(song.why || ""),
      searchQuery: String(song.searchQuery || `${song.song} ${song.singer}`).slice(0, 150),
    };
    currentVideoId = "";
    currentVideoTitle = "";

    els.name.textContent = currentSong.song;
    els.meta.textContent = "";
    addMeta("Singer", currentSong.singer);
    addMeta("From", currentSong.film);
    addMeta("Year", currentSong.year);
    addMeta("Language", currentSong.language);

    els.why.textContent = currentSong.why;
    els.why.hidden = !currentSong.why;

    recentSongs.push(currentSong.song);
    recentSongs = recentSongs.slice(-RECENT_LIMIT);

    els.copy.textContent = "Copy details";
    els.play.hidden = true;
    refreshSaveButton();
    els.ytLink.href = ytSearchUrl(currentSong.searchQuery);
    els.info.classList.add("on");

    loadVideo(currentSong, requestId);
  }

  // ── the player in the song card ──
  /** Removes the card player so an old video cannot keep playing out of sight. */
  function stopMain() {
    els.yt.textContent = "";
    els.yt.hidden = true;
    els.ytStatus.textContent = "";
    els.play.hidden = !currentVideoId || !currentSong;
  }

  /** Puts the player for the current song in the card. The dock closes so only one song plays. */
  function mountMain(autoplay) {
    if (!currentSong || !currentVideoId) return;
    closeDock();
    els.yt.textContent = "";
    els.yt.appendChild(buildFrame(currentVideoId, currentSong.song, autoplay));
    els.yt.hidden = false;
    els.play.hidden = true;
    els.ytStatus.textContent = currentVideoTitle ? `Video: ${currentVideoTitle}` : "";
  }

  /** Finds a video for the song; ignores the answer if a newer song replaced it. */
  async function loadVideo(song, forRequest) {
    els.yt.textContent = "";
    els.yt.hidden = true;
    els.ytStatus.textContent = "Finding the recording…";

    try {
      const { id, title } = await fetchVideo(song);
      if (forRequest !== requestId || currentSong !== song) return;

      if (!id) {
        els.ytStatus.textContent = "Couldn't find a video that matches this song. Use Open on YouTube to search for it.";
        return;
      }
      currentVideoId = id;
      currentVideoTitle = title;
      els.ytLink.href = `https://www.youtube.com/watch?v=${id}`;
      rememberVideo(song, id);

      if (nowPlayingKey) {
        // A saved song is playing in the dock; don't interrupt it. Offer a button instead.
        els.ytStatus.textContent = "";
        els.play.hidden = false;
      } else {
        mountMain(false);
      }
    } catch {
      if (forRequest !== requestId || currentSong !== song) return;
      els.ytStatus.textContent = "Couldn't load the player. Use Open on YouTube instead.";
    }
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

      actions.append(play, remove);
      li.append(text, actions);
      els.favList.appendChild(li);
    });
  }

  // ── the dock: saved songs play here, on the page ──
  /** Closes the dock player and stops the music. */
  function closeDock() {
    els.dockVideo.textContent = "";
    els.dock.hidden = true;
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
    els.dockVideo.appendChild(buildFrame(id, fav.song, true));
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

    els.info.classList.remove("on");
    els.loading.classList.remove("on");
    stopMain();
    setCare(false);
    showPlaceholder(DEFAULT_PLACEHOLDER, false);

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
  els.again.addEventListener("click", findSong);
  els.clear.addEventListener("click", clearAll);
  els.save.addEventListener("click", toggleSave);
  els.copy.addEventListener("click", copySong);
  els.play.addEventListener("click", () => mountMain(true));
  els.dockClose.addEventListener("click", closeDock);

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
})();
