// Follows a mouse or finger across the hours of a chart. indexAt maps a clientX to an hour index
// (or null outside the hours); onHover gets each new index and null at the end; onSelect the choice.
export function scrub(target, indexAt, onHover, onSelect) {
  let hovered = null;
  // Pointer moves are coalesced to one hover update per frame.
  let frame = 0;
  let pendingX = 0;

  function hoverAt(clientX) {
    const index = indexAt(clientX);
    if (index === null) return end();
    if (index === hovered) return;
    hovered = index;
    onHover(index);
  }

  function end() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (hovered === null) return;
    hovered = null;
    onHover(null);
  }

  // Touch: a finger acts like a hovering mouse, and lifting it chooses the hour it is on. The target
  // keeps touch-action: pan-y, so a vertical swipe still scrolls the page (the browser then cancels
  // the pointer). Choosing on release doesn't wait for the synthesized click, which browsers may drop.
  let touchId = null;
  let touchHandled = false;
  target.addEventListener("pointerdown", (event) => {
    touchHandled = false;
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    touchId = event.pointerId;
    // What is under the finger may be redrawn when a forecast arrives; the target itself stays.
    target.setPointerCapture(touchId);
    hoverAt(event.clientX);
  });
  target.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" && event.pointerId !== touchId) return;
    pendingX = event.clientX;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      hoverAt(pendingX);
    });
  });
  target.addEventListener("pointerup", (event) => {
    if (event.pointerId !== touchId) return;
    touchId = null;
    touchHandled = true;
    const index = indexAt(event.clientX);
    end();
    if (index !== null) onSelect(index);
  });
  target.addEventListener("pointercancel", (event) => {
    if (event.pointerId !== touchId) return;
    touchId = null;
    touchHandled = true;
    end();
  });
  target.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") end();
  });
  target.addEventListener("contextmenu", (event) => {
    if (touchId !== null) event.preventDefault();
  });
  target.addEventListener("click", (event) => {
    if (touchHandled) return;
    const index = indexAt(event.clientX);
    if (index !== null) onSelect(index);
  });
}
