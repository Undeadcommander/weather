import { SOURCES } from "../shared/weather.js";
import { $, icon, text } from "./dom.js";
import { REGIONS, lineStyle } from "./model.js";

const plain = (value) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const coverage = (source) => source.coverage.replace(/ via (Open-Meteo|Bright Sky)$/, "").replace(/^Global · /, "");

export function createSourcesPanel({ onOpen, onToggle, onFavorite, onFavoritesOnly, onIncludeAll, onUncheckAll, onReset }) {
  const dialog = $("sources");
  const query = $("source-query");
  const cards = new Map();

  function createCard(source) {
    const card = text("li", "", "source");
    card.dataset.source = source.id;
    const about = document.createElement("div");
    const status = text("small", "", "source-status");
    const description = text("small", coverage(source));
    // On smaller desktops the short name keeps a row to three lines.
    const name = text("b", "", "source-name");
    name.append(text("span", source.name, "full-name"), text("span", source.short, "short-name"));
    about.append(name, description, status);
    const favorite = text("button", "", "star");
    favorite.type = "button";
    favorite.setAttribute("aria-label", `Favorite ${source.name}`);
    favorite.append(icon("star"));
    favorite.addEventListener("click", () => onFavorite(source));
    const toggle = text("label", "", "switch");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.setAttribute("aria-label", `Compare ${source.name}`);
    input.addEventListener("change", () => onToggle(source, input.checked));
    toggle.append(input, text("span", "", "track"));
    card.append(text("i", "", "dot"), about, favorite, toggle);
    cards.set(source.id, { card, description, status, favorite, input, words: plain(`${source.name} ${source.short} ${coverage(source)}`) });
    return card;
  }

  const regionOf = new Map(SOURCES.map(({ id, region }) => [id, REGIONS.find((group) => group.id === region)]));
  const groups = REGIONS.map((region) => {
    const group = text("section", "", "source-group");
    group.dataset.region = region.id;
    const head = text("div", "", "source-group-head");
    const heading = text("h3", region.name);
    const note = text("span", "", "hint");
    head.append(heading, note);
    const list = document.createElement("ul");
    list.setAttribute("aria-label", region.name);
    list.append(...SOURCES.filter((source) => source.region === region.id).map(createCard));
    group.append(head, list);
    return { region, group, note };
  });
  $("source-list").prepend(...groups.map(({ group }) => group));
  query.placeholder = `Search ${SOURCES.length} sources`;

  function filter() {
    const words = plain(query.value).split(/\s+/).filter(Boolean);
    for (const { card, words: own } of cards.values()) card.hidden = !words.every((word) => own.includes(word));
    for (const { group } of groups) group.hidden = !group.querySelector("li:not([hidden])");
    $("no-source").hidden = groups.some(({ group }) => !group.hidden);
  }
  query.addEventListener("input", filter);
  query.addEventListener("keydown", (event) => {
    // Escape clears the search first; the next one closes the panel.
    if (event.key !== "Escape" || !query.value) return;
    event.preventDefault();
    query.value = "";
    filter();
  });

  $("favorites-only").addEventListener("change", () => onFavoritesOnly($("favorites-only").checked));
  const includeAll = $("include-all");
  includeAll.addEventListener("click", () => {
    if (includeAll.getAttribute("aria-disabled") !== "true") onIncludeAll();
  });
  const uncheckAll = $("uncheck-all");
  uncheckAll.addEventListener("click", () => {
    if (uncheckAll.getAttribute("aria-disabled") !== "true") onUncheckAll();
  });
  const reset = $("reset-sources");
  reset.addEventListener("click", () => {
    if (reset.getAttribute("aria-disabled") !== "true") onReset();
  });
  for (const button of document.querySelectorAll("[data-open-sources]")) {
    button.addEventListener("click", () => {
      onOpen();
      query.value = "";
      filter();
      dialog.showModal();
      $("source-list").scrollTop = 0;
      // Not the search field: on a phone that would open the keyboard over the list.
      $("sources-heading").focus({ preventScroll: true });
    });
  }
  // Fades out, then closes: only some browsers can fade a dialog that is already closed.
  async function close() {
    dialog.classList.add("closing");
    await Promise.allSettled(dialog.getAnimations().map(({ finished }) => finished));
    if (dialog.classList.contains("closing")) dialog.close();
  }
  dialog.addEventListener("close", () => dialog.classList.remove("closing"));
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  dialog.querySelector("[data-close]").addEventListener("click", close);
  // Only the backdrop itself: everything inside the panel is a child.
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (event) => { pressedOutside = event.target === dialog; });
  dialog.addEventListener("click", (event) => { if (pressedOutside && event.target === dialog) close(); });

  // statusOf(id) returns { status, note, loading }; covers(region) whether the group reaches the place;
  // include is what the button for all sources can do: "add", "undo", or "none" once they are all on.
  // uncheck and reset are the same for turning all off and for the defaults: "none" when that is already so.
  return function update({ enabled, favorites, favoritesOnly, slots }, statusOf, covers, place, { include, uncheck, reset: defaults }) {
    for (const [id, { card, description, status, favorite, input }] of cards) {
      const on = enabled.includes(id);
      const isFavorite = favorites.includes(id);
      const { status: state, note: ownNote, loading } = on ? statusOf(id) : { status: "off", note: "" };
      // The heading already says it for a whole region.
      const note = state === "outside" && !covers(regionOf.get(id)) ? "" : ownNote;
      input.checked = on;
      favorite.setAttribute("aria-pressed", String(isFavorite));
      favorite.title = isFavorite ? "Remove from favorites" : "Add to favorites";
      card.dataset.status = state;
      card.classList.toggle("loading", Boolean(loading));
      if (on) card.dataset.line = lineStyle(slots[id]).color;
      else delete card.dataset.line;
      status.textContent = note;
      status.hidden = !note;
      // In its place, so the row keeps its height.
      description.hidden = Boolean(note);
    }
    for (const { region, note } of groups) note.textContent = covers(region) ? "" : `Doesn’t cover ${place}`;
    $("favorites-only").checked = favoritesOnly;
    includeAll.textContent = { add: "Include all sources in my area", undo: "Undo include all", none: "All sources in your area are on" }[include];
    includeAll.setAttribute("aria-disabled", String(include === "none"));
    uncheckAll.textContent = uncheck === "undo" ? "Undo uncheck all" : "Uncheck all";
    uncheckAll.setAttribute("aria-disabled", String(uncheck === "none"));
    reset.textContent = defaults === "undo" ? "Undo reset" : "Reset to default";
    reset.setAttribute("aria-disabled", String(defaults === "none"));
  };
}
