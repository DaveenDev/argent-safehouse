// Only one Ops Room tab may act on the Handler's to-do list (send items, finish them). Every tab shows the list, but a second
// tab cannot see what the first tab typed into the Handler, so it must not dispatch into a Handler that tab keeps busy.
// The Web Locks API gives that: the first tab takes the lock and keeps it until it closes or release() is called (a stopped
// sync lets go, so it never leaves a stuck leader); the other tabs queue for it and take over then. Without a usable Web Locks
// every tab may dispatch (the claim on the Wire still stops the same item being sent twice). `locks` is injected for tests.
export function electLeader(locks = globalThis.navigator?.locks, name = 'argent-handler-todo-dispatch') {
  let leader = !locks?.request, released = false, letGo = null;
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  if (locks?.request) {
    const hold = () => {
      if (released) return undefined;
      leader = true;
      return new Promise((res) => { letGo = res; });                 // held until release() or the tab goes away
    };
    try { Promise.resolve(locks.request(name, ctl ? { signal: ctl.signal } : {}, hold)).catch(() => { if (!released) leader = true; }); }
    catch { leader = true; }
  }
  return {
    isLeader: () => leader && !released,
    /** Stop acting on the list and give the lock to the next tab. */
    release() { released = true; leader = false; letGo?.(); ctl?.abort(); },
  };
}
