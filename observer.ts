// The single place that names the ZeusX deployment. Navigation policy and injected guard derive from it.
export const ZEUS_ORIGIN = "https://zeiterfassung.grafing.de"
export const ZEUS_WORKSPACE_URL = `${ZEUS_ORIGIN}/ZeusX/content/workspace.aspx?id=ac6ee697-ebcd-4323-9acb-cafb0303a9ff`

// How long after a tap terminal changes still count as its response.
export const CAPTURE_WINDOW_MS = 30_000

// Returned by every evaluation of OBSERVER_SCRIPT, so the host can tell "not installed" from "no tap".
export type ObserverStatus = { installed: boolean; failures: number }

// Injected into the user's own WebView. Never reads forms, cookies or network traffic.
export const OBSERVER_SCRIPT = `
(() => {
  const status = () => ({ installed: window.__zeusObserverInstalled === true, failures: window.__zeusObserverFailures || 0 });
  if (location.origin !== ${JSON.stringify(ZEUS_ORIGIN)} || !document.documentElement || window.__zeusObserverInstalled) return status();
  window.__zeusObserverInstalled = true;
  window.__zeusObserverFailures = 0;
  const FIELDS = '.term-result-status, .term-result-action, .term-result-time, .term-result-value, .term-result-type';
  let activeTap = null;
  let tapTime = 0;
  let previous = '';
  let changes = 0;
  const open = () => activeTap !== null && changes < 60 && Date.now() - tapTime < ${CAPTURE_WINDOW_MS};
  // Only rendered text: innerText falls back to raw text for unrendered nodes, so check rendering first.
  const rendered = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const visibleText = (e, max) => rendered(e) ? (e.innerText || '').trim().slice(0, max) : '';
  const snapshot = () => {
    const result = document.getElementById('TerminalResult');
    if (!result || !rendered(result)) return null;
    return {
      text: visibleText(result, 4000),
      fields: Array.from(result.querySelectorAll(FIELDS)).filter(rendered).slice(0, 30)
        .map(e => ({ tag: e.tagName, className: String(e.className), text: visibleText(e, 300) })),
    };
  };
  const failed = () => { window.__zeusObserverFailures = (window.__zeusObserverFailures || 0) + 1; };
  const send = (kind, result) => {
    try {
      const reply = window.webkit.messageHandlers.zeusObservation.postMessage({
        kind, at: new Date().toISOString(), tapAt: activeTap,
        button: 'Kommt/Geht', result,
      });
      if (reply && reply.catch) reply.catch(failed);
    } catch (_) { failed(); }
  };
  document.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const button = event.target?.closest?.('#uiBookingActions button');
    if (!button || button.textContent.trim() !== 'Kommt/Geht') return;
    tapTime = Date.now();
    activeTap = new Date(tapTime).toISOString();
    changes = 0;
    const result = snapshot();
    previous = JSON.stringify(result);
    send('tap', result);
  }, true);
  // Changes inside the result, or a node insertion that brings in a (replaced) result element.
  const affects = (m, result) => result.contains(m.target)
    || (m.type === 'childList' && Array.from(m.addedNodes).some(n => n.contains && n.contains(result)));
  new MutationObserver(mutations => {
    if (!open()) { activeTap = null; return; }
    const element = document.getElementById('TerminalResult');
    if (!element || !mutations.some(m => affects(m, element))) return;
    const result = snapshot();
    if (!result) return;
    const serialized = JSON.stringify(result);
    if (serialized === previous) return;
    previous = serialized;
    changes++;
    send('result', result);
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  return status();
})();`

export type Observation = {
  kind: "tap" | "result"
  at: string
  tapAt: string
  button: "Kommt/Geht"
  result: null | { text: string; fields: { tag: string; className: string; text: string }[] }
}

// Exactly what Date.prototype.toISOString() emits; bounds the stored size of both timestamps.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const isTimestamp = (value: unknown): value is string =>
  typeof value === "string" && ISO.test(value) && Number.isFinite(Date.parse(value))

// The native side only accepts the small, explicit observation schema.
export function normalizeObservation(value: unknown): Observation | null {
  if (!value || typeof value !== "object") return null
  const data = value as Record<string, unknown>
  if ((data.kind !== "tap" && data.kind !== "result") || data.button !== "Kommt/Geht"
    || !isTimestamp(data.at) || !isTimestamp(data.tapAt)) return null
  let result: Observation["result"] = null
  if (data.result === null) {
    // The observer only sends null for a tap before any result exists.
    if (data.kind !== "tap") return null
  } else {
    if (!data.result || typeof data.result !== "object" || Array.isArray(data.result)) return null
    const raw = data.result as Record<string, unknown>
    if (typeof raw.text !== "string" || !Array.isArray(raw.fields)) return null
    result = {
      text: raw.text.slice(0, 4000),
      fields: raw.fields.slice(0, 30)
        .filter((f) => f && typeof f === "object" && typeof f.tag === "string" && typeof f.className === "string" && typeof f.text === "string")
        .map((f) => ({ tag: f.tag.slice(0, 20), className: f.className.slice(0, 150), text: f.text.slice(0, 300) })),
    }
  }
  return { kind: data.kind, at: data.at, tapAt: data.tapAt, button: "Kommt/Geht", result }
}
