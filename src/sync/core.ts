import {
  MAX_ID_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_TOMBSTONES_PER_LIST,
  PHOTO_MAX_CHARS,
  PHOTO_PREFIX
} from '../types';
import type {
  Command,
  DogProfile,
  Entry,
  StoolEntry,
  Vaccination,
  VaccinationKind,
  VetVisit,
  WeightEntry
} from '../types';
import { loadState, saveState } from '../localStore';
import { SyncConflictError, type SyncBackend, type SyncState } from './types';

// Neutraler Kern der Synchronisierung: Schema-Prüfung, Zusammenführen,
// Tombstones, Ereignisse und der Ablauf von Push und Pull. Das Transportmittel
// kommt von außen über das aktive Backend (siehe ./index).

// ===== Zustand =====

function emptyState(): SyncState {
  return {
    commands: [],
    entries: [],
    dogs: [],
    weight: [],
    stool: [],
    vet: [],
    vaccinations: [],
    deleted: {
      commands: [],
      entries: [],
      dogs: [],
      weight: [],
      stool: [],
      vet: [],
      vaccinations: []
    }
  };
}

// ===== Schema-Validierung eingehender (Remote-)Daten =====
// Kaputte Datensätze werden verworfen statt den Sync abstürzen zu lassen.

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

// Überlange Texte gelten wie ein fehlender Wert: Der Datensatz bleibt, das
// Feld fällt weg — dieselbe Grenze wie beim Einspielen.
function asString(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  return v.length <= MAX_TEXT_LENGTH ? v : null;
}

// IDs sind kurz; alles darüber kann kein echter Datensatz sein.
function asId(v: unknown): string | null {
  const id = asString(v);
  return id !== null && id.length <= MAX_ID_LENGTH ? id : null;
}

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// Zahlen aus fremden Daten in einen plausiblen Bereich zwingen.
function asBoundedNumber(v: unknown, min: number, max: number): number | null {
  const value = asNumber(v);
  return value !== null && value >= min && value <= max ? value : null;
}

let tombstoneNoticeShown = false;

function asIdList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const ids = v.filter((x): x is string => typeof x === 'string' && x.length <= MAX_ID_LENGTH);
  if (ids.length <= MAX_TOMBSTONES_PER_LIST) return ids;
  if (!tombstoneNoticeShown) {
    tombstoneNoticeShown = true;
    notifyNotice('Die Liste der Löschungen war ungewöhnlich lang und wurde gekürzt.');
  }
  return ids.slice(0, MAX_TOMBSTONES_PER_LIST);
}

function cleanList<T>(v: unknown, clean: (x: unknown) => T | null): T[] {
  if (!Array.isArray(v)) return [];
  const out: T[] = [];
  for (const item of v) {
    const cleaned = clean(item);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

const MAX_CLOCK_AHEAD_MS = 24 * 60 * 60 * 1000;

// Nur gültige Zeitstempel ohne weiten Zukunftssprung. Im Abgleich wird
// normalisiert statt verworfen: Hier kommen echte Daten an, ein Verwerfen wäre
// Datenverlust. Der Import ist strenger (siehe src/backup.ts).
function plausibleStamp(value: string | null): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time) || time > Date.now() + MAX_CLOCK_AHEAD_MS) return null;
  return value;
}

function withTimestamps<T extends object>(
  obj: T,
  r: Record<string, unknown>
): T & { created_at: string; updated_at?: string } {
  const created = plausibleStamp(asString(r.created_at)) ?? new Date().toISOString();
  const updated = plausibleStamp(asString(r.updated_at));
  return { ...obj, created_at: created, ...(updated ? { updated_at: updated } : {}) };
}

// ===== Unbekannte Felder =====
// Neue Felder an Datensätzen sollen den Abgleich überstehen, auch wenn diese
// Version sie noch nicht kennt. Durchgereicht werden nur einfache Werte;
// Listen und Objekte werden verworfen, damit die Prüfungen beim Einspielen
// nicht umgangen werden.

const MAX_EXTRA_FIELDS = 20;
const MAX_EXTRA_TEXT = 20000;
const EXTRA_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;

function isExtraValue(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 1e12;
  // Längere unbekannte Texte würden beim Einspielen den ganzen Datensatz
  // kosten (plausibleRecord), deshalb bleiben sie schon hier draußen.
  if (typeof value === 'string') return value.length <= MAX_EXTRA_TEXT;
  return false;
}

// Bekannte Felder gewinnen immer; höchstens MAX_EXTRA_FIELDS Zusatzfelder.
function withExtras<T extends object>(known: T, source: Record<string, unknown>): T {
  const extras: Record<string, unknown> = {};
  let count = 0;
  for (const [key, value] of Object.entries(source)) {
    if (count >= MAX_EXTRA_FIELDS) break;
    if (key in known || !EXTRA_KEY_PATTERN.test(key) || !isExtraValue(value)) continue;
    extras[key] = value;
    count += 1;
  }
  return { ...extras, ...known } as T;
}

function cleanCommand(v: unknown): Command | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = asId(r.id);
  const name = asString(r.name);
  if (!id || !name) return null;
  return withExtras(
    withTimestamps(
      {
        id,
        dogId: asId(r.dogId),
        name,
        beschreibung: asString(r.beschreibung),
        tipp: asString(r.tipp)
      },
      r
    ),
    r
  );
}

function cleanEntry(v: unknown): Entry | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = asId(r.id);
  const date = asString(r.date);
  if (!id || !date) return null;
  return withExtras(
    withTimestamps(
      {
        id,
        dogId: asId(r.dogId),
        date,
        ort: asString(r.ort),
        was_gemacht: asString(r.was_gemacht),
        uebungsaufgaben: asString(r.uebungsaufgaben),
        tipps: asString(r.tipps),
        erledigt: r.erledigt === true,
        commands: cleanList(r.commands, cleanCommand)
      },
      r
    ),
    r
  );
}

function cleanDog(v: unknown): DogProfile | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = asId(r.id);
  const name = asString(r.name);
  if (!id || !name) return null;
  const g = asString(r.geschlecht);
  const geschlecht: DogProfile['geschlecht'] = g === 'w' || g === 'm' ? g : null;
  // Das Foto ist ein langes Feld: Es wird hier geprüft und beim Einspielen von
  // der Längengrenze ausgenommen (siehe plausibleRecord in src/backup.ts).
  // Das Foto ist länger als die Textgrenze und wird deshalb direkt geprüft.
  const foto = typeof r.photo === 'string' ? r.photo : null;
  const photo =
    foto && foto.startsWith(PHOTO_PREFIX) && foto.length <= PHOTO_MAX_CHARS ? foto : undefined;
  return withExtras(
    withTimestamps(
      {
        id,
        name,
        rasse: asString(r.rasse),
        geburtsdatum: asString(r.geburtsdatum),
        geschlecht,
        chipNr: asString(r.chipNr),
        registerNr: asString(r.registerNr),
        tierarzt: asString(r.tierarzt),
        allergien: asString(r.allergien),
        besonderheiten: asString(r.besonderheiten),
        // Auch wenn das Foto nicht passt: Der Schlüssel bleibt bekannt, sonst
        // würde ihn das Durchreichen unbekannter Felder wieder einsammeln.
        photo
      },
      r
    ),
    r
  );
}

function cleanWeight(v: unknown): WeightEntry | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = asId(r.id);
  const dogId = asId(r.dogId);
  const date = asString(r.date);
  const weightKg = asBoundedNumber(r.weightKg, 0.1, 199.9);
  if (!id || !dogId || !date || weightKg === null) return null;
  return withExtras(withTimestamps({ id, dogId, date, weightKg, note: asString(r.note) }, r), r);
}

function cleanStool(v: unknown): StoolEntry | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = asId(r.id);
  const dogId = asId(r.dogId);
  const date = asString(r.date);
  if (!id || !dogId || !date) return null;
  const amount = asString(r.amount);
  const amountValue: StoolEntry['amount'] =
    amount === 'wenig' || amount === 'normal' || amount === 'viel' ? amount : null;
  return withExtras(
    withTimestamps(
      {
        id,
        dogId,
        date,
        consistency: asBoundedNumber(r.consistency, 1, 7) ?? 0,
        color: asString(r.color),
        amount: amountValue,
        abnormal: r.abnormal === true,
        note: asString(r.note)
      },
      r
    ),
    r
  );
}

function cleanVet(v: unknown): VetVisit | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = asId(r.id);
  const dogId = asId(r.dogId);
  const date = asString(r.date);
  if (!id || !dogId || !date) return null;
  return withExtras(
    withTimestamps(
      {
        id,
        dogId,
        date,
        clinic: asString(r.clinic),
        reason: asString(r.reason),
        diagnosis: asString(r.diagnosis),
        treatment: asString(r.treatment),
        medication: asString(r.medication),
        followUp: asString(r.followUp),
        note: asString(r.note)
      },
      r
    ),
    r
  );
}

function cleanVaccination(v: unknown): Vaccination | null {
  const r = asRecord(v);
  if (!r) return null;
  const id = asId(r.id);
  const dogId = asId(r.dogId);
  const date = asString(r.date);
  const name = asString(r.name);
  if (!id || !dogId || !date || !name) return null;
  const kind = asString(r.kind);
  const kindValue: VaccinationKind | undefined =
    kind === 'impfung' || kind === 'entwurmung' || kind === 'parasiten' || kind === 'sonstiges'
      ? kind
      : undefined;
  return withExtras(
    withTimestamps(
      {
        id,
        dogId,
        date,
        name,
        nextDue: asString(r.nextDue),
        note: asString(r.note),
        ...(kindValue ? { kind: kindValue } : {})
      },
      r
    ),
    r
  );
}

export function sanitizeState(parsed: unknown): SyncState {
  const p = asRecord(parsed) ?? {};
  const d = asRecord(p.deleted) ?? {};
  return {
    commands: cleanList(p.commands, cleanCommand),
    entries: cleanList(p.entries, cleanEntry),
    dogs: cleanList(p.dogs, cleanDog),
    weight: cleanList(p.weight, cleanWeight),
    stool: cleanList(p.stool, cleanStool),
    vet: cleanList(p.vet, cleanVet),
    vaccinations: cleanList(p.vaccinations, cleanVaccination),
    deleted: {
      commands: asIdList(d.commands),
      entries: asIdList(d.entries),
      dogs: asIdList(d.dogs),
      weight: asIdList(d.weight),
      stool: asIdList(d.stool),
      vet: asIdList(d.vet),
      vaccinations: asIdList(d.vaccinations)
    }
  };
}

// ===== Merge =====

// Vergleichswert als Millisekunden seit der Epoche: Zeitstempel werden
// normalisiert verglichen, nicht als roher String — sonst ordnen Formate
// mit anderem Offset/anderer Zeitzone falsch (CWE-436). Ungültige Werte
// zählen als ältester Stand.
function stampOf(x: { created_at: string; updated_at?: string }): number {
  const t = Date.parse(x.updated_at ?? x.created_at);
  return Number.isNaN(t) ? 0 : t;
}

export function mergeStates(local: SyncState, remote: SyncState): SyncState {
  // Tombstones: wurde etwas auf einer Seite gelöscht, bleibt es gelöscht.
  const dCommands = new Set([...local.deleted.commands, ...remote.deleted.commands]);
  const dEntries = new Set([...local.deleted.entries, ...remote.deleted.entries]);

  // Kommandos zusammenführen.
  // Primärschlüssel: ID. Wenn zwei Geräte dasselbe Kommando mit gleichem Namen
  // aber verschiedener ID anlegen, gewinnt das neuere; die ältere ID wird verworfen
  // und Einträge, die sie referenzieren, werden auf den Gewinner umgelenkt.
  const byId = new Map<string, Command>();
  const alias = new Map<string, string>();

  const put = (c: Command) => {
    const cur = byId.get(c.id);
    if (!cur || stampOf(c) > stampOf(cur)) byId.set(c.id, c);
  };

  const commands = [...local.commands, ...remote.commands];
  const byLowerName = new Map<string, Command>();
  for (const c of commands) {
    const key = c.name.trim().toLowerCase();
    const clash = byLowerName.get(key);
    if (clash && clash.id !== c.id) {
      const winner = stampOf(c) > stampOf(clash) ? c : clash;
      const loser = winner.id === c.id ? clash : c;
      // Loser-ID verwerfen und auf Gewinner umleiten (verhindert Duplikate)
      byLowerName.set(key, winner);
      byId.set(winner.id, winner);
      byId.delete(loser.id);
      alias.set(loser.id, winner.id);
    } else {
      byLowerName.set(key, c);
      put(c);
    }
  }

  const finalCommands = [...byId.values()].filter((c) => !dCommands.has(c.id));

  // Alias-Ketten transitiv auflösen (A→B, B→C wird zu A→C), Zyklen abgesichert.
  const resolveId = (id: string): string => {
    let target = id;
    const seen = new Set<string>([id]);
    while (alias.has(target)) {
      const next = alias.get(target) as string;
      if (seen.has(next)) break;
      seen.add(next);
      target = next;
    }
    return dCommands.has(target) ? id : target;
  };

  // Einträge zusammenführen: pro ID gewinnt der neuere Stand.
  const entryMap = new Map<string, Entry>();
  for (const e of [...local.entries, ...remote.entries]) {
    const cur = entryMap.get(e.id);
    if (!cur || stampOf(e) > stampOf(cur)) entryMap.set(e.id, e);
  }

  const finalEntries = [...entryMap.values()]
    .filter((e) => !dEntries.has(e.id))
    .map((e) => ({
      ...e,
      commands: e.commands
        .map((c) => {
          const target = byId.get(resolveId(c.id));
          return target && !dCommands.has(target.id) ? target : undefined;
        })
        .filter((x): x is Command => Boolean(x))
    }));

  // Generisches Zusammenführen von Listen pro ID; neuerer Stand gewinnt.
  const mergeList = <T extends { id: string; created_at: string; updated_at?: string }>(
    localList: T[],
    remoteList: T[],
    tomb: Set<string>
  ): T[] => {
    const map = new Map<string, T>();
    for (const item of [...localList, ...remoteList]) {
      const cur = map.get(item.id);
      if (!cur || stampOf(item) > stampOf(cur)) map.set(item.id, item);
    }
    return [...map.values()].filter((x) => !tomb.has(x.id));
  };

  const dDogs = new Set([...local.deleted.dogs, ...remote.deleted.dogs]);
  const dWeight = new Set([...local.deleted.weight, ...remote.deleted.weight]);
  const dStool = new Set([...local.deleted.stool, ...remote.deleted.stool]);
  const dVet = new Set([...local.deleted.vet, ...remote.deleted.vet]);
  const dVax = new Set([...local.deleted.vaccinations, ...remote.deleted.vaccinations]);

  return {
    commands: finalCommands,
    entries: finalEntries,
    dogs: mergeList(local.dogs, remote.dogs, dDogs),
    weight: mergeList(local.weight, remote.weight, dWeight),
    stool: mergeList(local.stool, remote.stool, dStool),
    vet: mergeList(local.vet, remote.vet, dVet),
    vaccinations: mergeList(local.vaccinations, remote.vaccinations, dVax),
    deleted: {
      commands: [...dCommands],
      entries: [...dEntries],
      dogs: [...dDogs],
      weight: [...dWeight],
      stool: [...dStool],
      vet: [...dVet],
      vaccinations: [...dVax]
    }
  };
}

// Vergleichsschlüssel eines Zustands: sortierte Listen und sortierte
// Objektschlüssel (siehe normalize/stableStringify). Zwei Zustände sind genau
// dann gleich, wenn ihre Schlüssel gleich sind.
function keyOf(s: SyncState): string {
  return stableStringify(normalize(s));
}

export function areEqual(a: SyncState, b: SyncState): boolean {
  return keyOf(a) === keyOf(b);
}

// JSON mit sortierten Objektschlüsseln. Lokal erzeugte Objekte und die per
// sanitizeState eingelesene Remote-Kopie haben sonst unterschiedliche
// Schlüsselreihenfolgen und würden trotz gleichem Inhalt als verschieden gelten.
function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  if (v !== null && typeof v === 'object') {
    const r = v as Record<string, unknown>;
    const parts = Object.keys(r)
      .filter((k) => r[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stableStringify(r[k]));
    return '{' + parts.join(',') + '}';
  }
  return JSON.stringify(v) ?? 'null';
}

function normalize(s: SyncState): SyncState {
  const sortById = <T extends { id: string }>(arr: T[]): T[] =>
    [...arr].sort((a, b) => a.id.localeCompare(b.id));
  return {
    commands: sortById(s.commands),
    entries: sortById(s.entries),
    dogs: sortById(s.dogs),
    weight: sortById(s.weight),
    stool: sortById(s.stool),
    vet: sortById(s.vet),
    vaccinations: sortById(s.vaccinations),
    deleted: {
      commands: [...s.deleted.commands].sort(),
      entries: [...s.deleted.entries].sort(),
      dogs: [...s.deleted.dogs].sort(),
      weight: [...s.deleted.weight].sort(),
      stool: [...s.deleted.stool].sort(),
      vet: [...s.deleted.vet].sort(),
      vaccinations: [...s.deleted.vaccinations].sort()
    }
  };
}

// ===== Tombstone-Aufräumung =====
// Grundproblem: Tombstones wirklich gelöschter Objekte sind NICHT sicher zu
// entfernen, solange ein Gerät die Löschung noch nicht gesehen hat – ein
// Offline-Gerät würde das Objekt sonst beim nächsten Merge wiederbeleben.
// Ohne Gerätetracking kann man sie daher nicht aggregiert löschen.
//
// Sichere, wirksame Teilmenge: Wir bereinigen nur Tombstones, die nachweislich
// wirkungslos sind. Das sind Einträge, deren Objekt noch als aktiv in der
// Live-Liste existiert (inkonsistenter Zustand, z. B. durch doppeltes Anlegen),
// sowie Duplikate in den Listen selbst. Echte Lösch-Vermerke bleiben erhalten.
export function pruneStaleTombstones(state: SyncState): SyncState {
  const liveIds = (list: { id: string }[]) => new Set(list.map((x) => x.id));
  const live = {
    commands: liveIds(state.commands),
    entries: liveIds(state.entries),
    dogs: liveIds(state.dogs),
    weight: liveIds(state.weight),
    stool: liveIds(state.stool),
    vet: liveIds(state.vet),
    vaccinations: liveIds(state.vaccinations)
  };

  const dedupe = (list: string[]) => [...new Set(list)];
  const prune = (tomb: string[], liveSet: Set<string>) =>
    dedupe(tomb.filter((id) => !liveSet.has(id)));

  return {
    ...state,
    deleted: {
      commands: prune(state.deleted.commands, live.commands),
      entries: prune(state.deleted.entries, live.entries),
      dogs: prune(state.deleted.dogs, live.dogs),
      weight: prune(state.deleted.weight, live.weight),
      stool: prune(state.deleted.stool, live.stool),
      vet: prune(state.deleted.vet, live.vet),
      vaccinations: prune(state.deleted.vaccinations, live.vaccinations)
    }
  };
}

// ===== Change-Events =====

type Listener = () => void;
const listeners = new Set<Listener>();

export function onChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyChanged() {
  for (const fn of listeners) fn();
}

type ErrorListener = (message: string) => void;
const errorListeners = new Set<ErrorListener>();

// Fehler aus automatisch angestoßenen Sync-Läufen (schedulePush), die sonst
// keinen Aufrufer hätten, der sie anzeigen könnte.
export function onSyncError(fn: ErrorListener): () => void {
  errorListeners.add(fn);
  return () => errorListeners.delete(fn);
}

function notifyError(message: string) {
  for (const fn of errorListeners) fn(message);
}

// Hinweise, die keinen Fehlerzustand bedeuten (z. B. Dateigröße nahe am Limit).
const noticeListeners = new Set<ErrorListener>();

export function onSyncNotice(fn: ErrorListener): () => void {
  noticeListeners.add(fn);
  return () => noticeListeners.delete(fn);
}

export function notifyNotice(message: string) {
  for (const fn of noticeListeners) fn(message);
}

// ===== Aktives Backend =====

let activeBackend: SyncBackend | null = null;

// Zuletzt gesehene Revision des Servers. Ein Abruf fragt damit zuerst nur die
// Revisionsmarke ab und lädt den vollständigen Stand nur, wenn sich wirklich
// etwas geändert hat. Sie gilt nur für das aktuelle Backend und die aktuelle
// Anmeldung, deshalb wird sie beim Wechsel zurückgesetzt.
let lastServerRev: string | null = null;

// Vergleichsschlüssel des zuletzt gesehenen Serverstands (siehe keyOf). Damit
// erkennt pushNow, ob über die letzte Revision hinaus lokal etwas dazugekommen
// ist. Er beschreibt immer den Stand auf dem Server, nie den lokal
// gespeicherten: persistMerged mischt Änderungen ein, die während der Anfrage
// entstanden sind und deshalb noch hochgeladen werden müssen.
let lastServerKey: string | null = null;

export function setActiveBackend(backend: SyncBackend | null): void {
  if (backend !== activeBackend) {
    lastServerRev = null;
    lastServerKey = null;
  }
  activeBackend = backend;
}

export function isConfigured(): boolean {
  return activeBackend?.isConfigured() ?? false;
}

// ===== Sync-Orchestrierung =====
// Alle Sync-Läufe werden serialisiert, damit sich Push und Pull nie überlappen.

let syncChain: Promise<void> = Promise.resolve();

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const result = syncChain.then(fn);
  syncChain = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

let pushTimer: ReturnType<typeof setTimeout> | undefined;

export function schedulePush() {
  if (!isConfigured()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushNow().catch((err: unknown) => {
      // Nicht verschlucken: Die UI soll wissen, dass lokale Änderungen noch
      // nicht auf dem Server sind (z. B. Token abgelaufen, offline).
      notifyError(err instanceof Error ? err.message : 'Synchronisierung fehlgeschlagen.');
    });
  }, 1200);
}

// Holt den Serverstand. Die drei Ergebnisse sind bewusst unterscheidbar:
// 'unchanged' heißt „steht auf der zuletzt gesehenen Revision" (es wurden keine
// Daten übertragen), 'none' heißt „es gibt noch keinen Stand", 'state' bringt
// den vollständigen Stand samt Revision. Revision und Schlüssel werden nur bei
// 'state' bzw. 'none' nachgeführt; bei 'unchanged' bleiben sie stehen.
type RemoteResult =
  { kind: 'unchanged' } | { kind: 'none' } | { kind: 'state'; rev: string; state: SyncState };

async function fetchRemote(backend: SyncBackend): Promise<RemoteResult> {
  const result = await backend.fetch(lastServerRev ?? undefined);
  if (result === 'unchanged') return { kind: 'unchanged' };
  if (!result) {
    lastServerRev = null;
    lastServerKey = null;
    return { kind: 'none' };
  }
  lastServerRev = result.rev;
  lastServerKey = keyOf(result.state);
  return { kind: 'state', rev: result.rev, state: result.state };
}

// Nach dem Netzwerk-Roundtrip den aktuellen lokalen Stand erneut einmischen,
// damit Änderungen, die während des Requests entstanden sind, nicht verloren gehen.
function persistMerged(pushed: SyncState): void {
  const merged = pruneStaleTombstones(mergeStates(loadState(), pushed));
  saveState(merged);
  notifyChanged();
}

export async function pushNow(): Promise<void> {
  return serialize(async () => {
    const backend = activeBackend;
    if (!backend?.isConfigured()) return;

    // Bis zu 3 Versuche: Bei einer veralteten Revision neu laden, erneut
    // zusammenführen und mit frischer Revision speichern.
    let currentRemote = await fetchRemote(backend);
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        currentRemote = await fetchRemote(backend);
      }
      const remote = currentRemote.kind === 'state' ? currentRemote.state : emptyState();
      const merged = mergeStates(loadState(), remote);
      if (currentRemote.kind === 'unchanged' && keyOf(merged) === lastServerKey) {
        // Nichts zu tun: Der Server steht auf der zuletzt gesehenen Revision,
        // und lokal ist seither nichts dazugekommen.
        return;
      }
      if (currentRemote.kind === 'state' && areEqual(currentRemote.state, merged)) {
        // Keine Änderung gegenüber dem Server – nur lokale Konvergenz sicherstellen.
        persistMerged(merged);
        return;
      }
      try {
        // Vor dem Hochladen noch einmal prüfen: Was die Prüfung nicht passiert,
        // darf auch nicht auf dem Server landen.
        const sauber = sanitizeState(merged);
        // Bei 'unchanged' hat das Backend keine Daten geschickt; die Revision
        // stammt dann aus dem letzten vollständigen Abruf oder Upload.
        const rev =
          currentRemote.kind === 'state' ? currentRemote.rev : (lastServerRev ?? undefined);
        lastServerRev = await backend.put(sauber, rev);
        // Der Schlüssel beschreibt, was jetzt auf dem Server liegt.
        lastServerKey = keyOf(sauber);
        persistMerged(sauber);
        return;
      } catch (err) {
        lastError = err;
        if (err instanceof SyncConflictError) {
          continue; // Revision veraltet -> neu laden und erneut versuchen
        }
        throw err;
      }
    }
    throw lastError;
  });
}

// Einen fremden Stand (z. B. Sicherungsdatei) lokal einmischen. Gleiche
// Regeln wie beim Sync: nichts geht verloren, bei gleicher ID gewinnt der
// neuere Stand, Löschvermerke bleiben wirksam.
export function mergeIntoLocal(incoming: SyncState): SyncState {
  const merged = pruneStaleTombstones(mergeStates(loadState(), incoming));
  saveState(merged);
  notifyChanged();
  return merged;
}

export async function pullNow(): Promise<SyncState> {
  return serialize(async () => {
    const backend = activeBackend;
    if (!backend?.isConfigured()) return loadState();
    const result = await fetchRemote(backend);
    if (result.kind !== 'state') return loadState();
    const merged = pruneStaleTombstones(mergeStates(loadState(), result.state));
    saveState(merged);
    notifyChanged();
    return merged;
  });
}
