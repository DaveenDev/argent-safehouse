// What to do with a Wire snapshot (the event the stream sends first on every connection, replaying its recent events).
// The first one builds the office. A snapshot after a dropped connection must not wipe it (agents would vanish and walk in
// again, bubbles and selections reset): it only adds the events the page has not seen. Pure, no DOM: Node tests drive it.

export function createSnapshotMerge() {
  let lastAt = null;   // the newest Wire event time (ms, the Wire's clock) the page has applied; null before the first snapshot

  const num = (v) => (Number.isFinite(v) ? v : null);

  return {
    /** A live stream event was applied: remember how far the page has seen (pass the event's own `at`, as the Wire sent it). */
    note(at) { const n = num(at); if (n != null && (lastAt == null || n > lastAt)) lastAt = n; },

    /**
     * { reset, events } for a snapshot's event list.
     *   first snapshot             -> reset, every event
     *   later, overlapping what was seen (oldest event at or before the last one seen) -> keep state, only newer events
     *   later, no overlap (Wire restarted, or a gap longer than its history) -> reset, every event
     *   later, empty (Wire lost its history, e.g. it restarted) -> reset: the Wire's truth is an empty office
     */
    plan(events) {
      const list = Array.isArray(events) ? events : [];
      if (lastAt == null) {
        for (const e of list) this.note(e?.at);
        return { reset: true, events: list };
      }
      if (!list.length) { lastAt = null; return { reset: true, events: list }; }
      // no overlap: the oldest event is newer than anything the page saw, so the Wire restarted (its history is in memory only)
      // or more events passed than it keeps; the page cannot tell what it missed, so it rebuilds from the snapshot
      const times = list.map((e) => num(e?.at)).filter((n) => n != null);
      if (!times.length || Math.min(...times) > lastAt) { lastAt = null; return this.plan(list); }
      const fresh = list.filter((e) => num(e?.at) != null && e.at > lastAt);
      for (const e of fresh) this.note(e.at);
      return { reset: false, events: fresh };
    },
  };
}
