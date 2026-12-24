import { lineStyle } from "./model.js";

const SVG = "http://www.w3.org/2000/svg";
const fields = Object.fromEntries([...document.querySelectorAll("[id]")].map((node) => [node.id, node]));
export const $ = (id) => fields[id];

export function text(tag, value, className) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

export function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  const use = document.createElementNS(SVG, "use");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

export function setIcon(svg, name) {
  if (svg.dataset.weather === name) return;
  svg.querySelector("use").setAttribute("href", `#icon-${name}`);
  svg.dataset.weather = name;
}

export function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

export function setAttribute(node, name, value) {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

// A short sample of a source's line, in its color and dash.
const KEY_DASHES = ["none", "6 6", ".5 7", "7 5 .5 5"];
export function lineKey(slot) {
  const { color, dash } = lineStyle(slot);
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "line-key");
  svg.setAttribute("viewBox", "0 0 20 4");
  svg.setAttribute("aria-hidden", "true");
  svg.dataset.line = color;
  const line = document.createElementNS(SVG, "line");
  for (const [name, value] of Object.entries({ x1: 2, x2: 18, y1: 2, y2: 2, "stroke-dasharray": KEY_DASHES[dash] })) line.setAttribute(name, value);
  svg.append(line);
  return svg;
}

// Full name with room to spare, short name in tight layouts.
export function sourceNames({ name, short }) {
  return [text("span", name, "wide"), text("span", short, "narrow")];
}

// Puts nodes in order without touching the ones already in place, so focus and scroll survive.
export function arrange(parent, nodes) {
  nodes.forEach((node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
  });
  while (parent.children.length > nodes.length) parent.lastElementChild.remove();
}
