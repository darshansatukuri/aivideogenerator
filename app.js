"use strict";

const STORAGE_KEYS = {
  endpoint: "frame.apiEndpoint",
  history: "frame.creations",
};
const STATE_ORDER = ["queued", "processing", "rendering", "completed"];
const STATE_COPY = {
  queued: ["In the queue", "Your creation is getting ready to begin."],
  processing: ["Creating your video", "Turning your prompt into moving images..."],
  rendering: ["Rendering the final cut", "Adding the finishing touches to your video..."],
  completed: ["Your video is ready", "A new idea, brought to life."],
};

const form = document.querySelector("#generation-form");
const promptInput = document.querySelector("#prompt");
const endpointInput = document.querySelector("#api-endpoint");
const video = document.querySelector("#video");
const state = {
  phase: "idle",
  selectedStyle: "Cinematic",
  controller: null,
  videoUrl: "",
  videoMimeType: "",
  demo: null,
};

function transition(next) {
  const allowed = {
    idle: ["queued"],
    queued: ["processing", "failed", "cancelled"],
    processing: ["rendering", "completed", "failed", "cancelled"],
    rendering: ["completed", "failed", "cancelled"],
    completed: ["queued", "idle"],
    failed: ["queued", "idle"],
    cancelled: ["queued", "idle"],
  };
  if (!allowed[state.phase].includes(next)) {
    throw new Error(`Invalid generation transition: ${state.phase} → ${next}`);
  }
  state.phase = next;
}

function setProgress(phase, percent) {
  const card = document.querySelector("#progress-card");
  const [title, description] = STATE_COPY[phase] || ["Generation failed", "Something went wrong."];
  const stateIndex = STATE_ORDER.indexOf(phase);

  document.querySelector("#progress-title").textContent = title;
  document.querySelector("#progress-description").textContent = description;
  document.querySelector("#progress-percent").textContent = `${Math.round(percent)}%`;
  document.querySelector("#progress-fill").style.width = `${Math.min(100, Math.max(0, percent))}%`;
  card.classList.toggle("is-complete", phase === "completed");
  card.classList.toggle("is-error", phase === "failed");
  document.querySelectorAll(".progress-step").forEach((step) => {
    const index = STATE_ORDER.indexOf(step.dataset.step);
    step.classList.toggle("active", index === stateIndex && phase !== "completed");
    step.classList.toggle("done", index < stateIndex || phase === "completed");
  });
  document.querySelector("#cancel-generation").hidden = phase === "completed" || phase === "failed";
}

function showError(message) {
  const error = document.querySelector("#error-message");
  error.textContent = message;
  error.hidden = false;
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => {
      window.clearTimeout(timer);
      reject(new DOMException("Generation cancelled.", "AbortError"));
    }, { once: true });
  });
}

function getVideoUrl(result) {
  return result.videoUrl || result.video_url || result.output?.videoUrl || result.output?.url ||
    (typeof result.output === "string" ? result.output : "") || result.url || "";
}

function getStatusUrl(result, endpoint) {
  const statusUrl = result.statusUrl || result.status_url || result.pollingUrl || result.polling_url;
  if (!statusUrl) return "";
  return new URL(statusUrl, endpoint).href;
}

async function requestVideo(endpoint, payload, signal) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  const result = await readResponse(response);
  if (!response.ok) throw new Error(result.error || result.message || `Generation request failed (${response.status}).`);

  let url = getVideoUrl(result);
  let status = String(result.status || (url ? "completed" : "queued")).toLowerCase();
  const statusUrl = getStatusUrl(result, endpoint);
  if (url && (!status || ["completed", "complete", "succeeded", "success"].includes(status))) {
    return url;
  }
  if (!statusUrl) {
    throw new Error("The API response must include a videoUrl or a statusUrl for a generation job.");
  }

  transition("processing");
  setProgress("processing", Math.max(12, Number(result.progress) || 12));
  const startedAt = Date.now();
  while (Date.now() - startedAt < 5 * 60 * 1000) {
    await delay(2000, signal);
    const pollResponse = await fetch(statusUrl, { headers: { "Accept": "application/json" }, signal });
    const update = await readResponse(pollResponse);
    if (!pollResponse.ok) throw new Error(update.error || update.message || `Status request failed (${pollResponse.status}).`);
    status = String(update.status || "processing").toLowerCase();
    url = getVideoUrl(update) || url;
    const percentage = Number(update.progress);
    if (["failed", "error"].includes(status)) throw new Error(update.error || update.message || "The video generation service reported a failure.");
    if (["completed", "complete", "succeeded", "success"].includes(status)) {
      if (url) return url;
      throw new Error("The generation service marked the job complete without returning a video URL.");
    }
    if (["rendering", "finalizing"].includes(status) && state.phase === "processing") {
      transition("rendering");
    }
    const currentPhase = state.phase === "rendering" ? "rendering" : "processing";
    setProgress(currentPhase, Number.isFinite(percentage) ? percentage : currentPhase === "rendering" ? 78 : 42);
  }
  throw new Error("Generation took longer than expected. Check your service and try again.");
}

async function readResponse(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("The generation service returned an invalid JSON response.");
  }
}

function hashPrompt(value) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seededRandom(seed) {
  let value = seed;
  return () => {
    value += 0x6D2B79F5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function getScene(promptText) {
  const prompt = promptText.toLowerCase();
  if (/\b(ocean|sea|wave|beach|coast|sail|boat)\b/.test(prompt)) return "ocean";
  if (/\b(space|planet|astronaut|galaxy|mars|star|cosmic)\b/.test(prompt)) return "space";
  if (/\b(forest|tree|woods|woodland|jungle)\b/.test(prompt)) return "forest";
  if (/\b(city|street|tokyo|building|neon|downtown)\b/.test(prompt)) return "city";
  if (/\b(flower|garden|meadow|field|petal|blossom)\b/.test(prompt)) return "flowers";
  if (/\b(desert|dune|cactus|sand)\b/.test(prompt)) return "desert";
  return "mountains";
}

const SCENE_COLORS = {
  ocean: ["#142b46", "#376b73", "#f0bf89", "#163d4b"],
  space: ["#080e2a", "#293b75", "#d4a9eb", "#111b43"],
  forest: ["#152f32", "#54754d", "#e7c487", "#193a31"],
  city: ["#191d38", "#514169", "#f5a078", "#202641"],
  flowers: ["#34334c", "#8d6178", "#f3ca91", "#354542"],
  desert: ["#412b3a", "#bd7565", "#ffd39a", "#613d42"],
  mountains: ["#15283d", "#506d80", "#efc896", "#31495c"],
};

function drawHills(context, width, height, color, baseline, amplitude, phase) {
  context.beginPath();
  context.moveTo(0, height);
  for (let x = 0; x <= width; x += width / 48) {
    const wave = Math.sin((x / width) * Math.PI * 2 + phase) * amplitude;
    const detail = Math.sin((x / width) * Math.PI * 5 + phase * 1.7) * amplitude * 0.28;
    context.lineTo(x, baseline + wave + detail);
  }
  context.lineTo(width, height);
  context.closePath();
  context.fillStyle = color;
  context.fill();
}

function drawDemoFrame(context, width, height, promptText, style, scene, seed, elapsed) {
  const colors = SCENE_COLORS[scene];
  const lightColor = /\b(moon|moonlit|night|midnight|nocturnal)\b/i.test(promptText) ? "#dce9f2" : colors[2];
  const random = seededRandom(seed);
  const background = context.createLinearGradient(0, 0, width * 0.2, height);
  background.addColorStop(0, colors[0]);
  background.addColorStop(0.58, colors[1]);
  background.addColorStop(1, colors[3]);
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);

  const sunX = width * (0.67 + Math.sin(seed % 20) * 0.008);
  const sunY = height * (0.33 + Math.sin(elapsed * 0.55) * 0.012);
  const sunRadius = height * (scene === "space" ? 0.105 : 0.075);
  const glow = context.createRadialGradient(sunX, sunY, sunRadius * 0.2, sunX, sunY, sunRadius * 3);
  glow.addColorStop(0, `${lightColor}b8`);
  glow.addColorStop(1, `${lightColor}00`);
  context.fillStyle = glow;
  context.fillRect(0, 0, width, height);
  context.beginPath();
  context.arc(sunX, sunY, sunRadius, 0, Math.PI * 2);
  context.fillStyle = lightColor;
  context.fill();

  for (let index = 0; index < 64; index += 1) {
    const x = random() * width;
    const y = random() * height * 0.62;
    const radius = 0.7 + random() * 1.5;
    context.globalAlpha = 0.22 + ((Math.sin(elapsed * 2 + index) + 1) / 2) * 0.55;
    context.fillStyle = "#fff4d8";
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
  context.globalAlpha = 1;

  if (scene === "ocean") {
    const horizon = height * 0.55;
    const water = context.createLinearGradient(0, horizon, 0, height);
    water.addColorStop(0, colors[1]);
    water.addColorStop(1, colors[3]);
    context.fillStyle = water;
    context.fillRect(0, horizon, width, height - horizon);
    for (let row = 0; row < 17; row += 1) {
      const y = horizon + height * (row / 26);
      context.beginPath();
      for (let x = 0; x <= width; x += width / 40) {
        const wave = Math.sin(x / width * Math.PI * 8 + elapsed * 1.2 + row) * height * 0.006;
        if (x === 0) context.moveTo(x, y + wave);
        else context.lineTo(x, y + wave);
      }
      context.strokeStyle = `${lightColor}${(32 + (row % 4) * 8).toString(16)}`;
      context.lineWidth = Math.max(1, height * 0.0015);
      context.stroke();
    }
    context.fillStyle = `${lightColor}2e`;
    context.beginPath();
    context.ellipse(sunX, horizon + height * 0.12, width * 0.12, height * 0.018, 0, 0, Math.PI * 2);
    context.fill();
  } else if (scene === "space") {
    drawHills(context, width, height, colors[3], height * 0.76, height * 0.06, 1.2);
    context.save();
    context.translate(sunX, sunY);
    context.rotate(-0.22);
    context.strokeStyle = `${lightColor}b8`;
    context.lineWidth = Math.max(2, height * 0.009);
    context.beginPath();
    context.ellipse(0, 0, sunRadius * 1.8, sunRadius * 0.54, 0, 0, Math.PI * 2);
    context.stroke();
    context.restore();
  } else if (scene === "forest") {
    drawHills(context, width, height, "#2a4a43", height * 0.61, height * 0.08, 0.2);
    drawHills(context, width, height, colors[3], height * 0.76, height * 0.06, 2.4);
    for (let index = 0; index < 19; index += 1) {
      const x = (index / 18) * width + (random() - 0.5) * width * 0.025;
      const treeHeight = height * (0.12 + random() * 0.17);
      const base = height * (0.7 + random() * 0.18);
      context.fillStyle = index % 2 ? "#172c2d" : "#203b35";
      context.beginPath();
      context.moveTo(x, base - treeHeight);
      context.lineTo(x - treeHeight * 0.32, base);
      context.lineTo(x + treeHeight * 0.32, base);
      context.closePath();
      context.fill();
    }
  } else if (scene === "city") {
    const ground = height * 0.79;
    for (let index = 0; index < 17; index += 1) {
      const buildingWidth = width * (0.04 + random() * 0.035);
      const buildingHeight = height * (0.12 + random() * 0.28);
      const x = (index / 16) * width;
      context.fillStyle = index % 2 ? "#252945" : "#302843";
      context.fillRect(x, ground - buildingHeight, buildingWidth, buildingHeight);
      context.fillStyle = `${lightColor}88`;
      for (let row = 0; row < 4; row += 1) {
        context.fillRect(x + buildingWidth * 0.22, ground - buildingHeight + row * height * 0.035 + height * 0.025, buildingWidth * 0.13, height * 0.012);
        context.fillRect(x + buildingWidth * 0.61, ground - buildingHeight + row * height * 0.035 + height * 0.025, buildingWidth * 0.13, height * 0.012);
      }
    }
    drawHills(context, width, height, colors[3], ground + height * 0.06, height * 0.015, 0.4);
  } else if (scene === "flowers") {
    drawHills(context, width, height, "#426252", height * 0.72, height * 0.06, 1.7);
    drawHills(context, width, height, colors[3], height * 0.84, height * 0.035, 2.5);
    for (let index = 0; index < 32; index += 1) {
      const x = random() * width;
      const base = height * (0.78 + random() * 0.2);
      const flowerHeight = height * (0.06 + random() * 0.13);
      const sway = Math.sin(elapsed * 1.2 + index) * width * 0.008;
      context.strokeStyle = "#bdd17b";
      context.lineWidth = Math.max(1, width * 0.0015);
      context.beginPath();
      context.moveTo(x, base);
      context.quadraticCurveTo(x + sway, base - flowerHeight * 0.5, x + sway, base - flowerHeight);
      context.stroke();
      context.fillStyle = index % 3 ? lightColor : "#ebabc1";
      context.beginPath();
      context.arc(x + sway, base - flowerHeight, height * 0.009, 0, Math.PI * 2);
      context.fill();
    }
  } else if (scene === "desert") {
    drawHills(context, width, height, "#956558", height * 0.68, height * 0.08, 1.1);
    drawHills(context, width, height, colors[3], height * 0.8, height * 0.055, 2.8);
    drawHills(context, width, height, "#342b36", height * 0.93, height * 0.025, 0.3);
  } else {
    drawHills(context, width, height, "#6b7780", height * 0.67, height * 0.17, 0.3);
    drawHills(context, width, height, "#40576a", height * 0.77, height * 0.13, 1.9);
    drawHills(context, width, height, colors[3], height * 0.9, height * 0.055, 2.7);
    context.fillStyle = `${lightColor}80`;
    context.beginPath();
    context.moveTo(width * 0.25, height * 0.64);
    context.lineTo(width * 0.33, height * 0.53);
    context.lineTo(width * 0.39, height * 0.65);
    context.closePath();
    context.fill();
  }

  if (style === "Vintage") {
    context.fillStyle = "#b7834a22";
    context.fillRect(0, 0, width, height);
  } else if (style === "Anime") {
    context.strokeStyle = "#f4d8ff45";
    context.lineWidth = Math.max(1, width * 0.001);
    context.beginPath();
    context.arc(sunX, sunY, sunRadius * 1.22, 0, Math.PI * 2);
    context.stroke();
  } else if (style === "3D Render") {
    context.fillStyle = "#42c5d00b";
    context.fillRect(0, 0, width, height);
  }

  const captionShade = context.createLinearGradient(0, height * 0.72, 0, height);
  captionShade.addColorStop(0, "#080b0f00");
  captionShade.addColorStop(1, "#080b0fe8");
  context.fillStyle = captionShade;
  context.fillRect(0, height * 0.7, width, height * 0.3);
  context.textAlign = "left";
  context.fillStyle = lightColor;
  context.font = `700 ${Math.round(height * 0.016)}px sans-serif`;
  context.fillText("FRAME  /  PROMPT PREVIEW", width * 0.065, height * 0.73);

  const fontSize = Math.round(height * (width < height ? 0.036 : 0.046));
  context.font = `600 ${fontSize}px sans-serif`;
  context.fillStyle = "#fffaf0";
  const maxWidth = width * 0.86;
  const lines = [];
  let line = "";
  for (const word of promptText.split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (context.measureText(candidate).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length === 2) break;
    } else {
      line = candidate;
    }
  }
  if (line && lines.length < 2) lines.push(line);
  if (lines.length === 2 && context.measureText(lines[1]).width > maxWidth) {
    while (lines[1].length > 3 && context.measureText(`${lines[1]}…`).width > maxWidth) lines[1] = lines[1].slice(0, -1);
    lines[1] = `${lines[1]}…`;
  }
  lines.forEach((caption, index) => context.fillText(caption, width * 0.065, height * (0.79 + index * 0.05)));
}

async function runDemo(promptText, style, aspectRatio, signal) {
  transition("processing");
  setProgress("processing", 22);
  await delay(700, signal);
  setProgress("processing", 46);
  await delay(600, signal);
  transition("rendering");
  setProgress("rendering", 58);
  await delay(700, signal);
  setProgress("rendering", 94);
  return { url: "", mimeType: "", isDemo: true, promptText, style, aspectRatio };
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function updateTime() {
  const currentTime = state.demo ? state.demo.currentTime : video.currentTime;
  const durationSeconds = state.demo ? state.demo.duration : video.duration;
  const current = formatTime(currentTime);
  const duration = formatTime(durationSeconds);
  document.querySelector("#current-time").textContent = current;
  document.querySelector("#duration-time").textContent = duration;
  document.querySelector("#control-current").textContent = current;
  document.querySelector("#control-duration").textContent = duration;
  const percent = durationSeconds ? (currentTime / durationSeconds) * 100 : 0;
  const seek = document.querySelector("#seek-bar");
  seek.value = String(percent);
  seek.style.background = `linear-gradient(to right,var(--lime) 0%,var(--lime) ${percent}%,#ffffff66 ${percent}%,#ffffff66 100%)`;
}

function updateFrameAspectRatio() {
  const aspectRatio = document.querySelector("#aspect-ratio").value;
  const frame = document.querySelector("#video-frame");
  frame.classList.toggle("vertical", aspectRatio === "9:16");
  frame.classList.toggle("square", aspectRatio === "1:1");
}

function setPlayerButtonState(isPlaying) {
  const button = document.querySelector("#play-button");
  button.classList.toggle("is-playing", isPlaying);
  button.setAttribute("aria-label", isPlaying ? "Pause video" : "Play video");
}

function renderDemoPlayback(now) {
  const demo = state.demo;
  if (!demo || demo.paused) return;
  if (now - demo.lastFrame >= 1000 / 24) {
    demo.currentTime = (now - demo.startedAt) / 1000;
    if (demo.currentTime >= demo.duration) {
      demo.currentTime = demo.duration;
      demo.paused = true;
      drawDemoFrame(demo.context, demo.canvas.width, demo.canvas.height, demo.promptText, demo.style, demo.scene, demo.seed, demo.currentTime);
      updateTime();
      setPlayerButtonState(false);
      return;
    }
    demo.lastFrame = now;
    drawDemoFrame(demo.context, demo.canvas.width, demo.canvas.height, demo.promptText, demo.style, demo.scene, demo.seed, demo.currentTime);
    updateTime();
  }
  demo.animationFrame = requestAnimationFrame(renderDemoPlayback);
}

function startDemoPlayback() {
  const demo = state.demo;
  if (!demo) return;
  if (demo.currentTime >= demo.duration) demo.currentTime = 0;
  demo.paused = false;
  demo.startedAt = performance.now() - demo.currentTime * 1000;
  demo.lastFrame = 0;
  setPlayerButtonState(true);
  demo.animationFrame = requestAnimationFrame(renderDemoPlayback);
}

function pauseDemoPlayback() {
  if (!state.demo) return;
  state.demo.paused = true;
  state.demo.currentTime = Math.min(state.demo.duration, (performance.now() - state.demo.startedAt) / 1000);
  cancelAnimationFrame(state.demo.animationFrame);
  updateTime();
  setPlayerButtonState(false);
}

function showVideo(result, promptText) {
  state.videoUrl = result.url;
  state.videoMimeType = result.mimeType;
  const canvas = document.querySelector("#demo-canvas");
  video.pause();
  if (result.isDemo) {
    video.removeAttribute("src");
    video.style.display = "none";
    canvas.width = result.aspectRatio === "9:16" ? 540 : result.aspectRatio === "1:1" ? 720 : 960;
    canvas.height = result.aspectRatio === "9:16" ? 960 : result.aspectRatio === "1:1" ? 720 : 540;
    canvas.hidden = false;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("The browser couldn't create a prompt preview.");
    state.demo = {
      canvas,
      context,
      promptText,
      style: result.style,
      scene: getScene(promptText),
      seed: hashPrompt(`${promptText}|${result.style}`),
      duration: 8,
      currentTime: 0,
      startedAt: 0,
      lastFrame: 0,
      animationFrame: 0,
      paused: true,
    };
    drawDemoFrame(context, canvas.width, canvas.height, promptText, result.style, state.demo.scene, state.demo.seed, 0);
  } else {
    state.demo = null;
    canvas.hidden = true;
    video.src = result.url;
    video.style.display = "block";
  }
  document.querySelector("#empty-preview").hidden = true;
  document.querySelector("#loading-overlay").hidden = true;
  document.querySelector("#video-gradient").hidden = false;
  document.querySelector("#player-controls").hidden = false;
  document.querySelector("#preview-badge").hidden = false;
  document.querySelector("#preview-info").hidden = false;
  document.querySelector("#preview-subtitle").textContent = result.isDemo ? "Prompt-inspired demo preview" : "Your video is ready to watch";
  document.querySelector("#result-prompt").textContent = promptText;
  document.querySelector("#preview-badge-label").textContent = result.isDemo ? "PROMPT PREVIEW · DEMO" : "GENERATED VIDEO";
  const downloadLabel = document.querySelector("#download-cta-label");
  downloadLabel.textContent = result.isDemo ? "Save preview image" : "Download";
  document.querySelector("#download-button").setAttribute("aria-label", result.isDemo ? "Save preview image" : "Download video");
  document.querySelector("#download-button").title = result.isDemo ? "Save preview image" : "Download video";
  document.querySelector("#mute-button").hidden = result.isDemo;
  updateFrameAspectRatio();
  if (result.isDemo) startDemoPlayback();
  else {
    video.load();
    video.play().catch(() => setPlayerButtonState(false));
  }
}

function saveCreation(promptText) {
  const history = loadHistory();
  history.unshift({ prompt: promptText, createdAt: Date.now() });
  localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(history.slice(0, 5)));
  renderHistory();
}

function loadHistory() {
  try {
    const history = JSON.parse(localStorage.getItem(STORAGE_KEYS.history) || "[]");
    return Array.isArray(history) ? history.filter((item) => typeof item.prompt === "string") : [];
  } catch {
    return [];
  }
}

function renderHistory() {
  const list = document.querySelector("#recent-list");
  const history = loadHistory();
  document.querySelector("#creation-count").textContent = String(history.length);
  list.replaceChildren();
  if (!history.length) {
    const empty = document.createElement("div");
    empty.className = "empty-projects";
    empty.textContent = "Your creations will show up here.";
    list.append(empty);
    return;
  }
  history.forEach(({ prompt }) => {
    const item = document.createElement("div");
    item.className = "recent-item";
    item.title = prompt;
    const thumb = document.createElement("span");
    thumb.className = "recent-thumb";
    const label = document.createElement("span");
    label.className = "recent-name";
    label.textContent = prompt;
    item.append(thumb, label);
    item.addEventListener("click", () => { promptInput.value = prompt; updateCharCount(); });
    list.append(item);
  });
}

function updateGenerationMode() {
  const isConnected = Boolean(localStorage.getItem(STORAGE_KEYS.endpoint));
  document.querySelector("#generation-note-text").textContent = isConnected
    ? "AI generation · typically ready in 1–2 minutes"
    : "Prompt-based demo · connect API for AI video";
}

async function generate(event) {
  event.preventDefault();
  const promptText = promptInput.value.trim();
  if (!promptText) {
    promptInput.focus();
    showError("Add a description of the video you want to create.");
    return;
  }
  if (!["idle", "completed", "failed", "cancelled"].includes(state.phase)) return;
  if (state.phase !== "idle") transition("idle");
  transition("queued");
  state.controller = new AbortController();
  document.querySelector("#error-message").hidden = true;
  document.querySelector("#progress-card").hidden = false;
  document.querySelector("#progress-card").classList.remove("is-complete", "is-error");
  document.querySelector("#loading-overlay").hidden = false;
  document.querySelector("#empty-preview").hidden = true;
  document.querySelector("#video").style.display = "none";
  document.querySelector("#preview-info").hidden = true;
  document.querySelector("#preview-badge").hidden = true;
  document.querySelector("#video-gradient").hidden = true;
  document.querySelector("#player-controls").hidden = true;
  if (state.demo) pauseDemoPlayback();
  state.demo = null;
  document.querySelector("#demo-canvas").hidden = true;
  document.querySelector("#preview-subtitle").textContent = "Creating something wonderful...";
  document.querySelector("#generate-button").disabled = true;
  document.querySelector("#generate-button .generate-label").textContent = "Generating...";
  setProgress("queued", 5);

  try {
    if (state.videoUrl.startsWith("blob:")) URL.revokeObjectURL(state.videoUrl);
    state.videoUrl = "";
    state.videoMimeType = "";
    video.pause();
    video.removeAttribute("src");
    video.load();
    const endpoint = localStorage.getItem(STORAGE_KEYS.endpoint) || "";
    const payload = {
      prompt: promptText,
      style: state.selectedStyle,
      aspectRatio: document.querySelector("#aspect-ratio").value,
    };
    const result = endpoint
      ? { url: await requestVideo(endpoint, payload, state.controller.signal), mimeType: "", isDemo: false }
      : await runDemo(promptText, state.selectedStyle, payload.aspectRatio, state.controller.signal);
    if (state.phase !== "rendering" && state.phase !== "processing") transition("processing");
    transition("completed");
    setProgress("completed", 100);
    showVideo(result, promptText);
    saveCreation(promptText);
  } catch (error) {
    if (error.name === "AbortError") {
      if (["queued", "processing", "rendering"].includes(state.phase)) transition("cancelled");
      document.querySelector("#progress-card").hidden = true;
      document.querySelector("#loading-overlay").hidden = true;
      document.querySelector("#empty-preview").hidden = false;
      document.querySelector("#preview-subtitle").textContent = "Generation cancelled";
    } else {
      if (["queued", "processing", "rendering"].includes(state.phase)) transition("failed");
      setProgress("failed", 0);
      document.querySelector("#loading-overlay").hidden = true;
      document.querySelector("#empty-preview").hidden = false;
      document.querySelector("#preview-subtitle").textContent = "We couldn't finish this video";
      showError(error.message || "Video generation failed. Please try again.");
    }
  } finally {
    state.controller = null;
    document.querySelector("#generate-button").disabled = false;
    document.querySelector("#generate-button .generate-label").textContent = "Generate video";
  }
}

function updateCharCount() {
  document.querySelector("#char-count").textContent = String(promptInput.value.length);
}

form.addEventListener("submit", generate);
promptInput.addEventListener("input", updateCharCount);
document.querySelector("#aspect-ratio").addEventListener("change", updateFrameAspectRatio);
document.querySelectorAll(".style-chip").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelector(".style-chip.selected").classList.remove("selected");
    button.classList.add("selected");
    state.selectedStyle = button.dataset.style;
  });
});
document.querySelector("#prompt-idea").addEventListener("click", () => {
  const ideas = [
    "A tiny paper boat sailing through a rain puddle that reflects a galaxy of stars, macro lens, dreamy cinematic lighting.",
    "A quiet Tokyo side street after the rain, glowing lanterns reflected on the pavement, slow tracking shot, atmospheric and cinematic.",
    "A curious fox running through a field of wildflowers at golden hour, soft breeze, warm film grain, gentle camera follow.",
    "An old lighthouse rising above a sea of clouds at sunrise, wide aerial shot, dramatic light beams, epic and serene.",
  ];
  promptInput.value = ideas[Math.floor(Math.random() * ideas.length)];
  updateCharCount();
  promptInput.focus();
});
document.querySelector("#cancel-generation").addEventListener("click", () => state.controller?.abort());

const settingsDialog = document.querySelector("#settings-dialog");
function openSettings() {
  endpointInput.value = localStorage.getItem(STORAGE_KEYS.endpoint) || "";
  settingsDialog.showModal();
}
document.querySelector("#settings-open").addEventListener("click", openSettings);
document.querySelector("#settings-top").addEventListener("click", openSettings);
document.querySelector("#save-settings").addEventListener("click", () => {
  const endpoint = endpointInput.value.trim();
  if (endpoint) {
    try {
      const url = new URL(endpoint);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    } catch {
      endpointInput.setCustomValidity("Enter a valid HTTP or HTTPS API URL.");
      endpointInput.reportValidity();
      endpointInput.addEventListener("input", () => endpointInput.setCustomValidity(""), { once: true });
      return;
    }
    localStorage.setItem(STORAGE_KEYS.endpoint, endpoint);
  } else {
    localStorage.removeItem(STORAGE_KEYS.endpoint);
  }
  updateGenerationMode();
  settingsDialog.close();
});
document.querySelector("#reset-endpoint").addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEYS.endpoint);
  endpointInput.value = "";
  updateGenerationMode();
  settingsDialog.close();
});
document.querySelector("#clear-history").addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEYS.history);
  renderHistory();
});

document.querySelector("#play-button").addEventListener("click", async () => {
  if (state.demo) {
    if (state.demo.paused) startDemoPlayback();
    else pauseDemoPlayback();
    return;
  }
  if (video.paused) {
    try { await video.play(); } catch { showError("This video could not be played. Check the video URL and try again."); }
  } else {
    video.pause();
  }
});
video.addEventListener("play", () => {
  document.querySelector("#play-button").classList.add("is-playing");
  document.querySelector("#play-button").setAttribute("aria-label", "Pause video");
});
video.addEventListener("pause", () => {
  if (!state.demo) setPlayerButtonState(false);
});
video.addEventListener("timeupdate", updateTime);
video.addEventListener("loadedmetadata", updateTime);
video.addEventListener("error", () => {
  if (state.phase === "completed" && !state.demo) showError("The video is ready, but couldn't be loaded in the preview. Check that the video URL is publicly accessible.");
});
document.querySelector("#seek-bar").addEventListener("input", (event) => {
  if (state.demo) {
    state.demo.currentTime = (Number(event.target.value) / 100) * state.demo.duration;
    state.demo.startedAt = performance.now() - state.demo.currentTime * 1000;
    drawDemoFrame(state.demo.context, state.demo.canvas.width, state.demo.canvas.height, state.demo.promptText, state.demo.style, state.demo.scene, state.demo.seed, state.demo.currentTime);
    if (state.demo.currentTime >= state.demo.duration) {
      state.demo.paused = true;
      cancelAnimationFrame(state.demo.animationFrame);
      setPlayerButtonState(false);
    }
    updateTime();
  } else if (video.duration) {
    video.currentTime = (Number(event.target.value) / 100) * video.duration;
  }
});
document.querySelector("#mute-button").addEventListener("click", () => {
  if (state.demo) return;
  video.muted = !video.muted;
  const button = document.querySelector("#mute-button");
  button.classList.toggle("is-muted", video.muted);
  button.setAttribute("aria-label", video.muted ? "Unmute video" : "Mute video");
});
function downloadVideo() {
  if (state.demo) {
    state.demo.canvas.toBlob((blob) => {
      if (!blob) {
        showError("The preview image couldn't be saved.");
        return;
      }
      const url = URL.createObjectURL(blob);
      const imageLink = document.createElement("a");
      imageLink.href = url;
      imageLink.download = "frame-preview.png";
      document.body.append(imageLink);
      imageLink.click();
      imageLink.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "image/png");
    return;
  }
  if (!state.videoUrl) return;
  const link = document.createElement("a");
  link.href = state.videoUrl;
  link.download = `frame-video.${state.videoMimeType.includes("webm") ? "webm" : "mp4"}`;
  link.target = "_blank";
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}
document.querySelector("#download-button").addEventListener("click", downloadVideo);
document.querySelector("#download-cta").addEventListener("click", downloadVideo);
document.querySelector("#fullscreen-button").addEventListener("click", async () => {
  const frame = document.querySelector("#video-frame");
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await frame.requestFullscreen();
  } catch {
    showError("Fullscreen mode isn't available in this browser.");
  }
});
document.querySelector("#preview-menu").addEventListener("click", () => {
  if (state.videoUrl) downloadVideo();
  else openSettings();
});
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    promptInput.focus();
  }
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !settingsDialog.open) {
    event.preventDefault();
    form.requestSubmit();
  }
  if (event.code === "Space" && event.target === document.body && state.videoUrl) {
    event.preventDefault();
    document.querySelector("#play-button").click();
  }
});

renderHistory();
updateGenerationMode();
