// The Tactical room follows the selected project (the Chat panel's project switcher). The decisions live here, away from main.js,
// so they are tested in node with fakes: which session the room shows, what View and Ask do, and when a Wire event may move the room.
//
// panel: { selected(), selectedSession(), selectedName?(), projectOfSession(session), select(tabId, opts) }   (console-panel.js)
// tac:   { followProject(session, name), unfollow(), setSession(id), onPin?(), explainIssue(issue), ui?: { busy(), composeAbout(issue) } }

export function createTorFollow({ panel, tac }) {
  /** The room shows the selected project's Handler session, or an empty "waiting for <project>" table. No project selected: the room picks for itself. */
  function syncFollow() {
    if (!panel.selected()) { tac.unfollow(); return; }
    tac.followProject(panel.selectedSession(), panel.selectedName?.() ?? '');
  }

  /**
   * An issue of a console-hosted project: select that project first (never starting a Handler), then follow it.
   * false for an external session (no project tab): the selection stays as it is and the caller opens the room on that session.
   */
  async function selectProjectOf(session) {
    const tab = session ? panel.projectOfSession(session) : undefined;
    if (!tab) return false;
    if (tab !== panel.selected()) {
      try { await panel.select(tab, { start: false, focus: false }); } catch { return false; }   // a Wire event can lead here: never move the keyboard into a terminal
    }
    syncFollow();
    return true;
  }

  /**
   * May a Wire event of `session` pull the room to it on its own (auto-enter on a delegation, auto-focus)? With a project selected only
   * that project's own session may; with none selected, as before.
   */
  const autoAllowed = (session) => !panel.selected() || (!!session && session === panel.selectedSession());

  /** Put an issue on stage in the open room: View explains it (the owner speaks), Ask puts the question opener in the composer. */
  function showIssue(issue, { ask = false } = {}) {
    if (issue.session && !tac.ui?.busy()) tac.setSession(issue.session);     // the same session for a hosted project (no change), the external session otherwise
    tac.onPin?.();                                                            // an auto-follow must not jump away mid-explanation
    if (ask) tac.ui?.composeAbout(issue); else tac.explainIssue(issue);
  }

  /** The Roster lists the selected project's team only (its Handler session). No project selected: every team, as before. */
  const rosterTeams = (teams) => (panel.selected() ? teams.filter((t) => t.session.id === panel.selectedSession()) : teams);

  /**
   * The Kanban board inside the open room lists the selected project's missions only (matched by its Handler session, like the Roster).
   * To-do cards (no session) stay: they are the Handler's own list. Outside the room, or with no project selected: null = every card.
   * The returned object has the card filter and the project name for the board's "Project: <name>" label.
   */
  function boardScope() {
    if (!tac.active || !panel.selected()) return null;
    const session = panel.selectedSession();
    return { name: panel.selectedName?.() ?? '', filter: (c) => c.kind === 'todo' || (!!session && c.session === session) };
  }

  return { syncFollow, selectProjectOf, autoAllowed, showIssue, rosterTeams, boardScope };
}
