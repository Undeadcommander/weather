import { $, arrange, icon, setIcon, text } from "./dom.js";
import { hourLabel, localHour } from "./model.js";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
export const widescreen = matchMedia("(min-width: 1800px)");

// A last day that stops before the evening has no high and low yet; say how far it goes instead.
function partialDay({ high, last }, isLast, timezone) {
  return isLast && high === null && last !== null && localHour(last, timezone) < 20;
}

function gapText(overview, isLast, timezone) {
  if (partialDay(overview, isLast, timezone)) return `Until ${hourLabel(overview.last, timezone)}`;
  if (overview.sources < 2) return overview.sources ? "1 source" : "No temp";
  if (overview.gap === null) return "No overlap";
  return overview.gap ? `${overview.gap}° apart` : "All agree";
}

export function createDayStrip(onPick) {
  const strip = $("day-strip");
  const list = $("days");
  const back = $("days-back");
  const on = $("days-on");
  const cards = new Map();
  let centered = null;
  let previousDays;
  let previousSelection;

  function createCard(key) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "day";
    button.dataset.day = key;
    const name = text("b", "");
    const date = text("small", "");
    const head = text("span", "", "day-name");
    head.append(name, " ", date);
    const sky = icon("cloud");
    const high = text("b", "");
    const low = text("small", "");
    const temps = text("span", "", "day-temps");
    temps.append(sky, text("span", ", high ", "sr-only"), high, text("span", ", low ", "sr-only"), low, text("span", ", ", "sr-only"));
    const upTo = text("span", "Up to ", "up-to");
    const gapValue = text("span", "");
    const gap = text("span", "", "day-gap");
    gap.append(upTo, gapValue);
    button.append(head, temps, gap);
    return { button, name, date, sky, high, low, gap, upTo, gapValue };
  }

  function edges() {
    const vertical = widescreen.matches;
    const offset = vertical ? list.scrollTop : list.scrollLeft;
    const remaining = vertical ? list.scrollHeight - list.clientHeight : list.scrollWidth - list.clientWidth;
    const atStart = offset < 4;
    const atEnd = offset > remaining - 4;
    strip.classList.toggle("fade-start", !atStart);
    strip.classList.toggle("fade-end", !atEnd);
    back.setAttribute("aria-disabled", String(atStart));
    on.setAttribute("aria-disabled", String(atEnd));
  }

  function center(smooth) {
    const card = list.querySelector('[aria-pressed="true"]');
    if (!card) return;
    if (widescreen.matches) {
      // Keep the list still when clicking a visible day.
      if (card.offsetTop < list.scrollTop || card.offsetTop + card.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = card.offsetTop - (list.clientHeight - card.offsetHeight) / 2;
      }
      return;
    }
    const left = card.offsetLeft - (list.clientWidth - card.offsetWidth) / 2;
    list.scrollTo({ left, behavior: smooth && !reducedMotion.matches ? "smooth" : "instant" });
  }

  const slide = (direction) => list.scrollBy({
    left: direction * list.clientWidth * .8, behavior: reducedMotion.matches ? "instant" : "smooth",
  });
  back.addEventListener("click", () => slide(-1));
  on.addEventListener("click", () => slide(1));
  list.addEventListener("scroll", edges, { passive: true });
  function layout() {
    if (widescreen.matches) {
      strip.classList.remove("scrolls");
      edges();
      return;
    }
    // Check the full width without the arrows. Measuring the narrower list alone
    // would leave arrows behind after the window grows.
    const left = list.scrollLeft;
    strip.classList.remove("scrolls");
    strip.classList.toggle("scrolls", list.scrollWidth > list.clientWidth + 1);
    if (left && list.scrollLeft !== left) list.scrollLeft = left;
    edges();
  }
  new ResizeObserver(() => {
    layout();
    center(false);
  }).observe(strip);
  document.fonts?.addEventListener("loadingdone", layout);
  list.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-day]");
    if (button) onPick(button.dataset.day);
  });

  function fill(days, selected, timezone) {
    const gaps = days.map(({ overview }) => overview?.gap ?? 0).sort((a, b) => b - a);
    // Only the few days that stand out are bold.
    const usual = days.length > 3 ? gaps[3] : Infinity;
    const known = new Set(days.map(({ key }) => key));
    for (const key of cards.keys()) if (!known.has(key)) cards.delete(key);
    arrange(list, days.map(({ key, name, date, overview }, index) => {
      if (!cards.has(key)) cards.set(key, createCard(key));
      const card = cards.get(key);
      card.name.textContent = name;
      card.date.textContent = date;
      card.button.disabled = !overview;
      card.button.classList.toggle("blank", !overview);
      card.button.setAttribute("aria-pressed", String(key === selected));
      const label = overview ? gapText(overview, index === days.length - 1, timezone) : "";
      card.sky.classList.toggle("no-icon", !overview?.condition);
      if (overview?.condition) {
        setIcon(card.sky, overview.condition.icon);
        card.sky.removeAttribute("aria-hidden");
        card.sky.setAttribute("role", "img");
        card.sky.setAttribute("aria-label", overview.condition.label);
      } else {
        card.sky.removeAttribute("role");
        card.sky.removeAttribute("aria-label");
        card.sky.setAttribute("aria-hidden", "true");
      }
      card.high.textContent = overview ? overview.high === null ? "—" : `${overview.high}°` : "";
      card.low.textContent = overview?.low == null ? "" : `${overview.low}°`;
      card.gapValue.textContent = label;
      card.upTo.hidden = !label.endsWith("apart");
      card.gap.classList.toggle("far", (overview?.gap ?? 0) > usual);
      return card.button;
    }));
    layout();
  }

  // days: { key, name, date, overview }. Without overviews the strip holds its shape with blanks.
  return function update(days, selected, timezone) {
    if (days !== previousDays) {
      fill(days, selected, timezone);
      previousDays = days;
    } else if (selected !== previousSelection) {
      cards.get(previousSelection)?.button.setAttribute("aria-pressed", "false");
      cards.get(selected)?.button.setAttribute("aria-pressed", "true");
    } else return;
    previousSelection = selected;
    const ready = days.some(({ overview }) => overview);
    if (ready && centered !== selected) {
      center(centered !== null);
      centered = selected;
    }
  };
}
