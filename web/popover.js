// A panel under a header button: closes on Escape, an outside press, or its own close button.
export function createPopover(button, panel, onOpen, onClose) {
  function close(focus = false) {
    if (panel.hidden) return;
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    onClose?.();
    if (focus) button.focus();
  }
  button.addEventListener("click", () => {
    if (!panel.hidden) return close();
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    onOpen?.();
  });
  panel.querySelector("[data-close]")?.addEventListener("click", () => close(true));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) close(panel.contains(document.activeElement));
  });
  document.addEventListener("pointerdown", (event) => {
    if (!panel.contains(event.target) && !button.contains(event.target)) close();
  });
  // Tabbing away, from the panel or its button, leaves nothing covering the page.
  document.addEventListener("focusin", (event) => {
    if (!panel.contains(event.target) && !button.contains(event.target)) close();
  });
  return { close };
}
