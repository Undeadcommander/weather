// The curtains of Northern Lights, between the header's sky and the theme picture's stars and trees. Light travels
// along them, and the rays stretch and settle as it passes.
const WIDTH = 1600;
const FIRST = 420;
const RAY = 11;
const COLUMN = 4;
const FRAME_MS = 32;
const STORE_KEY = "skylens.moving-lights";
const { sin, abs, min } = Math;

// From the farthest curtain to the nearest. Each color is a place from top to bottom, a color and its strength.
const CURTAINS = [
  { seed: 15, base: 78, height: 92, colors: [[0, "90 108 245", 0], [.6, "90 108 245", .7], [1, "47 168 232", 0]] },
  { seed: 3, base: 96, height: 120, colors: [[0, "90 108 245", 0], [.4, "90 108 245", .75], [.68, "47 168 232", .7], [.86, "56 220 171", .9], [1, "56 220 171", 0]] },
  { seed: 8, base: 122, height: 100, colors: [[0, "47 168 232", 0], [.72, "92 236 196", .7], [1, "92 236 196", 0]] },
];

// The same uneven rays on every visit.
function randomFrom(seed) {
  return () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

function hang({ seed, base, height, colors }) {
  const random = randomFrom(seed + 41);
  const rays = Array.from({ length: Math.ceil((WIDTH - FIRST) / RAY) + 2 }, () => .85 + random() * .3);
  const columns = [];
  for (let x = FIRST; x < WIDTH; x += COLUMN) {
    const place = (x - FIRST) / RAY;
    const ray = Math.floor(place);
    const uneven = rays[ray] + (rays[ray + 1] - rays[ray]) * (place - ray);
    columns.push({
      x,
      bottom: base + 20 * sin(x / 120 + seed) + 9 * sin(x / 47 + seed * 2),
      height: height * (.62 + .38 * sin(x / 90 + seed * 3)) * uneven,
      strength: (.35 + .5 * abs(sin(x / 70 + seed))) * min(1, (x - 410) / 260),
    });
  }
  // One thin strip of the colors, stretched for every column.
  const strip = document.createElement("canvas");
  strip.width = 1;
  strip.height = 64;
  const context = strip.getContext("2d");
  if (context) {
    const gradient = context.createLinearGradient(0, 0, 0, strip.height);
    for (const [stop, color, strength] of colors) gradient.addColorStop(stop, `rgb(${color} / ${strength})`);
    context.fillStyle = gradient;
    context.fillRect(0, 0, 1, strip.height);
  }
  return { columns, strip };
}

// toggle is the switch that stops the motion.
export function createAurora(canvas, toggle) {
  // Small on purpose: stretching it to the header's size softens the curtains.
  const context = canvas.getContext("2d");
  if (!context) return;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const root = document.documentElement;
  let curtains = null;
  let onScreen = false;
  let frame = 0;
  let last = 0;
  // Seconds of motion so far. It stands still with the picture, so nothing jumps when the motion goes on.
  let time = 0;

  try { toggle.checked = localStorage.getItem(STORE_KEY) !== "off"; } catch {}

  const isShown = () => root.dataset.theme === "dark" && !root.dataset.palette && !("slow" in root.dataset);

  function draw() {
    curtains ??= CURTAINS.map(hang);
    context.clearRect(0, 0, canvas.width, canvas.height);
    curtains.forEach(({ columns, strip }, index) => {
      const phase = index * 2.1;
      // Neighbors move in opposite directions.
      const flow = (index % 2 ? -1 : 1) * time;
      for (const { x, bottom, height, strength } of columns) {
        const wave = .6 * sin(x / 170 - flow * .42 + phase) + .4 * sin(x / 61 + flow * .31 + phase * 2);
        const flicker = .5 * sin(x / 23 - flow * .9 + phase) + .5 * sin(x / 37 + time * .63 + phase);
        const tall = height * (1 + .21 * wave + .135 * flicker);
        const low = bottom + 2 * sin(x / 140 - flow * .38 + phase);
        context.globalAlpha = min(1, strength * (1 + .5 * wave + .15 * flicker));
        context.drawImage(strip, x / COLUMN, (low - tall) / 2, 1, tall / 2);
      }
    });
  }

  function move(now) {
    frame = requestAnimationFrame(move);
    if (now - last < FRAME_MS) return;
    time += min(now - last, 100) / 1000;
    last = now;
    draw();
  }

  function update(event) {
    cancelAnimationFrame(frame);
    frame = 0;
    if (document.hidden || !isShown()) return;
    // The observer only reports later, but a theme's cross-fade needs the picture at once.
    if (onScreen || event?.type === "themechange") draw();
    if (onScreen && toggle.checked && !reducedMotion.matches) {
      last = performance.now();
      frame = requestAnimationFrame(move);
    }
  }

  document.addEventListener("themechange", update);
  document.addEventListener("visibilitychange", update);
  toggle.addEventListener("change", () => {
    try { localStorage.setItem(STORE_KEY, toggle.checked ? "on" : "off"); } catch {}
    update();
  });
  reducedMotion.addEventListener("change", update);
  new IntersectionObserver((entries) => {
    const next = entries.at(-1).isIntersecting;
    if (next === onScreen) return;
    onScreen = next;
    update();
  }).observe(canvas);
}
