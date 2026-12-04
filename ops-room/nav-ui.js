// Primary navigation, the DOM side. The links are real anchors (#command ... #settings), so Tab, Enter, middle click,
// back and forward work without extra code. The page is switched by one attribute on <main> (style.css hides the Command
// layout while another page shows) and the hidden attribute of each page.
import { VIEWS, VIEW_TITLES, hashFor, viewFromHash, parseRoute, badgeText, inboxLabel } from './nav-state.js';

export function mountNav(doc = document) {
  const win = doc.defaultView;
  const main = doc.getElementById('main');
  const nav = doc.getElementById('primary-nav');
  const links = [...nav.querySelectorAll('a[data-nav]')];
  const badge = doc.getElementById('nav-inbox-n');
  const subs = new Set(), routeSubs = new Set();
  const baseTitle = doc.title;
  let route = parseRoute(win.location.hash);
  let view = route.view;
  const tell = (set, ...args) => { for (const cb of set) { try { cb(...args); } catch (e) { console.warn('view listener failed:', e); } } };

  function placeBelowHeader() {
    const bar = doc.querySelector('header.bar');
    if (bar) main.style.setProperty('--bar-h', `${Math.max(0, Math.round(bar.getBoundingClientRect().bottom))}px`);
  }

  // each page gets a close button; a click on the dimmed backdrop and Esc close it too (back to Command)
  const close = () => { if (view !== 'command') api.show('command'); };
  for (const v of VIEWS) {
    const page = doc.getElementById(`view-${v}`);
    const card = page?.querySelector('.page-in');
    if (!card) continue;
    const btn = doc.createElement('button');
    btn.type = 'button'; btn.className = 'page-close'; btn.textContent = '×';
    btn.setAttribute('aria-label', `Close ${VIEW_TITLES[v]}`); btn.title = 'Close (Esc)';
    btn.addEventListener('click', close);
    card.prepend(btn);
    page.addEventListener('mousedown', (e) => { if (e.target === page) close(); });
  }
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || view === 'command') return;
    // a dialog on top takes Esc first (open only when nothing around it is hidden, as main.js decides)
    if ([...doc.querySelectorAll('[aria-modal="true"]:not([hidden]), .team-pop:not([hidden])')].some((n) => !n.closest('[hidden]'))) return;
    close();
  });
  win.addEventListener('resize', () => { if (view !== 'command') placeBelowHeader(); });

  function paint() {
    main.dataset.page = view;
    // pages are popups over the Command layout: the background is inert while one is open, and the popup starts under the header
    const popup = view !== 'command';
    for (const el of main.children) if (!el.classList.contains('page')) el.inert = popup && !el.matches('.notice, .ns-overlay, .tac-detail');
    placeBelowHeader();
    for (const a of links) {
      if (a.dataset.nav === view) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    for (const v of VIEWS) {
      const page = doc.getElementById(`view-${v}`);
      if (page) page.hidden = v !== view;
    }
    doc.title = view === 'command' ? baseTitle : `${VIEW_TITLES[view]} · ${baseTitle}`;
    // on a very narrow screen the nav row scrolls sideways: keep the current page's link in it (the page itself never moves)
    const here = links.find((a) => a.dataset.nav === view);
    if (here && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = here.offsetLeft - links[0].offsetLeft - 24;
  }

  function apply(next) {
    if (JSON.stringify(next) === JSON.stringify(route)) return;
    const from = view;
    route = next;
    view = next.view;
    if (view !== from) {
      paint();
      tell(subs, view, from);
    }
    if (route === next) tell(routeSubs, route);   // a listener may have moved on already
  }

  win.addEventListener('hashchange', () => apply(parseRoute(win.location.hash, route)));
  paint();

  const api = {
    current: () => view,
    /** Switch now (listeners run before this returns) and write the hash. */
    show(next) {
      const to = viewFromHash(hashFor(next), view);
      if (to === view) return;
      apply({ view: to });
      win.location.hash = hashFor(to);
    },
    route: () => route,
    /** Go to a hash with a detail part (#projects/<id>/board); listeners run before this returns. */
    go(hash) {
      apply(parseRoute(hash, route));
      if (win.location.hash !== hash) win.location.hash = hash;
    },
    onChange(cb) { subs.add(cb); return () => subs.delete(cb); },
    onRoute(cb) { routeSubs.add(cb); return () => routeSubs.delete(cb); },
    /** The number on the Inbox tab: text only when it changes. */
    setInbox(n) {
      const text = badgeText(n);
      if (badge.textContent !== text) badge.textContent = text;
      badge.hidden = !text;
      const link = badge.closest('a');
      const label = inboxLabel(n);
      if (link.getAttribute('aria-label') !== label) link.setAttribute('aria-label', label);
    },
  };
  return api;
}
