export function initializeTheme() {
  if (!window.skylensTheme) return;
  const container = document.getElementById("themes");
  const { THEMES, load, apply } = window.skylensTheme;
  const system = matchMedia("(prefers-color-scheme: dark)");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let state = load();

  const options = Object.entries(THEMES).map(([id, theme]) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "theme";
    option.dataset.themeId = id;
    const swatch = document.createElement("span");
    swatch.className = "theme-swatch";
    swatch.setAttribute("aria-hidden", "true");
    for (const color of ["bar", "page", "surface", "accent"]) swatch.style.setProperty(`--swatch-${color}`, theme[color]);
    option.append(swatch, theme.label);
    return option;
  });
  container.append(...options);

  function save() {
    try {
      if (state.mode) localStorage.setItem("skylens.theme", state.mode);
      for (const mode of ["light", "dark"]) localStorage.setItem(`skylens.palette.${mode}`, state.palettes[mode]);
    } catch {}
  }

  function paint() {
    const id = apply(state);
    for (const option of options) option.setAttribute("aria-pressed", String(option.dataset.themeId === id));
    document.dispatchEvent(new Event("themechange"));
  }

  // The browser cross-fades snapshots of the old and new page, so every color (and the chart) changes in step.
  function render(animate = true) {
    if (animate && !reducedMotion.matches && document.startViewTransition && !document.hidden) {
      document.startViewTransition(paint);
    } else {
      paint();
    }
  }

  render(false);
  let latest = 0;
  container.addEventListener("click", async (event) => {
    const option = event.target.closest(".theme");
    const id = option?.dataset.themeId;
    if (!id || state.mode && id === state.palettes[state.mode]) return;
    state.mode = THEMES[id].mode;
    state.palettes[state.mode] = id;
    save();
    const choice = ++latest;
    // The header picture loads first, so it is already there when the colors change. A very slow connection has none yet.
    if (!("slow" in document.documentElement.dataset)) {
      const picture = new Image();
      picture.src = `./assets/theme-${id}.svg`;
      await Promise.race([picture.decode().catch(() => {}), new Promise((done) => setTimeout(done, 300))]);
    }
    if (choice === latest) render();
  });
  system.addEventListener("change", () => {
    if (!state.mode) render();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== null && !event.key.startsWith("skylens.theme") && !event.key.startsWith("skylens.palette.")) return;
    latest++;
    state = load();
    render();
  });
}
