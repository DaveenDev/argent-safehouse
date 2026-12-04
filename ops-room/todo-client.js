// Browser side of the Wire's /todo routes. Plain ES module, no DOM: fetch is injected so it can be tested.
// Every call carries the boss token (X-Argent-Boss). A 401 means the Wire restarted (new token): WireRestartedError.
import { WireRestartedError } from './console-api.js';

export function todoApi(fetchImpl, token) {
  async function call(path, body) {
    const init = { headers: { 'X-Argent-Boss': token } };
    if (body !== undefined) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetchImpl(path, init);
    if (res.status === 401) throw new WireRestartedError();
    let data;
    try { data = await res.json(); } catch { /* no body */ }
    if (!res.ok) {
      const err = new Error(String(data?.error ?? `request failed (${res.status})`));
      err.status = res.status; err.item = data?.item;
      throw err;
    }
    return data;
  }
  return {
    /** { version, items, error? } */
    list: () => call('/todo'),
    add: (text) => call('/todo', { text }),
    /** `expect`: change it only if it still has that status (409 otherwise). `sent`: the text reached the Handler (stamps sentAt). */
    setStatus: (id, status, expect, sent = false) => call('/todo/update', { id, status, ...(expect ? { expect } : {}), ...(sent ? { sent: true } : {}) }),
    remove: (id) => call('/todo/remove', { id }),
  };
}
