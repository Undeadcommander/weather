(() => {
  // Each theme belongs to a light or dark mode. The default theme of a mode needs no data-palette.
  // bar is the top of the header, which phone browsers continue in their own toolbar.
  const THEMES = {
    coast: { mode: "light", label: "Clear Coast", bar: "#0b4a9c", page: "#f0f8fb", surface: "#fff", accent: "#c2410c" },
    snow: { mode: "light", label: "First Snow", bar: "#d5e0e8", page: "#f5f8fa", surface: "#fff", accent: "#b3283f" },
    golden: { mode: "light", label: "Golden Hour", bar: "#ffc98f", page: "#fff8f1", surface: "#fffefc", accent: "#8f2f63" },
    aurora: { mode: "dark", label: "Northern Lights", bar: "#061529", page: "#081222", surface: "#101e35", accent: "#ffc46b" },
    storm: { mode: "dark", label: "Thunderstorm", bar: "#15181e", page: "#121418", surface: "#1c1f25", accent: "#ffd23f" },
    moon: { mode: "dark", label: "Full Moon", bar: "#000", page: "#000", surface: "#0f1012", accent: "#c7d3e6" },
  };
  const DEFAULTS = { light: "coast", dark: "aurora" };
  const root = document.documentElement;
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };

  // A null mode means "follow the system".
  function load() {
    const saved = read("skylens.theme");
    const palette = mode => {
      const id = read(`skylens.palette.${mode}`);
      return THEMES[id]?.mode === mode ? id : DEFAULTS[mode];
    };
    return {
      mode: saved === "light" || saved === "dark" ? saved : null,
      palettes: { light: palette("light"), dark: palette("dark") },
    };
  }

  function apply(state) {
    const mode = state.mode ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const id = state.palettes[mode];
    root.dataset.theme = mode;
    if (id === DEFAULTS[mode]) delete root.dataset.palette;
    else root.dataset.palette = id;
    document.querySelector('meta[name="theme-color"]').content = THEMES[id].bar;
    return id;
  }

  window.skylensTheme = { THEMES, load, apply };
  apply(load());

  // The font and the header picture would take most of a very slow connection from the script, so there
  // they wait until the weather shows (app.js removes the mark). Everywhere else the font starts now.
  // Safari and Firefox don't report the connection, and count as fast.
  // Browsers name a connection by its delay alone, so its speed (in Mbps) counts as well.
  const { effectiveType, downlink } = navigator.connection ?? {};
  if (/2g$/.test(effectiveType) || downlink < .25) root.dataset.slow = "";
  else {
    document.head.append(Object.assign(document.createElement("link"), {
      rel: "preload", href: "./assets/dm-sans.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous",
    }));
  }
})();
