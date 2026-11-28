import { Script } from "scripting"
import { OBSERVER_SCRIPT, ZEUS_ORIGIN, ZEUS_WORKSPACE_URL, normalizeObservation, type Observation, type ObserverStatus } from "./observer"

const KEY = "zeus-observer.records.v1"
const LIMIT = 100

async function copy(records: Observation[]) {
  // Warn before anything reaches the clipboard: the export is not anonymous.
  const confirm = await Dialog.actionSheet({
    title: "Aufzeichnung kopieren?",
    message: "Sie enthält die genauen Zeitpunkte deiner Stempelung und den sichtbaren Terminal-Text, der Name oder Saldo zeigen kann. Login-Eingaben und Cookies sind nicht enthalten. Teile sie nur, wo du das zeigen möchtest.",
    actions: [{ label: "Kopieren" }],
  })
  if (confirm !== 0) return
  await Pasteboard.setString(JSON.stringify({ schema: "zeus-observation/v1", records }, null, 2))
  await Dialog.alert({ title: "Aufzeichnung kopiert", message: "Du kannst sie jetzt im Chat einfügen." })
}

async function main() {
  const saved = Storage.get<Observation[]>(KEY) ?? []
  if (saved.length) {
    const choice = await Dialog.actionSheet({ title: "ZeusX beobachten", message: `${saved.length} Einträge lokal gespeichert.`, actions: [
      { label: "Neue Beobachtung starten" }, { label: "Letzte Aufzeichnung kopieren" }, { label: "Aufzeichnung löschen" },
    ] })
    if (choice === 1) return copy(saved)
    if (choice === 2) { Storage.remove(KEY); return }
    if (choice !== 0) return
  }
  const records: Observation[] = []
  const taps = new Set<string>()
  let stored = 0 // records confirmed written to Storage
  let saveFailed = false
  let truncated = false
  let installed = false
  let failures = 0
  const browser = new WebViewController({ ephemeral: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  let installing = false
  let closed = false
  try {
    await browser.addScriptMessageHandler("zeusObservation", (input: unknown) => {
      if (closed) return
      const record = normalizeObservation(input)
      if (!record) return
      // A result only belongs to a tap seen in this session; never keep a tap without room for its result.
      if (record.kind === "result" && !taps.has(record.tapAt)) return
      const room = LIMIT - records.length
      if (room <= 0 || (record.kind === "tap" && room < 2)) { truncated = true; return }
      if (record.kind === "tap") taps.add(record.tapAt)
      records.push(record)
      // Save immediately, so closing Scripting does not discard an already captured response.
      // This runs outside main()'s awaited chain, so storage errors must be handled here.
      try {
        Storage.set(KEY, records.slice())
        stored = records.length
      } catch {
        saveFailed = true
      }
    })
    browser.shouldAllowRequest = async ({ url }) => url.startsWith(`${ZEUS_ORIGIN}/`)
    if (!await browser.loadURL(ZEUS_WORKSPACE_URL)) {
      await Dialog.alert({ title: "ZeusX nicht erreichbar", message: "Es wurde nichts aufgezeichnet." })
      return
    }
    const install = async () => {
      if (closed || installing) return
      installing = true
      try {
        const status = await browser.evaluateJavaScript<ObserverStatus>(OBSERVER_SCRIPT)
        if (status?.installed) installed = true
        if (typeof status?.failures === "number") failures = Math.max(failures, status.failures)
      } catch { /* navigation replaces the document */ }
      finally { installing = false }
    }
    // Login and navigation replace the document; reinstall in the new page without interacting.
    // Scripting offers no document-start user scripts, so a tap within ~250 ms of a page load can be missed.
    await install()
    // Scripting guarantees setTimeout/clearTimeout, but does not provide setInterval.
    const tick = async () => {
      await install()
      if (!closed) timer = setTimeout(() => { void tick() }, 250)
    }
    timer = setTimeout(() => { void tick() }, 250)
    await browser.present({ fullscreen: true, navigationTitle: "ZeusX · Beobachtung" })
  } finally {
    closed = true
    if (timer !== undefined) clearTimeout(timer)
    browser.dispose()
  }
  const notes = [
    failures ? `Mindestens ${failures} Beobachtung(en) konnten nicht an Scripting übergeben werden.` : "",
    truncated ? `Das Limit von ${LIMIT} Einträgen wurde erreicht; spätere Einträge fehlen.` : "",
    saveFailed ? `Speichern fehlgeschlagen: nur ${stored} von ${records.length} Einträgen sind lokal gesichert. Jetzt kopieren, sonst gehen sie verloren.` : "",
  ].filter(Boolean).join("\n")
  if (!records.length) {
    const message = !installed
      ? "Der Beobachter konnte in der Seite nicht gestartet werden. Es wurde nichts aufgezeichnet."
      : "Es wurde kein eigener Tipp auf Kommt/Geht erfasst. Ein Tipp direkt nach dem Laden einer Seite kann verpasst werden."
    await Dialog.alert({ title: "Keine Stempelung beobachtet", message: [message, notes, "Eine frühere Aufzeichnung bleibt gespeichert."].filter(Boolean).join("\n") })
    return
  }
  const choice = await Dialog.actionSheet({
    title: saveFailed ? "Beobachtung nicht vollständig gespeichert" : "Beobachtung gespeichert",
    message: [`${records.length} Einträge erfasst; sie liegen nur auf diesem iPhone.`, notes].filter(Boolean).join("\n"),
    actions: [{ label: "Aufzeichnung kopieren" }, { label: "Später kopieren" }],
  })
  if (choice === 0) await copy(records)
}

main().catch(() => Dialog.alert({
  title: "Beobachtung unterbrochen",
  message: "Bereits erfasste Einträge bleiben lokal gespeichert. Starte das Skript erneut, um sie zu kopieren.",
})).finally(() => Script.exit())
