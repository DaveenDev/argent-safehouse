// Login notice for the Handler chat: the chat is Claude Code's own terminal, so an error such as "Not logged in · Please run /login"
// is scrollback we cannot edit. This pure module spots that error in the output and decides when the notice strip above the
// terminal is shown: dismissible by hand, and gone by itself once the account reports it is logged in. No DOM here (login-notice-ui.js draws).

const ANSI = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const LOGIN_ERROR = /not logged in\W{0,6}please run \/login/i;   // Claude Code's exact line: "Not logged in · Please run /login"
const TAIL = 200;    // raw (unstripped) characters kept between chunks: a phrase or an escape sequence split across two chunks

/** True when the terminal text holds a login error from Claude Code. */
export function isLoginError(text) {
  return LOGIN_ERROR.test(String(text ?? '').replace(ANSI, ''));
}

/** The Claude Code login state from the Wire's GET /accounts answer: 'in', 'out' or 'unknown' (not installed, unreadable, no answer). */
export function loginState(accounts) {
  const c = accounts && typeof accounts === 'object' ? accounts.claude : null;
  if (!c || typeof c !== 'object' || c.installed === false) return 'unknown';
  return c.loggedIn === true ? 'in' : c.loggedIn === false ? 'out' : 'unknown';
}

/** Text for the small status in the chat header. */
export function loginLabel(state) {
  return state === 'in' ? 'Logged in' : state === 'out' ? 'Not logged in' : '';
}

/** Whether the notice strip shows. Hidden once dismissed, and never while the account is logged in. */
export function noticeVisible({ detected, dismissed, login }) {
  return !!detected && !dismissed && login !== 'in';
}

/** One per Handler terminal. feed() the output, setLogin() the latest state, dismiss() on the button. */
export class LoginNotice {
  constructor() { this.detected = false; this.dismissed = false; this.login = 'unknown'; this.tail = ''; }

  /** A chunk of terminal output (or a snapshot). Returns true when the visible state may have changed. */
  feed(chunk) {
    const raw = this.tail + String(chunk ?? '');      // join first, strip after: an escape sequence may straddle two chunks
    this.tail = raw.slice(-TAIL);
    if (this.detected || !LOGIN_ERROR.test(raw.replace(ANSI, ''))) return false;
    this.detected = true;
    return true;
  }

  /** The terminal was reset (a fresh snapshot replaces the scrollback): detection starts again from what it holds. */
  reset() { this.detected = false; this.tail = ''; }

  /** The latest login state. Logging in clears the error and re-arms the dismiss, so a later logout shows a new error. */
  setLogin(state) {
    const s = state === 'in' || state === 'out' ? state : 'unknown';
    if (s === 'in' && (this.detected || this.dismissed)) { this.detected = false; this.dismissed = false; }
    this.login = s;
  }

  dismiss() { this.dismissed = true; }

  get visible() { return noticeVisible(this); }
}
