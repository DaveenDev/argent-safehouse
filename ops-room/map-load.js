// Loads the office layout (map.json) for main.js. Without it nothing can be drawn, so a failed load (Wire down, bad
// file, bad JSON) shows a visible notice with a Reload button instead of leaving a dead page behind an uncaught error.
// No imports: a plain module that Node tests drive with a fake fetch and a fake document.

/** The notice text for a failed load. Plain text only: it is set with textContent, never as HTML. */
export function mapErrorText(err) {
  const why = String(err?.message ?? err ?? 'unknown error').slice(0, 160);
  return `The Ops Room could not load its office map (${why}). Check that the Wire is running, then reload.`;
}

/** Shows the notice in `doc` (role=alert, with a Reload button). Returns the element. */
export function showMapError(doc, err) {
  const box = doc.createElement('div');
  box.className = 'map-error';
  box.setAttribute('role', 'alert');
  const p = doc.createElement('p');
  p.textContent = mapErrorText(err);
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Reload';
  btn.addEventListener('click', () => globalThis.location?.reload());
  box.append(p, btn);
  doc.body.append(box);
  return box;
}

/** Fetch and parse map.json. Resolves to the map, or to null after showing the notice (never rejects). */
export async function loadMap({ fetchFn = (...a) => fetch(...a), doc = globalThis.document, url = 'map.json' } = {}) {
  try {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const map = await res.json();
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('not a map');
    return map;
  } catch (err) {
    console.warn('map.json failed to load:', err);
    try { showMapError(doc, err); } catch { /* no document: the console warning is all there is */ }
    return null;
  }
}
