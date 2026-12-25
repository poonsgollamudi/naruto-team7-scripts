(() => {
  const episodes = Array.isArray(window.NARUTO_EPISODES) ? window.NARUTO_EPISODES : [];
  const listEl = document.getElementById("episode-list");
  const readerEl = document.getElementById("reader");
  const countEl = document.getElementById("episode-count");
  const vaBtn = document.getElementById("toggle-va-mode");
  const themeBtn = document.getElementById("toggle-theme");
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxCaption = document.getElementById("lightbox-caption");
  const lightboxClose = document.getElementById("lightbox-close");

  let activeId = episodes[0]?.id || null;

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

  function formatInline(text) {
    let html = escapeHtml(text);
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/\*([^*]+)\*/g, '<em class="cue">$1</em>');
    return html;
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
    if (e.key === "Escape" && !lightbox.hidden) closeLightbox();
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

  function buildRecorderStudio(ep) {
    const studio = document.createElement("div");
    studio.className = "va-studio";
    studio.innerHTML = `
      <div class="studio-top">
        <div class="studio-title-wrap">
          <span class="rec-dot" aria-hidden="true"></span>
          <div>
            <div class="studio-title">Voice Acting Booth</div>
            <div class="studio-status" data-role="status">Ready to record — nothing leaves your browser</div>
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
      <div class="studio-error" data-role="error" hidden></div>
      <div class="takes-list" data-role="takes"></div>
      <p class="studio-privacy">Takes stay only in memory for this tab. Refreshing clears them — download your favorite take to keep it.</p>
    `;

    const statusEl = studio.querySelector('[data-role="status"]');
    const timerEl = studio.querySelector('[data-role="timer"]');
    const recordBtn = studio.querySelector('[data-role="record"]');
    const pauseBtn = studio.querySelector('[data-role="pause"]');
    const stopBtn = studio.querySelector('[data-role="stop"]');
    const meterEl = studio.querySelector('[data-role="meter"]');
    const errorEl = studio.querySelector('[data-role="error"]');
    const takesEl = studio.querySelector('[data-role="takes"]');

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
        showError("Microphone recording requires a modern browser on HTTPS (like GitHub Pages) or localhost.");
        return;
      }

      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        showError("Microphone permission was denied or no mic was found. Please allow mic access and try again.");
        return;
      }

      const mimeType = pickAudioMimeType();
      try {
        mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType }) : new MediaRecorder(mediaStream);
      } catch (_) {
        cleanupRecorderHardware();
        showError("Your browser could not start the audio recorder.");
        return;
      }

      recordedChunks = [];
      recordingEpisodeId = ep.id;
      elapsedMs = 0;
      lastTick = Date.now();
      timerEl.textContent = "00:00";

      // Live level meter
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
        const now = Date.now();
        elapsedMs += now - lastTick;
        timerEl.textContent = formatTime(elapsedMs);
        statusEl.textContent = "Paused";
        meterEl.style.width = "0%";
        updateButtons("paused");
      } else if (mediaRecorder.state === "paused") {
        lastTick = Date.now();
        mediaRecorder.resume();
        statusEl.textContent = "Recording live…";
        updateButtons("recording");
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
    listEl.innerHTML = "";
    episodes.forEach((ep) => {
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
        if (mediaRecorder && mediaRecorder.state !== "inactive") {
          mediaRecorder.stop();
        }
        activeId = ep.id;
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
      <div class="cast-row">
        ${(ep.cast || [])
          .map((c) => `<span class="cast-chip ${characterClass(c)}">${escapeHtml(c)}</span>`)
          .join("")}
      </div>
    `;
    readerEl.appendChild(hero);

    // Sticky in-browser Voice Acting Booth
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

    const footer = document.createElement("footer");
    footer.className = "script-footer";
    footer.innerHTML = `
      <span>Click any storyboard panel to enlarge</span>
      ${ep.sourceFile ? `<a href="${escapeHtml(ep.sourceFile)}" target="_blank" rel="noopener">Open Markdown script</a>` : ""}
    `;
    readerEl.appendChild(footer);
  }

  if (episodes.length) {
    renderSidebar();
    renderEpisode(episodes[0]);
  }
})();
