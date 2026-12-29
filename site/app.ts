import { showTeamFilm, showExampleGallery } from "./home-sections.ts";
import { copyText, trackSetupCopy } from "./clipboard.ts";
import { $, all, icon } from "./shared.ts";
import type { stories as content } from "./content.ts";
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
// Paint each side of the twist once. The two layers share a pivot so CSS
// can flex the fold without rasterizing hundreds of curves on every frame.
const last = $(".last");
all(".silk .ribbon").forEach((ribbon, side) => {
  const mobile = innerWidth <= 780;
  const [left, right] = side
    ? [
        [
          -90, 32, 120, 70, 268, 120, 187, 224, 106, 328, -10, 275, -15, 403,
          -20, 531, 215, 613, 456, 571,
        ],
        [
          -90, 162, 30, 151, 125, 151, 187, 224, 249, 297, 353, 295, 320, 423,
          287, 551, 410, 559, 456, 571,
        ],
      ]
    : [
        [
          -85, 110, 63, 75, 267, 135, 187, 231, 107, 327, -33, 268, -40, 393,
          -47, 518, 172, 633, 464, 564,
        ],
        [
          -85, 259, 45, 198, 112, 150, 187, 231, 262, 312, 359, 332, 299, 452,
          239, 572, 374, 601, 464, 564,
        ],
      ];
  const copy = document.createElement("canvas");
  copy.width = mobile ? 320 : 900;
  copy.height = mobile ? 640 : 1240;
  last.append(copy);
  const pivot = left[7];
  for (const lower of [false, true]) {
    const a = lower ? left.slice(6) : left.slice(0, 8);
    const b = lower ? right.slice(6) : right.slice(0, 8);
    // Include the overhang beyond the viewport so flexing never exposes
    // the vertical edge of the bitmap. Crop the empty half of the top.
    const y = lower ? pivot : 0;
    const height = lower ? 620 - pivot : 260;
    const el = document.createElement("canvas");
    const width = lower ? 472 : 312;
    const x = side ? 472 - width : -72;
    const joint = (side ? 400 - left[6] : left[6]) - x;
    el.width = Math.ceil(width * copy.width / 400);
    el.height = Math.ceil(height * copy.height / 620);
    el.style.width = width / 4 + "%";
    el.style.left = x / 4 + "%";
    el.style.height = height / 620 * 100 + "%";
    el.style.top = y / 620 * 100 + "%";
    el.style.transformOrigin = `${joint / width * 100}% ${(pivot - y) / height * 100}%`;
    ribbon.append(el);
    const c = el.getContext("2d");
    if (!c) continue;
    c.scale(el.width / width, el.height / height);
    c.translate((side ? 400 : 0) - x, -y);
    if (side) c.scale(-1, 1);
    const strand = (t: number) => {
      const p = a.map((x, i) => x + (b[i] - x) * t);
      c.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 6)
        c.bezierCurveTo(p[i], p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5]);
    };
    const g = c.createLinearGradient(20, 80, 120, 555);
    [
      "#efa55a",
      "#ffce8c",
      "#c45124",
      "#7e271a",
      "#da5725",
      "#ffa95c",
      "#e1682c",
      "#94361c",
      "#ffac5a",
    ].forEach((v, i) => g.addColorStop(i / 8, v));
    c.beginPath();
    strand(0);
    for (let i = b.length - 4; i > 0; i -= 6)
      c.bezierCurveTo(b[i], b[i + 1], b[i - 2], b[i - 1], b[i - 4], b[i - 3]);
    c.closePath();
    c.fillStyle = g;
    c.fill();
    const count = mobile ? 88 : 190;
    for (let j = 0; j <= count; j++) {
      c.beginPath();
      strand(j / count);
      c.lineWidth = j % 6 === 0 ? 0.88 : 0.46;
      c.strokeStyle = j % 2 ? "#fff4c88c" : "#51190a6b";
      c.stroke();
    }
    copy.getContext("2d")?.drawImage(el, x / 400 * copy.width, y / 620 * copy.height);
  }
});
const demo = $("#demo"),
  stage = $(".stage"),
  play = $("#play");
let step = 2,
  running = false,
  timer: number | undefined,
  started = false,
  frame = 0;
function buttons(
  id: string,
  names: string[],
  onChange: (index: number) => void,
) {
  const group = $(id);
  const select = (n: number) =>
    [...group.children].forEach((b, i) =>
      b.setAttribute("aria-pressed", String(i === n)),
    );
  names.forEach((name, i) => {
    const b = document.createElement("button");
    b.textContent = name;
    b.onclick = () => {
      select(i);
      onChange(i);
    };
    group.append(b);
  });
  select(0);
  return select;
}
const mark = buttons(
  "#steps",
  ["Prompt", "Create", "Review", "Refine", "Publish"],
  (i) => scene(i, false),
);
const { proposal, diagram, essay, river }: typeof content = JSON.parse(stage.dataset.stories!);
const stories = [proposal, diagram, essay, river];
let current = 0;
const custom = stories.map(() => ({ draft: "", messages: [] as string[] }));
const draft = $<HTMLFormElement>(".draft"),
  field = $<HTMLTextAreaElement>(".draft textarea");
const types = ["proposal", "diagram", "essay", "river"];
const pin = $(".pin");
const passage = $(".original");
passage.append(pin);
function selectArtifact(index: number) {
  (index === 0 ? passage : stage).append(pin);
  current = index;
  const story = stories[index];
  stage.dataset.kind = types[index];
  all("#demo .art").forEach((art, i) => {
    art.hidden = i !== index;
    art.inert = i !== index;
  });
  $(".prompt p").textContent = story.prompt;
  $(".exchange span").textContent = story.instruction;
  $(".reply").lastChild!.textContent = story.reply;
  $(".publish").lastChild!.textContent = story.followup;
  field.value = custom[index].draft;
  field.setCustomValidity("");
  $("#fold").setAttribute("aria-expanded", "true");
  $("#fold").setAttribute("aria-label", "Collapse toolbar");
  $(".margin").classList.remove("folded");
  const interactive = index === 1 || index === 2;
  scene(interactive ? 3 : 2, false);
  stage.classList.toggle("trying", interactive);
  started = false;
  play.setAttribute("aria-label", "Play demo from start");
}
const format = buttons(
  "#formats",
  ["Proposal", "Diagram", "Essay", "River"],
  selectArtifact,
);
const text = all(".essay p");
text[0].textContent = essay.intro;
text[2].textContent = essay.closing;
function edit(revised: boolean, root = stage) {
  $(".essay mark", root).textContent = revised ? essay.after : essay.before;
  root
    .querySelectorAll(".revision button")
    .forEach((b, i) =>
      b.setAttribute("aria-pressed", String(i === Number(revised))),
    );
}
function route(hit: boolean, node = -1, root = stage) {
  const artifact = $(".route", root);
  artifact.classList.toggle("hit", hit);
  artifact.dataset.selected = String(node);
  const info = [
    "The browser asks for the page. The request goes to the nearest edge.",
    hit
      ? "The edge already has a fresh copy. It sends that copy straight back."
      : "The edge has no fresh copy, so it asks the origin for the page.",
    hit
      ? "The origin stays idle. The edge handled this request."
      : "The origin returns the page. The edge keeps a copy for the next request.",
  ];
  $(".routeFoot p", root).textContent = info[node < 0 ? 1 : node];
  root
    .querySelectorAll(".hops button")
    .forEach((b, i) => b.setAttribute("aria-pressed", String(i === node)));
  root
    .querySelectorAll(".cache button")
    .forEach((b, i) =>
      b.setAttribute("aria-pressed", String(i === Number(hit))),
    );
}
function explore() {
  scene(3, false);
  stage.classList.add("trying");
}
all("#revision button").forEach(
  (b, i) =>
    (b.onclick = () => {
      explore();
      edit(i === 1);
    }),
);
all("#cache button").forEach(
  (b, i) =>
    (b.onclick = () => {
      explore();
      route(i === 1);
    }),
);
all(".hops button").forEach(
  (b, i) =>
    (b.onclick = () => {
      const hit = $(".route").classList.contains("hit");
      explore();
      route(hit, i);
    }),
);
function refreshStory(n: number) {
  draft.hidden = true;
  stage.classList.remove("trying", "drafting", "dismissed");
  $(".comment p").textContent = stories[current].comment;
  $("#threads span").textContent = String(1 + custom[current].messages.length);
  $("#threads").setAttribute("aria-expanded", String(n === 2));
  const messages = custom[current].messages;
  $(".personal").hidden = !messages.length;
  $(".personal span").textContent = messages.join("\n\n");
  const revised = n >= 3;
  if (!revised) $<HTMLInputElement>(".schedule input[checked]").checked = true;
  edit(revised);
  route(revised);
}
$(".comment p").insertAdjacentHTML(
  "afterend",
  '<div class="personal" hidden><b>You</b><span></span></div>',
);
function closeThread() {
  stage.classList.add("dismissed");
  $("#threads").setAttribute("aria-expanded", "false");
  if (running) {
    scene(step, false);
    stage.classList.add("dismissed");
    $("#threads").setAttribute("aria-expanded", "false");
  }
}
$(".dismiss").onclick = closeThread;
$(".pin").onclick = () => scene(2, false);
$("#threads").onclick = () =>
  $("#threads").getAttribute("aria-expanded") === "true" &&
  !stage.classList.contains("drafting")
    ? closeThread()
    : scene(2, false);
$("#annotate").onclick = () => {
  scene(2, false);
  stage.classList.add("drafting");
  $(".draft strong").firstChild!.textContent = [
    "Friday pilot",
    "Edge cache",
    "Selected passage",
    "Footbridge",
  ][current];
  $("#threads").setAttribute("aria-expanded", "false");
  draft.hidden = false;
  field.focus({ preventScroll: true });
};
field.oninput = () => {
  custom[current].draft = field.value;
  field.setCustomValidity("");
};
field.onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    draft.requestSubmit();
  }
  if (e.key === "Escape") $<HTMLButtonElement>("button", draft).click();
};
$<HTMLButtonElement>("button", draft).onclick = () => {
  scene(2, false);
  closeThread();
  $("#annotate").focus();
};
draft.onsubmit = (e) => {
  e.preventDefault();
  if (!field.value.trim()) {
    field.setCustomValidity("Enter a comment.");
    field.reportValidity();
    return;
  }
  custom[current].messages.push(field.value.trim());
  custom[current].draft = field.value = "";
  scene(2, false);
};
$("#fold").onclick = () => {
  const folded = $(".margin").classList.toggle("folded");
  $("#fold").setAttribute(
    "aria-label",
    folded ? "Show toolbar" : "Collapse toolbar",
  );
  $("#fold").setAttribute("aria-expanded", String(!folded));
};
$(".specimen p").textContent = essay.intro;
$(".specimen p+p").textContent = essay.after;
function taste(i: number) {
  const panel = $(".specimen");
  panel.dataset.look = String(i);
  const name = ["paper", "signal", "folio", "index", "punch"][i];
  $(".tasteStatus").textContent =
    "$scena --taste " + name + " Write a field note about my city.";
  all(".tasteList button").forEach((b, j) =>
    b.setAttribute("aria-pressed", String(i === j)),
  );
  if (!reduce.matches)
    panel.animate(
      [
        { clipPath: "inset(0 0 0 10%)", opacity: 0.5 },
        { clipPath: "inset(0)", opacity: 1 },
      ],
      { duration: 360, easing: "ease-out" },
    );
}
all(".tasteList button").forEach((b, i) => (b.onclick = () => taste(i)));
taste(0);

function scene(n: number, go: boolean) {
  refreshStory(n);
  window.clearTimeout(timer);
  cancelAnimationFrame(frame);
  stage.classList.toggle("playing", go);
  started = true;
  step = n;
  running = go;
  stage.dataset.step = String(n);
  mark(n);
  all("#demo .art").forEach(
    (art) => (art.inert = Boolean(art.hidden) || n === 0),
  );
  $(".bar small").textContent = n === 4 ? "Hosted" : "Local";
  play.innerHTML = icon(go ? "pause" : "play");
  play.setAttribute("aria-label", go ? "Pause" : "Play");
  if (current === 3 && n === 3 && go && !reduce.matches) {
    const begin = performance.now() + 1650;
    function rise(now: number) {
      if (!running || step !== 3) return;
      const t = Math.max(0, Math.min(1, (now - begin) / 3300)),
        v = Math.round(18 + 76 * Math.sin(t * 2.3) ** 2);
      $<HTMLInputElement>(".level input").value = String(v);
      water(v);
      if (t < 1) frame = requestAnimationFrame(rise);
    }
    frame = requestAnimationFrame(rise);
  }
  if (go)
    timer = window.setTimeout(
      () => (n === 4 ? scene(4, false) : scene(n + 1, true)),
      [3600, 2800, 4600, 5600, 4000][n],
    );
}
scene(2, false);
started = false;
play.setAttribute("aria-label", "Play demo from start");
function start() {
  demo.scrollIntoView({ block: "center" });
  scene(0, true);
}
$("#replay").onclick = start;
const film = showTeamFilm ? $<HTMLVideoElement>("#film") : null;
if (film) {
  const cover = $("#cover");
  const mp4 = film.src;
  if (film.dataset.playlist && film.canPlayType("application/vnd.apple.mpegurl")) {
    film.src = film.dataset.playlist;
  }
  film.onerror = () => {
    if (film.src !== mp4) {
      film.src = mp4;
      if (cover.hidden) void film.play().catch(() => {});
    } else {
      $("#film-error").hidden = false;
    }
  };
  cover.hidden = false;
  film.controls = false;
  $("#team-film").ontoggle = () => film.pause();
  cover.onclick = () => {
    cover.hidden = true;
    film.controls = true;
    playVideo(film);
  };
}
const quickStart = $<HTMLVideoElement>("#quickstart");
const demos = all<HTMLVideoElement>(".artifact-film, .checkout-film");
const videos = [...demos, quickStart];
if (film) videos.push(film);
for (const demo of demos) {
  // Preserve manual pauses when the reader scrolls away and back.
  let resume = true;
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) {
      resume = !demo.currentTime || !demo.paused;
      demo.pause();
    } else if (resume && !reduce.matches && quickStart.paused && (!film || film.paused)) {
      void demo.play().catch(() => {});
    }
  }, { threshold: 0.5 }).observe(demo);
  reduce.addEventListener("change", () => {
    if (reduce.matches) demo.pause();
  });
}
for (const active of videos) {
  active.onplay = () => {
    for (const other of videos) if (other !== active) other.pause();
    if (running) scene(step, false);
  };
}
function playVideo(video: HTMLVideoElement) {
  video.focus({ preventScroll: true });
  video.scrollIntoView({ block: "center", behavior: "instant" });
  void video.play().catch(() => {}); // Native controls remain available.
}
const quickPlay = $("#quick-play");
quickPlay.hidden = false;
quickStart.controls = false;
function startGuide() {
  for (const demo of demos) demo.pause();
  quickPlay.hidden = true;
  quickStart.controls = true;
  playVideo(quickStart);
}
$("#watch").onclick = quickPlay.onclick = startGuide;
document.querySelector("#review")?.addEventListener("click", () => {
  format(1);
  selectArtifact(1);
  scene(2, true);
});
play.onclick = () =>
  !started ? start() : scene(!running && step === 4 ? 0 : step, !running);
$(".schedule").onchange = () => explore();
$("#send").onclick = () => scene(3, true);
function water(value: number, root = stage) {
  $(".water", root).style.transform = `scaleX(${0.64 + value * 0.008})`;
  $("output", root).textContent = (value * 0.04).toFixed(1) + " m";
}
water(45);
const level = $<HTMLInputElement>(".level input");
level.oninput = () => {
  scene(3, false);
  water(level.valueAsNumber);
};
$("#expand").onclick = () =>
  document.fullscreenElement
    ? document.exitFullscreen()
    : demo.requestFullscreen
      ? demo.requestFullscreen()
      : demo.classList.toggle("wide");
document.addEventListener("visibilitychange", () => {
  if (document.hidden && running) scene(step, false);
});
// Reuse the actual demo markup while keeping the gallery independent of playback.
const gallery = showExampleGallery ? $(".gallery") : null;
if (gallery) {
  const artifacts = all("#demo .art");
  const galleryOrder = [3, 1, 2];
  const samples = galleryOrder.map((index) => {
    const art = artifacts[index];
    const copy = art.cloneNode(true) as HTMLElement;
    copy.removeAttribute("inert");
    copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    return copy;
  });
  $("linearGradient", samples[0]).id = "sampleFlood";
  $<SVGPathElement>(".water path", samples[0]).setAttribute(
    "fill",
    "url(#sampleFlood)",
  );
  const sampleLevel = $<HTMLInputElement>("input", samples[0]);
  sampleLevel.oninput = () => water(sampleLevel.valueAsNumber, gallery);
  all<HTMLButtonElement>(".cache button", samples[1]).forEach(
    (b, i) => (b.onclick = () => route(i === 1, -1, gallery)),
  );
  all<HTMLButtonElement>(".hops button", samples[1]).forEach(
    (b, i) =>
      (b.onclick = () => route(samples[1].classList.contains("hit"), i, gallery)),
  );
  all<HTMLButtonElement>(".revision button", samples[2]).forEach(
    (b, i) => (b.onclick = () => edit(i === 1, gallery)),
  );
  let selected = 0;
  const showSample = (i: number) => {
    selected = galleryOrder[i];
    gallery.dataset.kind = types[selected];
    samples[i].hidden = false;
    gallery.replaceChildren(samples[i]);
  };
  buttons(
    "#works",
    ["Illustration", "Diagram", "Essay"],
    showSample,
  );
  showSample(0);
  $("#openReview").onclick = () => {
    format(selected);
    selectArtifact(selected);
    scene(2, false);
  };
}
let sound = true;
let audio: AudioContext | undefined;
const toggles = all(".sound");
for (const toggle of toggles) {
  toggle.onclick = () => {
    sound = !sound;
    for (const button of toggles)
      button.setAttribute("aria-pressed", String(sound));
  };
}

function chime() {
  if (!sound || !window.AudioContext) return;
  audio ??= new AudioContext();
  if (audio.state === "suspended") void audio.resume().catch(() => {});
  const t = audio.currentTime;
  for (const [offset, frequency] of [[0, 784], [0.055, 1175]]) {
    const note = audio.createOscillator();
    const volume = audio.createGain();
    const start = t + offset;
    note.frequency.value = frequency;
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.06, start + 0.006);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.17);
    note.connect(volume).connect(audio.destination);
    note.start(start);
    note.stop(start + 0.18);
  }
}

$("#copySetup").onclick = () => {
  const button = $("#install .snippet button");
  button.focus({ preventScroll: true });
  button.click();
  $("#install .snippet").scrollIntoView({ block: "center" });
};

for (const row of all(".snippet")) {
  const button = $("button", row);
  const label = $("span", button);
  const status = $('[role="status"]', row);
  const code = $("code", row);
  let reset: number;
  button.onclick = async () => {
    clearTimeout(reset);
    button.classList.remove("copied");
    label.textContent = "Copy";
    status.textContent = "";
    try {
      await copyText(code.textContent.trim());
    } catch {
      getSelection()?.selectAllChildren(code);
      status.textContent = "Copy failed. Copy the selected text manually.";
      return;
    }
    trackSetupCopy(button);
    button.classList.add("copied");
    label.textContent = "Copied";
    status.textContent = "Copied";
    reset = window.setTimeout(() => {
      button.classList.remove("copied");
      label.textContent = "Copy";
      status.textContent = "";
    }, 2000);
    try {
      chime();
    } catch {
      // The visual confirmation still works if the browser blocks audio.
    }
  };
}
if (!reduce.matches) {
  // Wait for enough of the section to enter before starting its sequence.
  // Reset only after it leaves so small scroll reversals don't restart it.
  const entrances = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.intersectionRatio >= 0.18) entry.target.classList.add("onstage");
        else if (!entry.isIntersecting) entry.target.classList.remove("onstage");
      }
    },
    { threshold: [0, 0.18] },
  );
  all(
    ".flow,.tasteList,.specimen,.gallery,.thread,.terminal,.last,#faq",
  ).forEach((el) => entrances.observe(el));

  if (!CSS.supports("animation-timeline: scroll()")) {
    const silk = $(".silk");
    addEventListener("scroll", () => {
      if (scrollY < 1100) silk.style.translate = "0 " + scrollY * 0.38 + "px";
    }, { passive: true });
  }
}

if (matchMedia("(pointer:fine)").matches && !reduce.matches) {
  $(".hero").addEventListener("pointermove", (event) => {
    const x = event.clientX / innerWidth - 0.5;
    $(".silk").style.setProperty("--turn", x * 8 + "deg");
  });
}

// A short twist of the brand ribbon follows a moving pointer. Leave the
// browser cursor alone and stop drawing as soon as the strands catch up.
if (matchMedia("(pointer:fine)").matches) {
  const ink = $<SVGSVGElement>("#ink");
  const strands = Array.from(ink.querySelectorAll("path"));
  const trail: { x: number; y: number; time: number }[] = [];
  let drawing = false;
  function fade() {
    trail.length = 0;
    ink.style.opacity = "0";
  }
  function draw() {
    const cutoff = performance.now() - 150;
    while (trail.length && trail[0].time < cutoff) trail.shift();
    drawing = trail.length > 0;
    if (!drawing) {
      fade();
      return;
    }
    if (trail.length === 1) {
      ink.style.opacity = "0";
      requestAnimationFrame(draw);
      return;
    }
    const first = trail[0],
      last = trail[trail.length - 1];
    const distance = Math.hypot(last.x - first.x, last.y - first.y);
    ink.style.opacity = String(Math.min(0.77, distance / 130));
    const x = last.x - first.x,
      y = last.y - first.y;
    const width = Math.min(8, distance * 0.05) / Math.max(distance, 1);
    strands.forEach((line, i) => {
      const k = ((i - 3) / 3) * width;
      // Reversing the edge offsets creates the fold.
      const mid = trail[Math.floor(trail.length / 2)];
      line.setAttribute(
        "d",
        `M${first.x} ${first.y} Q${mid.x - x * 0.22 + y * k} ${mid.y - y * 0.22 - x * k} ${mid.x} ${mid.y} T${last.x} ${last.y}`,
      );
    });
    requestAnimationFrame(draw);
  }
  document.addEventListener(
    "pointermove",
    (e) => {
      if (
        reduce.matches ||
        e.pointerType !== "mouse" ||
        e.buttons ||
        (e.target instanceof Element &&
          e.target.closest("textarea, input, code, video, .stage, .specimen, .screen"))
      ) {
        fade();
        return;
      }
      const x = e.clientX,
        y = e.clientY;
      if (
        trail.length &&
        Math.hypot(
          trail[trail.length - 1].x - x,
          trail[trail.length - 1].y - y,
        ) > 100
      )
        fade();
      trail.push({ x, y, time: performance.now() });
      if (!drawing) {
        drawing = true;
        requestAnimationFrame(draw);
      }
    },
    { passive: true },
  );
  document.addEventListener("pointerleave", fade);
}

const example = types.indexOf(
  new URLSearchParams(location.search).get("example") ?? "",
);
if (example !== -1) {
  $(".review-example").hidden = false;
  format(example);
  selectArtifact(example);
  started = true;
  if (location.hash === "#demo")
    demo.scrollIntoView({ block: "center", behavior: "instant" });
}
const hint = $("#tasteHint");
const defaultHint = hint.textContent;
let resetHint: number | undefined;
$("#copyTaste").onclick = async () => {
  const prompt = $(".tasteStatus");
  try {
    await copyText(prompt.textContent);
    hint.textContent = "Prompt copied. Use it with the latest Scena skill.";
  } catch {
    getSelection()?.selectAllChildren(prompt);
    hint.textContent = "Prompt selected. Copy it with your keyboard.";
  }
  window.clearTimeout(resetHint);
  resetHint = window.setTimeout(() => (hint.textContent = defaultHint), 2500);
};
