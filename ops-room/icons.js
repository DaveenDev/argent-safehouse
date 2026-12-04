// Small inline SVG icons (stroke = currentColor, sized in em, decorative: aria-hidden). Strings only, no DOM, so Node tests import this.
// Static markup uses <span class="ico" data-icon="name" aria-hidden="true"></span>; main.js fills those once at start (mountIcons).

const PATHS = {
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  'bell-off': '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/><path d="M3 3l18 18"/>',
  alert: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4"/><path d="M12 17v.01"/>',
  gear: '<path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.2a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.2a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.2a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.5a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.2a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  cube: '<path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7L12 2.5z"/><path d="M12 12 20.5 7"/><path d="M12 12v9.5"/><path d="M12 12 3.5 7"/>',
  map: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 9v12"/>',
  'rotate-left': '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  'rotate-right': '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8v.01"/>',
  home:'<path d="M3 11 12 3l9 8"/><path d="M5 9.5V21h14V9.5"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M3 13h18"/><path d="M11 13v2h2v-2"/>',
  door: '<path d="M13 4H6v16"/><path d="M3 20h18"/><path d="M13 3.5v17l6-1.5V5z"/><path d="M15.5 12v.01"/>',
};

export const ICON_NAMES = Object.keys(PATHS);

/** The <svg> markup for `name`, or '' for an unknown name. */
export function svg(name) {
  const p = Object.hasOwn(PATHS, name) ? PATHS[name] : null;
  return p ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${p}</svg>` : '';
}

/** A decorative icon span (trusted constant markup: never pass user text as `name`). */
export const iconHtml = (name) => `<span class="ico" aria-hidden="true">${svg(name)}</span>`;

/** Fill every <span data-icon="..."> under `root`. */
export function mountIcons(root = document) {
  for (const n of root.querySelectorAll('[data-icon]')) { n.classList.add('ico'); n.setAttribute('aria-hidden', 'true'); n.innerHTML = svg(n.dataset.icon); }
}

/** Replace the content of a button with an icon and a text label (the text is set with textContent). */
export function setIconLabel(btn, name, text) {
  const ico = document.createElement('span');
  ico.className = 'ico'; ico.setAttribute('aria-hidden', 'true'); ico.innerHTML = svg(name);
  if (!text) { btn.replaceChildren(ico); return; }          // icon-only button
  const label = document.createElement('span'); label.textContent = text;
  btn.replaceChildren(ico, document.createTextNode(' '), label);
}
