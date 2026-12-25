(() => {
  const episodes = Array.isArray(window.NARUTO_EPISODES) ? window.NARUTO_EPISODES : [];
  const listEl = document.getElementById("episode-list");
  const readerEl = document.getElementById("reader");
  const countEl = document.getElementById("episode-count");
  const searchEl = document.getElementById("episode-search");
  const guestFilterEl = document.getElementById("guest-filter");
  const vaBtn = document.getElementById("toggle-va-mode");
  const themeBtn = document.getElementById("toggle-theme");
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxCaption = document.getElementById("lightbox-caption");
  const lightboxClose = document.getElementById("lightbox-close");
  const countdownOverlay = document.getElementById("countdown-overlay");
  const countdownNumber = document.getElementById("countdown-number");
  const countdownCancel = document.getElementById("countdown-cancel");

  let activeId = episodes[0]?.id || null;
  let searchQuery = "";
  let selectedGuest = "";
  let highlightedChar = "";

  // In-memory voice takes keyed by episode id (never uploaded or stored on any server)
  const takesByEpisode = new Map();
  let mediaRecorder = null;
  let mediaStream = null;
  let audioCtx = null;
  let analyser = null;
  let meterRaf = null;
  let timerInterval = null;
  let elapsedMs = 0;
  let lastTick = 0;
  let recordedChunks = [];
  let recordingEpisodeId = null;

  // Countdown state
  let countdownTimer = null;
  let countdownAbort = null;

  // Teleprompter auto-scroll state
  let prompterRaf = null;
  let prompterActive = false;
  let prompterSpeed = 32; // px per second
  let prompterLastTs = 0;
  let prompterCarry = 0;
  let autoScrollOnRecord = true;

  countEl.textContent = `${episodes.length} ${episodes.length === 1 ? "Scroll" : "Scrolls"}`;

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function characterClass(name) {
    const n = name.toLowerCase();
    if (n.includes("inner sakura")) return "char-inner-sakura";
    if (n.includes("naruto")) return "char-naruto";
    if (n.includes("sasuke")) return "char-sasuke";
    if (n.includes("sakura")) return "char-sakura";
    if (n.includes("kakashi")) return "char-kakashi";
    if (n.includes("guy") || n.includes("lee")) return "char-guy";
    if (n.includes("team 7")) return "char-team7";
    return "char-guest";
  }

  function normalizeSpeakerKey(name) {
    const n = name.toLowerCase();
    if (n.includes("inner sakura") || n.includes("sakura")) return "sakura";
    if (n.includes("naruto")) return "naruto";
    if (n.includes("sasuke")) return "sasuke";
    if (n.includes("kakashi")) return "kakashi";
    if (n.includes("team 7")) return "team7";
    return n.replace(/[^a-z0-9]+/g, " ").trim();
  }

  function speakerMatchesHighlight(speaker, highlight) {
    if (!highlight) return false;
    const sKey = normalizeSpeakerKey(speaker);
    const hKey = normalizeSpeakerKey(highlight);
    if (sKey === "team7") return true;
    return sKey === hKey || speaker.toLowerCase().includes(highlight.toLowerCase());
  }

  function formatInline(text) {
    let html = escapeHtml(text);
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/\*([^*]+)\*/g, '<em class="cue">$1</em>');
    return html;
  }

  function stripMarkdownForCopy(ep) {
    const header = [
      `${ep.title}`,
      `Date: ${ep.date} | Runtime: ${ep.runtime}`,
      ep.setting ? `Setting: ${ep.setting}` : "",
      ep.cast?.length ? `Cast: ${ep.cast.join(", ")}` : "",
      "",
      "---",
      ""
    ].filter(Boolean).join("\n");

    const body = (ep.script || "")
      .split(/\r?\n/)
      .filter((line) => !/^!\[[^\]]*\]\([^)]+\)$/.test(line.trim()))
      .map((line) => line.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1"))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    return `${header}\n${body}\n`;
  }

  function formatTime(ms) {
    const totalSec = Math.floor(ms / 1000);
    const mins = String(Math.floor(totalSec / 60)).padStart(2, "0");
    const secs = String(totalSec % 60).padStart(2, "0");
    return `${mins}:${secs}`;
  }

  function pickAudioMimeType() {
    if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus"
    ];
    return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
  }

  function extensionForMime(mime) {
    if (!mime) return "webm";
    if (mime.includes("mp4")) return "m4a";
    if (mime.includes("ogg")) return "ogg";
    return "webm";
  }

  function cleanupRecorderHardware() {
    if (meterRaf) {
      cancelAnimationFrame(meterRaf);
      meterRaf = null;
    }
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
      analyser = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop());
      mediaStream = null;
    }
  }

  // Teleprompter engine
  function stopPrompter() {
    prompterActive = false;
    if (prompterRaf) {
      cancelAnimationFrame(prompterRaf);
      prompterRaf = null;
    }
    prompterLastTs = 0;
    prompterCarry = 0;
    const toggleBtn = document.querySelector('[data-role="prompter-toggle"]');
    if (toggleBtn) toggleBtn.textContent = "Start Scroll";
  }

  function startPrompter() {
    if (prompterActive) return;
    prompterActive = true;
    prompterLastTs = 0;
    prompterCarry = 0;
    const toggleBtn = document.querySelector('[data-role="prompter-toggle"]');
    if (toggleBtn) toggleBtn.textContent = "Pause Scroll";

    const step = (ts) => {
      if (!prompterActive) return;
      if (!prompterLastTs) prompterLastTs = ts;
      const dt = (ts - prompterLastTs) / 1000;
      prompterLastTs = ts;
      prompterCarry += prompterSpeed * dt;
      if (prompterCarry >= 1) {
        const px = Math.floor(prompterCarry);
        prompterCarry -= px;
        window.scrollBy(0, px);
      }
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      if (atBottom) {
        stopPrompter();
        return;
      }
      prompterRaf = requestAnimationFrame(step);
    };
    prompterRaf = requestAnimationFrame(step);
  }

  // Silent visual 3-2-1-ACTION countdown (returns Promise<boolean>)
  function runCountdown(enabled) {
    if (!enabled) return Promise.resolve(true);
    return new Promise((resolve) => {
      const steps = ["3", "2", "1", "ACTION!"];
      let idx = 0;
      countdownOverlay.hidden = false;
      countdownNumber.classList.remove("is-action");
      countdownNumber.textContent = steps[0];

      const finish = (ok) => {
        if (countdownTimer) {
          clearInterval(countdownTimer);
          countdownTimer = null;
        }
        countdownOverlay.hidden = true;
        countdownAbort = null;
        resolve(ok);
      };

      countdownAbort = () => finish(false);

      countdownTimer = setInterval(() => {
        idx += 1;
        if (idx >= steps.length) {
          finish(true);
          return;
        }
        countdownNumber.textContent = steps[idx];
        countdownNumber.classList.toggle("is-action", idx === steps.length - 1);
      }, 650);
    });
  }

  countdownCancel.addEventListener("click", () => {
    if (countdownAbort) countdownAbort();
  });

  function openLightbox(src, caption) {
    lightboxImg.src = src;
    lightboxImg.alt = caption || "";
    lightboxCaption.textContent = caption || "";
    lightbox.hidden = false;
  }

  function closeLightbox() {
    lightbox.hidden = true;
    lightboxImg.src = "";
  }

  lightboxClose.addEventListener("click", closeLightbox);
  lightbox.addEventListener("click", (e) => {
    if (e.target === lightbox) closeLightbox();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!lightbox.hidden) closeLightbox();
      if (countdownAbort) countdownAbort();
    }
    // Space bar toggles pause/resume while actively recording (when not typing in search)
    const tag = (e.target?.tagName || "").toLowerCase();
    if (e.code === "Space" && tag !== "input" && tag !== "select" && tag !== "button" && tag !== "textarea") {
      if (mediaRecorder && (mediaRecorder.state === "recording" || mediaRecorder.state === "paused")) {
        e.preventDefault();
        document.querySelector('[data-role="pause"]')?.click();
      }
    }
  });

  vaBtn.addEventListener("click", () => {
    const enabled = document.body.classList.toggle("va-mode");
    vaBtn.classList.toggle("active", enabled);
    vaBtn.textContent = enabled ? "Exit VA Mode" : "VA Read Mode";
  });

  try {
    if (localStorage.getItem("team7-theme") === "scroll") {
      document.body.classList.replace("theme-shinobi", "theme-scroll");
      themeBtn.textContent = "Night Village";
    }
  } catch (_) {}

  themeBtn.addEventListener("click", () => {
    const isScroll = document.body.classList.toggle("theme-scroll");
    document.body.classList.toggle("theme-shinobi", !isScroll);
    themeBtn.textContent = isScroll ? "Night Village" : "Scroll Paper";
    try {
      localStorage.setItem("team7-theme", isScroll ? "scroll" : "shinobi");
    } catch (_) {}
  });

  // Populate character/guest filter dropdown
  function populateGuestFilter() {
    const names = new Set();
    episodes.forEach((ep) => {
      (ep.cast || []).forEach((c) => names.add(c));
    });
    const sorted = Array.from(names).sort((a, b) => a.localeCompare(b));
    sorted.forEach((name) => {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
      guestFilterEl.appendChild(opt);
    });
  }

  function getFilteredEpisodes() {
    const q = searchQuery.trim().toLowerCase();
    return episodes.filter((ep) => {
      if (selectedGuest) {
        const hasCast = (ep.cast || []).some((c) => c.toLowerCase() === selectedGuest.toLowerCase());
        if (!hasCast) return false;
      }
      if (!q) return true;
      const haystack = [
        ep.title,
        ep.date,
        ep.setting,
        ...(ep.cast || []),
        ep.script || ""
      ].join(" ").toLowerCase();
      return haystack.includes(q);
    });
  }

  searchEl?.addEventListener("input", (e) => {
    searchQuery = e.target.value;
    renderSidebar();
  });

  guestFilterEl?.addEventListener("change", (e) => {
    selectedGuest = e.target.value;
    renderSidebar();
  });

  function applyHighlightToScript() {
    const body = readerEl.querySelector(".script-body");
    if (!body) return;
    body.classList.toggle("has-highlight", Boolean(highlightedChar));
    body.querySelectorAll(".script-line.is-dialogue").forEach((row) => {
      const speaker = row.dataset.speaker || "";
      row.classList.toggle("is-highlighted", speakerMatchesHighlight(speaker, highlightedChar));
    });
    readerEl.querySelectorAll(".cast-chip[data-char]").forEach((chip) => {
      chip.classList.toggle("active", chip.dataset.char === highlightedChar);
    });
    const resetBtn = readerEl.querySelector('[data-role="reset-highlight"]');
    if (resetBtn) resetBtn.hidden = !highlightedChar;
  }

  function buildRecorderStudio(ep) {
    const studio = document.createElement("div");
    studio.className = "va-studio";
    studio.innerHTML = `
      <div class="studio-top">
        <div class="studio-title-wrap">
          <span class="rec-dot" aria-hidden="true"></span>
          <div>
            <div class="studio-title">Voice Acting Booth</div>
            <div class="studio-status" data-role="status">Ready — press Record (Space pauses mid-take)</div>
          </div>
        </div>
        <div class="studio-controls">
          <span class="studio-timer" data-role="timer">00:00</span>
          <button type="button" class="btn btn-rec" data-role="record">Record</button>
          <button type="button" class="btn btn-pause" data-role="pause" disabled>Pause</button>
          <button type="button" class="btn btn-stop" data-role="stop" disabled>Stop</button>
        </div>
      </div>

      <div class="meter-wrap" aria-hidden="true">
        <div class="meter-bar" data-role="meter"></div>
      </div>

      <div class="prompter-row">
        <div class="prompter-left">
          <label class="toggle-label">
            <input type="checkbox" data-role="countdown-toggle" checked />
            3-2-1 Countdown
          </label>
          <label class="toggle-label">
            <input type="checkbox" data-role="autoscroll-toggle" ${autoScrollOnRecord ? "checked" : ""} />
            Auto-scroll on Record
          </label>
        </div>
        <div class="prompter-right">
          <span>Scroll speed</span>
          <input class="prompter-slider" type="range" min="12" max="90" value="${prompterSpeed}" data-role="speed-slider" aria-label="Teleprompter scroll speed" />
          <span class="speed-readout" data-role="speed-readout">${prompterSpeed}px/s</span>
          <button type="button" class="btn btn-shinobi" data-role="prompter-toggle">Start Scroll</button>
        </div>
      </div>

      <div class="studio-error" data-role="error" hidden></div>
      <div class="takes-list" data-role="takes"></div>
      <p class="studio-privacy">Takes stay only in memory for this tab. Nothing is uploaded — download your favorite take to keep it.</p>
    `;

    const statusEl = studio.querySelector('[data-role="status"]');
    const timerEl = studio.querySelector('[data-role="timer"]');
    const recordBtn = studio.querySelector('[data-role="record"]');
    const pauseBtn = studio.querySelector('[data-role="pause"]');
    const stopBtn = studio.querySelector('[data-role="stop"]');
    const meterEl = studio.querySelector('[data-role="meter"]');
    const errorEl = studio.querySelector('[data-role="error"]');
    const takesEl = studio.querySelector('[data-role="takes"]');
    const countdownToggle = studio.querySelector('[data-role="countdown-toggle"]');
    const autoScrollToggle = studio.querySelector('[data-role="autoscroll-toggle"]');
    const speedSlider = studio.querySelector('[data-role="speed-slider"]');
    const speedReadout = studio.querySelector('[data-role="speed-readout"]');
    const prompterToggle = studio.querySelector('[data-role="prompter-toggle"]');

    autoScrollToggle.addEventListener("change", () => {
      autoScrollOnRecord = autoScrollToggle.checked;
    });

    speedSlider.addEventListener("input", () => {
      prompterSpeed = Number(speedSlider.value);
      speedReadout.textContent = `${prompterSpeed}px/s`;
    });

    prompterToggle.addEventListener("click", () => {
      if (prompterActive) stopPrompter();
      else startPrompter();
    });

    const showError = (msg) => {
      errorEl.textContent = msg;
      errorEl.hidden = !msg;
    };

    const renderTakes = () => {
      const takes = takesByEpisode.get(ep.id) || [];
      takesEl.innerHTML = "";
      takes.forEach((take, index) => {
        const row = document.createElement("div");
        row.className = "take-row";
        row.innerHTML = `
          <span class="take-label">Take ${index + 1} · ${escapeHtml(take.duration)}</span>
          <audio controls preload="metadata" src="${escapeHtml(take.url)}"></audio>
          <div class="take-actions">
            <a class="btn btn-download" href="${escapeHtml(take.url)}" download="${escapeHtml(take.filename)}">Download</a>
            <button type="button" class="btn btn-del" data-role="delete">Delete</button>
          </div>
        `;
        row.querySelector('[data-role="delete"]').addEventListener("click", () => {
          URL.revokeObjectURL(take.url);
          const next = (takesByEpisode.get(ep.id) || []).filter((t) => t.url !== take.url);
          takesByEpisode.set(ep.id, next);
          renderTakes();
        });
        takesEl.appendChild(row);
      });
    };

    const updateButtons = (state) => {
      const recording = state === "recording";
      const paused = state === "paused";
      studio.classList.toggle("is-recording", recording);
      studio.classList.toggle("is-paused", paused);
      recordBtn.disabled = recording || paused;
      pauseBtn.disabled = !recording && !paused;
      stopBtn.disabled = !recording && !paused;
      pauseBtn.textContent = paused ? "Resume" : "Pause";
    };

    const startMeter = () => {
      if (!analyser) return;
      const data = new Uint8Array(analyser.fftSize);
      const tick = () => {
        if (!analyser) return;
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          const v = Math.abs(data[i] - 128) / 128;
          if (v > peak) peak = v;
        }
        const pct = Math.min(100, Math.round(peak * 220));
        meterEl.style.width = `${pct}%`;
        meterRaf = requestAnimationFrame(tick);
      };
      tick();
    };

    recordBtn.addEventListener("click", async () => {
      showError("");

      if (mediaRecorder && mediaRecorder.state !== "inactive") {
        showError("Finish your current recording before starting a new one.");
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showError("Microphone recording requires HTTPS (like GitHub Pages) or localhost.");
        return;
      }

      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (_) {
        showError("Microphone permission was denied or no mic was found. Please allow mic access and try again.");
        return;
      }

      recordBtn.disabled = true;
      const proceed = await runCountdown(countdownToggle.checked);
      if (!proceed) {
        cleanupRecorderHardware();
        recordBtn.disabled = false;
        statusEl.textContent = "Countdown cancelled";
        return;
      }

      const mimeType = pickAudioMimeType();
      try {
        mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType }) : new MediaRecorder(mediaStream);
      } catch (_) {
        cleanupRecorderHardware();
        recordBtn.disabled = false;
        showError("Your browser could not start the audio recorder.");
        return;
      }

      recordedChunks = [];
      recordingEpisodeId = ep.id;
      elapsedMs = 0;
      lastTick = Date.now();
      timerEl.textContent = "00:00";

      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
          audioCtx = new AudioContextClass();
          const source = audioCtx.createMediaStreamSource(mediaStream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          startMeter();
        }
      } catch (_) {}

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recordedChunks.push(e.data);
      };

      mediaRecorder.onstop = () => {
        stopPrompter();
        const actualMime = mediaRecorder.mimeType || mimeType || "audio/webm";
        const ext = extensionForMime(actualMime);
        const blob = new Blob(recordedChunks, { type: actualMime });
        const url = URL.createObjectURL(blob);
        const list = takesByEpisode.get(recordingEpisodeId) || [];
        const takeNum = list.length + 1;
        const safeId = (recordingEpisodeId || "team7-script").replace(/[^a-z0-9_-]/gi, "-");
        list.push({
          url,
          duration: formatTime(elapsedMs),
          filename: `team7-${safeId}-take-${takeNum}.${ext}`
        });
        takesByEpisode.set(recordingEpisodeId, list);
        recordedChunks = [];
        mediaRecorder = null;
        cleanupRecorderHardware();
        meterEl.style.width = "0%";
        if (recordingEpisodeId === ep.id) {
          statusEl.textContent = `Take ${takeNum} ready — hit Play or Download`;
          updateButtons("idle");
          renderTakes();
        }
      };

      mediaRecorder.start(250);
      statusEl.textContent = "Recording live… read your lines!";
      updateButtons("recording");
      if (autoScrollOnRecord) startPrompter();

      timerInterval = setInterval(() => {
        if (mediaRecorder && mediaRecorder.state === "recording") {
          const now = Date.now();
          elapsedMs += now - lastTick;
          lastTick = now;
          timerEl.textContent = formatTime(elapsedMs);
        }
      }, 200);
    });

    pauseBtn.addEventListener("click", () => {
      if (!mediaRecorder) return;
      if (mediaRecorder.state === "recording") {
        mediaRecorder.pause();
        stopPrompter();
        elapsedMs += Date.now() - lastTick;
        timerEl.textContent = formatTime(elapsedMs);
        statusEl.textContent = "Paused";
        meterEl.style.width = "0%";
        updateButtons("paused");
      } else if (mediaRecorder.state === "paused") {
        lastTick = Date.now();
        mediaRecorder.resume();
        statusEl.textContent = "Recording live…";
        updateButtons("recording");
        if (autoScrollOnRecord) startPrompter();
      }
    });

    stopBtn.addEventListener("click", () => {
      if (mediaRecorder && mediaRecorder.state !== "inactive") {
        if (mediaRecorder.state === "recording") {
          elapsedMs += Date.now() - lastTick;
        }
        mediaRecorder.stop();
      }
    });

    renderTakes();
    return studio;
  }

  function renderSidebar() {
    const filtered = getFilteredEpisodes();
    listEl.innerHTML = "";

    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "sidebar-empty";
      empty.textContent = "No matching scrolls found.";
      listEl.appendChild(empty);
      return;
    }

    filtered.forEach((ep) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `episode-card${ep.id === activeId ? " active" : ""}`;
      const thumb = ep.images?.[0]?.src;
      btn.innerHTML = `
        ${
          thumb
            ? `<img class="ep-thumb" src="${escapeHtml(thumb)}" alt="" loading="lazy" />`
            : `<div class="ep-thumb ep-thumb-placeholder">S7</div>`
        }
        <div class="ep-meta">
          <div class="ep-date">
            <span>${escapeHtml(ep.date)}</span>
            <span class="ep-runtime">${escapeHtml(ep.runtime)}</span>
          </div>
          <div class="ep-title">${escapeHtml(ep.title)}</div>
        </div>
      `;
      btn.addEventListener("click", () => {
        stopPrompter();
        if (mediaRecorder && mediaRecorder.state !== "inactive") {
          mediaRecorder.stop();
        }
        activeId = ep.id;
        highlightedChar = "";
        renderSidebar();
        renderEpisode(ep);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
      listEl.appendChild(btn);
    });
  }

  function renderScriptBlocks(markdown) {
    const lines = markdown.split(/\r?\n/);
    const container = document.createElement("div");
    container.className = "script-body";

    let inNotes = false;
    let notesList = [];

    const flushNotes = () => {
      if (!notesList.length) return;
      const box = document.createElement("div");
      box.className = "notes-box";
      box.innerHTML = `
        <h3>Shinobi Performance Notes</h3>
        <ul>${notesList.map((n) => `<li>${formatInline(n)}</li>`).join("")}</ul>
      `;
      container.appendChild(box);
      notesList = [];
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (/^##\s+Performance Notes/i.test(line)) {
        inNotes = true;
        continue;
      }

      if (inNotes) {
        if (line.startsWith("- ")) notesList.push(line.slice(2));
        continue;
      }

      if (line === "---") {
        const hr = document.createElement("hr");
        hr.className = "script-divider";
        container.appendChild(hr);
        continue;
      }

      const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imgMatch) {
        const caption = imgMatch[1];
        const src = imgMatch[2];
        const fig = document.createElement("figure");
        fig.className = "inline-panel";
        fig.innerHTML = `
          <img src="${escapeHtml(src)}" alt="${escapeHtml(caption)}" loading="lazy" />
          ${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}
        `;
        fig.addEventListener("click", () => openLightbox(src, caption));
        container.appendChild(fig);
        continue;
      }

      if (/^\*\*\[.*\]\*\*$/.test(line)) {
        const sfx = document.createElement("div");
        sfx.className = "sfx-line";
        sfx.textContent = line.replace(/^\*\*\[|\]\*\*$/g, "");
        container.appendChild(sfx);
        continue;
      }

      const dlgMatch = line.match(/^\*\*([^*]+)\*\*\s*(.*?):\s*(.+)$/);
      if (dlgMatch) {
        const speaker = dlgMatch[1].trim();
        const cue = dlgMatch[2].trim();
        const speech = dlgMatch[3].trim();
        const cls = characterClass(speaker);

        const row = document.createElement("div");
        row.className = `script-line is-dialogue ${cls}`;
        row.dataset.speaker = speaker;
        row.innerHTML = `
          <span class="speaker ${cls}">${escapeHtml(speaker)}</span>${
            cue ? ` <span class="cue">${formatInline(cue)}</span>` : ""
          }: <span class="speech-text">${formatInline(speech)}</span>
        `;
        container.appendChild(row);
        continue;
      }

      const p = document.createElement("div");
      p.className = "script-line";
      p.innerHTML = formatInline(line);
      container.appendChild(p);
    }

    flushNotes();
    return container;
  }

  function renderEpisode(ep) {
    if (!ep) return;
    readerEl.innerHTML = "";

    const hero = document.createElement("header");
    hero.className = "ep-hero";
    hero.innerHTML = `
      <div class="ep-kicker">
        <span class="mission-stamp">S-Rank Comedy</span>
        <span>${escapeHtml(ep.date)}</span>
        <span>·</span>
        <span class="ep-runtime">${escapeHtml(ep.runtime)}</span>
        ${ep.dayTag ? `<span>·</span><span>${escapeHtml(ep.dayTag)}</span>` : ""}
      </div>
      <h2>${escapeHtml(ep.title)}</h2>
      <p class="ep-setting">${escapeHtml(ep.setting || "")}</p>
      <div class="hero-toolbar">
        <div class="cast-row" aria-label="Click a character to highlight their lines">
          ${(ep.cast || [])
            .map(
              (c) =>
                `<button type="button" class="cast-chip ${characterClass(c)}" data-char="${escapeHtml(c)}" title="Spotlight ${escapeHtml(c)}'s lines">${escapeHtml(c)}</button>`
            )
            .join("")}
          <button type="button" class="cast-chip cast-chip-reset" data-role="reset-highlight" hidden>All Cast</button>
        </div>
        <div class="script-actions">
          <button type="button" class="btn btn-shinobi" data-role="copy-script">Copy Script</button>
          <button type="button" class="btn btn-shinobi" data-role="download-txt">Download .txt</button>
        </div>
      </div>
    `;
    readerEl.appendChild(hero);

    // Character highlighter click handlers
    hero.querySelectorAll(".cast-chip[data-char]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const name = chip.dataset.char;
        highlightedChar = highlightedChar === name ? "" : name;
        applyHighlightToScript();
      });
    });

    hero.querySelector('[data-role="reset-highlight"]').addEventListener("click", () => {
      highlightedChar = "";
      applyHighlightToScript();
    });

    // Copy & Download script buttons
    const copyBtn = hero.querySelector('[data-role="copy-script"]');
    copyBtn.addEventListener("click", async () => {
      const text = stripMarkdownForCopy(ep);
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = "Copied!";
        setTimeout(() => { copyBtn.textContent = "Copy Script"; }, 1600);
      } catch (_) {
        copyBtn.textContent = "Copy failed";
        setTimeout(() => { copyBtn.textContent = "Copy Script"; }, 1600);
      }
    });

    hero.querySelector('[data-role="download-txt"]').addEventListener("click", () => {
      const blob = new Blob([stripMarkdownForCopy(ep)], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${ep.id || "team7-script"}.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    // Sticky Voice Acting Booth (with 3-2-1 countdown & teleprompter)
    readerEl.appendChild(buildRecorderStudio(ep));

    if (Array.isArray(ep.images) && ep.images.length) {
      const label = document.createElement("div");
      label.className = "gallery-label";
      label.textContent = "Storyboard Panels (Click to enlarge)";
      readerEl.appendChild(label);

      const strip = document.createElement("div");
      strip.className = "gallery-strip";
      ep.images.forEach((img, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "gallery-thumb";
        btn.innerHTML = `
          <img src="${escapeHtml(img.src)}" alt="${escapeHtml(img.caption || `Panel ${idx + 1}`)}" loading="lazy" />
          <span>${escapeHtml(img.caption || `Panel ${idx + 1}`)}</span>
        `;
        btn.addEventListener("click", () => openLightbox(img.src, img.caption || `Panel ${idx + 1}`));
        strip.appendChild(btn);
      });
      readerEl.appendChild(strip);
    }

    readerEl.appendChild(renderScriptBlocks(ep.script || ""));
    applyHighlightToScript();

    const footer = document.createElement("footer");
    footer.className = "script-footer";
    footer.innerHTML = `
      <span>Tip: click a cast chip above to spotlight lines · Space pauses while recording</span>
      ${ep.sourceFile ? `<a href="${escapeHtml(ep.sourceFile)}" target="_blank" rel="noopener">Open Markdown script</a>` : ""}
    `;
    readerEl.appendChild(footer);
  }

  if (episodes.length) {
    populateGuestFilter();
    renderSidebar();
    renderEpisode(episodes[0]);
  }
})();
