"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { isAuthRetryableFetchError } from "@supabase/auth-js";
import type { SupabaseClient } from "@/lib/supabase/browser";
import Icon from "@/components/Icon";
import QrScanner from "@/components/QrScanner";
import { keepLoadedFilesOffline } from "@/components/RegisterServiceWorker";
import { istDate, istTime } from "@/components/useStudent";
import {
  applySyncResults,
  flagged,
  mergeStates,
  parseState,
  prune,
  recordUse,
  servedCount,
  unsynced,
  usedAtLookup,
  type CounterState,
  type SyncResult,
} from "@/lib/counterStore";
import { checkPassAtCounter, rawKeyFromPem, verdictText, type CounterMeal, type PassVerdict } from "@/lib/passCheck";
import { DEFAULT_TIMES, mealForNow, timeRange, type MealTime } from "@/lib/serving";
import { browserSupabase } from "@/lib/supabase/browser";

// Counter screen: the mess counter scans Meal Passes, even with no internet.
// - Passes are checked on this device with the public key (no server needed).
// - Each accepted pass is remembered, so the same pass is refused a second time.
// - When online, accepted passes are sent to the server every few seconds.
// The counter is logged in as an admin of the mess. If that login expires
// while offline, the counter keeps checking passes and sends them after a new login.

const STATE_KEY = "pashmina-counter-state:v1";
const CONFIG_KEY = "pashmina-counter-config:v1";
const SAME_CODE_IGNORE_MS = 5000; // a QR kept in front of the camera is read only once
const SYNC_EVERY_MS = 15_000;
const CONFIG_REFRESH_MS = 30 * 60_000;

interface CounterConfig {
  hostelId: string;
  hostelName: string;
  publicKeyPem: string;
  meals: (CounterMeal & { cutoffAt: string })[]; // today and the next 6 days, so the counter works offline all week
  date: string; // India date the list was loaded
  times?: MealTime[]; // when each meal is served (missing in configs saved by older versions)
}

type Verdict = PassVerdict & { shownAt: number };

function newCounterId(): string {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `counter-${random}`;
}

function loadConfig(): CounterConfig | null {
  try {
    const c = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "null") as CounterConfig | null;
    return c && c.hostelId && c.publicKeyPem && Array.isArray(c.meals) ? c : null;
  } catch {
    return null;
  }
}

/** What another tab of this counter has saved (null if nothing valid). */
function readDisk(): CounterState | null {
  try {
    const s = parseState(localStorage.getItem(STATE_KEY), () => "");
    return s.counterId ? s : null;
  } catch {
    return null;
  }
}

function todaysMeals(config: CounterConfig | null): CounterConfig["meals"] {
  const today = istDate();
  return config ? config.meals.filter((m) => m.date === today) : [];
}

/** The meal the clock says to scan for (7:00 am -> breakfast). */
function currentMeal(config: CounterConfig | null): string | null {
  const meals = todaysMeals(config);
  const type = mealForNow(config?.times ?? DEFAULT_TIMES, meals.map((m) => m.type));
  return meals.find((m) => m.type === type)?.id ?? null;
}

// One shared sound player. Phones only allow sound after a tap, so it is switched
// on by the first touch or key press on the page.
let audio: AudioContext | null = null;
function unlockAudio() {
  try {
    if (!audio) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) audio = new Ctx();
    }
    audio?.resume().catch(() => {});
  } catch {
    // sound is a nice-to-have
  }
}
function beep(ok: boolean) {
  try {
    if (audio) {
      if (audio.state === "suspended") audio.resume().catch(() => {});
      (ok ? [880] : [220, 180]).forEach((hz, i) => {
        const osc = audio!.createOscillator();
        const gain = audio!.createGain();
        osc.frequency.value = hz;
        gain.gain.value = 0.15;
        osc.connect(gain).connect(audio!.destination);
        const t = audio!.currentTime + i * 0.2;
        osc.start(t);
        osc.stop(t + (ok ? 0.12 : 0.18));
      });
    }
    navigator.vibrate?.(ok ? 80 : [120, 80, 120]);
  } catch {
    // ignore
  }
}

export default function CounterPage() {
  const router = useRouter();
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [config, setConfig] = useState<CounterConfig | null>(null);
  const [rawKey, setRawKey] = useState<Uint8Array | null>(null);
  // A meal picked by hand. It holds until the clock moves on to the next meal.
  const [picked, setPicked] = useState<{ id: string; insteadOf: string | null } | null>(null);
  const [state, setState] = useState<CounterState | null>(null);
  const stateRef = useRef<CounterState | null>(null);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [online, setOnline] = useState(true);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [syncProblem, setSyncProblem] = useState<string | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [storageProblem, setStorageProblem] = useState(false);
  const [insecure, setInsecure] = useState(false);
  const [offlineReady, setOfflineReady] = useState(false);
  const [serverServed, setServerServed] = useState<number | null>(null);
  const [setupProblem, setSetupProblem] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const [, setTick] = useState(0);
  const busyRef = useRef(false);
  const lastCodeRef = useRef<{ text: string; at: number } | null>(null);
  const syncingRef = useRef(false);

  /** Write to localStorage; warns on screen if the phone's storage is full. */
  const persist = useCallback((s: CounterState) => {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(s));
      setStorageProblem(false);
    } catch {
      setStorageProblem(true);
    }
  }, []);

  /** Save a change, merged with anything another tab of this counter saved. */
  const commit = useCallback(
    (next: CounterState) => {
      const merged = mergeStates(next, readDisk());
      stateRef.current = merged;
      persist(merged);
      setState(merged);
    },
    [persist],
  );

  /** Pull in passes another tab accepted (before checking a pass, and on "storage"). */
  const pullFromOtherTabs = useCallback(() => {
    if (!stateRef.current) return;
    const merged = mergeStates(stateRef.current, readDisk());
    if (merged !== stateRef.current) {
      stateRef.current = merged;
      setState(merged);
    }
  }, []);

  const applyConfig = useCallback((c: CounterConfig) => {
    setConfig(c);
    setRawKey(rawKeyFromPem(c.publicKeyPem));
  }, []);

  // 1. Start from what this counter remembers. Works with no internet at all.
  useEffect(() => {
    setInsecure(!window.isSecureContext || !globalThis.crypto?.subtle);
    const start = prune(mergeStates(parseState(localStorage.getItem(STATE_KEY), newCounterId), null), istDate(-1));
    stateRef.current = start;
    persist(start);
    setState(start);
    setOnline(navigator.onLine);
    const cached = loadConfig();
    if (cached) applyConfig(cached);
    try {
      setSupabase(browserSupabase());
    } catch (e) {
      if (!cached) setSetupProblem(e instanceof Error ? e.message : "Supabase is not set up.");
    }
  }, [persist, applyConfig]);

  // 2. When online: check the login and refresh the meal list (now, on reconnect, every 30 min).
  const refreshOnline = useCallback(async () => {
    if (!supabase || !navigator.onLine) return;
    const { data, error } = await supabase.auth.getSession();
    if (!data.session) {
      if (isAuthRetryableFetchError(error)) {
        // The login couldn't be refreshed because the server didn't answer. Still logged in.
        if (!loadConfig()) setSetupProblem("Can't reach the server right now. Check the internet, then reload.");
        return;
      }
      if (!loadConfig()) router.replace("/login?next=/counter");
      else setNeedsLogin(true);
      return;
    }
    setNeedsLogin(false);
    try {
      const fresh = await fetchConfig(supabase);
      localStorage.setItem(CONFIG_KEY, JSON.stringify(fresh));
      applyConfig(fresh);
      setSetupProblem(null);
    } catch (e) {
      if (!loadConfig()) setSetupProblem(e instanceof Error ? e.message : "Couldn't set up the counter.");
    }
  }, [supabase, router, applyConfig]);

  useEffect(() => {
    refreshOnline();
    const id = setInterval(refreshOnline, CONFIG_REFRESH_MS);
    return () => clearInterval(id);
  }, [refreshOnline]);

  // 3. Small things that keep a long-running counter healthy.
  useEffect(() => {
    // Re-draw every 15 seconds, so the counter moves on to the next meal by itself.
    const tick = setInterval(() => {
      setTick((t) => t + 1);
      // Forget old, already-sent passes so storage stays small on an always-on counter.
      if (stateRef.current) {
        const pruned = prune(stateRef.current, istDate(-1));
        if (Object.keys(pruned.used).length !== Object.keys(stateRef.current.used).length) {
          stateRef.current = pruned;
          persist(pruned);
          setState(pruned);
        }
      }
    }, 15_000);
    // Other tabs of this counter.
    const onStorage = (e: StorageEvent) => e.key === STATE_KEY && pullFromOtherTabs();
    window.addEventListener("storage", onStorage);
    // Sound needs one tap first (iPhones only accept touchend/click for this).
    const soundEvents = ["pointerup", "touchend", "click", "keydown"] as const;
    const onGesture = () => {
      unlockAudio();
      if (audio?.state === "running") soundEvents.forEach((ev) => window.removeEventListener(ev, onGesture));
    };
    soundEvents.forEach((ev) => window.addEventListener(ev, onGesture));
    // Keep the screen awake where the browser allows it.
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const grab = () => nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    grab();
    const onVisible = () => document.visibilityState === "visible" && grab();
    document.addEventListener("visibilitychange", onVisible);
    // Keep this page's code on the phone, so it opens with no internet next time.
    keepLoadedFilesOffline(() => setOfflineReady(true));
    // A new app version took over: check again that THIS page is fully saved.
    const onNewVersion = () => {
      setOfflineReady(false);
      keepLoadedFilesOffline(() => setOfflineReady(true));
    };
    navigator.serviceWorker?.addEventListener("controllerchange", onNewVersion);
    return () => {
      clearInterval(tick);
      window.removeEventListener("storage", onStorage);
      soundEvents.forEach((ev) => window.removeEventListener(ev, onGesture));
      document.removeEventListener("visibilitychange", onVisible);
      navigator.serviceWorker?.removeEventListener("controllerchange", onNewVersion);
      lock?.release().catch(() => {});
    };
  }, [pullFromOtherTabs, persist]);

  // 4. Send accepted passes to the server.
  const sync = useCallback(async () => {
    if (!supabase || syncingRef.current || !navigator.onLine || !stateRef.current) return;
    pullFromOtherTabs();
    const batch = unsynced(stateRef.current);
    if (batch.length === 0) return;
    syncingRef.current = true;
    try {
      const { data, error } = await supabase.auth.getSession();
      if (!data.session) {
        if (isAuthRetryableFetchError(error)) return; // server didn't answer: try again in 15 s
        setNeedsLogin(true);
        return;
      }
      const res = await fetch("/api/counter/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${data.session.access_token}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000), // a hung request must not block later syncs
        body: JSON.stringify({
          counterId: stateRef.current.counterId,
          passes: batch.map((e) => ({ mealId: e.mealId, studentId: e.studentId, token: e.token, usedAt: e.usedAt })),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { results?: SyncResult[]; message?: string };
      if (res.status === 401) {
        setNeedsLogin(true);
        return;
      }
      if (!res.ok) {
        setSyncProblem(body.message ?? "Couldn't send passes. They are kept here and will be sent again.");
        return;
      }
      // Re-read the latest state: more passes may have been scanned while we waited.
      commit(applySyncResults(stateRef.current, body.results ?? []));
      setLastSync(new Date().toISOString());
      setSyncProblem(null);
      setNeedsLogin(false);
    } catch {
      setSyncProblem(null); // just offline; we'll try again
    } finally {
      syncingRef.current = false;
    }
  }, [supabase, commit, pullFromOtherTabs]);

  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      refreshOnline();
      sync();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    const id = setInterval(sync, SYNC_EVERY_MS);
    sync();
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      clearInterval(id);
    };
  }, [sync, refreshOnline]);

  // Worked out again on every redraw (at least every 15 s), so the counter follows the
  // clock by itself: from meal to meal, and after midnight to the new day.
  const meals = todaysMeals(config);
  const clockId = currentMeal(config);
  const byHand = !!picked && picked.insteadOf === clockId && meals.some((m) => m.id === picked.id);
  const meal = meals.find((m) => m.id === (byHand ? picked.id : clockId)) ?? null;
  const mealId = meal?.id ?? null;
  const pick = (id: string) => setPicked(id === clockId ? null : { id, insteadOf: clockId });

  // A different meal: a QR still held up should be checked again, not ignored.
  useEffect(() => {
    lastCodeRef.current = null;
  }, [mealId]);

  // 5. Plates served by ALL counters (server count), when online.
  useEffect(() => {
    if (!supabase || !mealId) return;
    const load = () => {
      if (!navigator.onLine) return;
      supabase.rpc("meal_served_count", { p_meal_id: mealId }).then(({ data }) => {
        if (typeof data === "number") setServerServed(data);
      });
    };
    setServerServed(null);
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [supabase, mealId, lastSync]);

  // 6. Check one pass. Camera and USB-scanner reads of the same QR are ignored while it
  //    keeps coming (a QR held in view, a double trigger). Typing in the box is always checked.
  const handleCode = useCallback(
    async (raw: string, source: "camera" | "scanner" | "typed") => {
      const text = raw.trim();
      const now = Date.now();
      const last = lastCodeRef.current;
      if (source !== "typed" && last && last.text === text && now - last.at < SAME_CODE_IGNORE_MS) {
        last.at = now; // still coming: keep ignoring it
        return;
      }
      if (busyRef.current || !rawKey || !meal || !stateRef.current) return;
      busyRef.current = true;
      lastCodeRef.current = { text, at: now };
      try {
        pullFromOtherTabs();
        const v = await checkPassAtCounter(text, rawKey, meal, usedAtLookup(stateRef.current));
        if (v.ok) {
          commit(recordUse(stateRef.current, v.payload, text, new Date()));
          setTimeout(sync, 1500);
        }
        setVerdict({ ...v, shownAt: Date.now() });
        beep(v.ok);
      } finally {
        busyRef.current = false;
      }
    },
    [rawKey, meal, commit, sync, pullFromOtherTabs],
  );
  const handleCodeRef = useRef(handleCode);
  handleCodeRef.current = handleCode;

  // 7. USB/Bluetooth QR scanners "type" the pass and press Enter. Catch that anywhere
  //    on the page, so staff don't have to tap the text box first.
  useEffect(() => {
    let buffer = "";
    let lastKey = 0;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      // Only real text boxes keep their keys (the meal picker doesn't need them).
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      const now = performance.now();
      if (now - lastKey > 300) buffer = "";
      lastKey = now;
      if (e.key === "Enter") {
        if (buffer.length >= 20) {
          e.preventDefault();
          handleCodeRef.current(buffer, "scanner");
        }
        buffer = "";
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // The big result stays up a moment, then the counter is ready for the next student.
  useEffect(() => {
    if (!verdict) return;
    const id = setTimeout(() => setVerdict(null), verdict.ok ? 2200 : 4000);
    return () => clearTimeout(id);
  }, [verdict]);

  if (insecure) {
    return (
      <main className="counter">
        <div className="counter-panel">
          <h1>Counter</h1>
          <p>
            The scanner needs a secure address, one that starts with https. Without it, phones don&apos;t allow the camera, and passes
            can&apos;t be checked.
          </p>
          <Link className="button" href="/manager" style={{ marginTop: 16 }}>
            Back to admin home
          </Link>
        </div>
      </main>
    );
  }

  if (setupProblem && !config) {
    return (
      <main className="counter">
        <div className="counter-panel">
          <h1>Counter</h1>
          <p>{setupProblem}</p>
          <p className="note">The first time, the counter must be online and logged in as an admin.</p>
          <Link className="button" href="/manager">
            Back
          </Link>
        </div>
      </main>
    );
  }

  if (!config || !state) {
    return (
      <main className="counter">
        <div className="counter-panel">
          <p>Setting up the counter…</p>
        </div>
      </main>
    );
  }

  const waiting = unsynced(state, Number.MAX_SAFE_INTEGER).length;
  const served = meal ? servedCount(state, meal.id) : 0;
  const problems = meal ? flagged(state, meal.id) : [];
  const staleList = meals.length === 0 && config.meals.length > 0 && config.date !== istDate();
  const shown = verdict && meal ? verdictText(verdict, meal.type, istTime) : null;

  return (
    <main className="counter">
      <header className="counter-bar">
        <div>
          <b>{config.hostelName}</b>
          <div className="counter-status">
            <span className={`dot ${online ? "on" : "off"}`} aria-hidden /> {online ? "Online" : "Offline: still checking passes"}
            {lastSync && online && ` · sent ${istTime(lastSync)}`}
            {offlineReady ? " · ready for offline" : online && " · not saved for offline yet"}
          </div>
        </div>
        <Link className="icon-button" href="/manager" aria-label="Close the counter" style={{ margin: 0 }}>
          <Icon name="close" />
        </Link>
      </header>

      {meal && (
        <section className="counter-now" data-meal={meal.type}>
          <div>
            <div className="note">{byHand ? "Picked by you" : "Scanning for"}</div>
            <div className="big type">{meal.type}</div>
            <div className="note">{timeRange((config.times ?? DEFAULT_TIMES).find((t) => t.type === meal.type) ?? DEFAULT_TIMES[0])}</div>
          </div>
          <label className="counter-meal">
            <span className="sr-only">Scan for another meal</span>
            <select value={meal.id} onChange={(e) => pick(e.target.value)}>
              {meals.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.type}
                </option>
              ))}
            </select>
          </label>
        </section>
      )}

      {needsLogin && (
        <p className="counter-warn">
          Logged out. Passes are still checked here and kept safe. <Link href="/login?next=/counter">Log in as an admin</Link> to send them.
        </p>
      )}
      {storageProblem && (
        <p className="counter-warn">
          This phone&apos;s storage is full or blocked, so accepted passes are only kept until this page closes. Don&apos;t reload: connect to
          the internet so they can be sent.
        </p>
      )}
      {staleList && (
        <p className="counter-warn">
          The saved meal list (from {config.date}) has no meals for today. Connect to the internet once to load them.
        </p>
      )}
      {meals.length === 0 && !staleList && <p className="counter-warn">No meals are listed for today.</p>}

      <div className="counter-stage" data-meal={meal?.type}>
        {meal && rawKey ? (
          <QrScanner onCode={(t) => handleCode(t, "camera")} paused={!!verdict} />
        ) : (
          <p className="scanner-problem">{rawKey ? "Pick the meal being served." : "The Meal Pass key is missing. Connect once to load it."}</p>
        )}
        {shown && verdict && (
          <div className={`verdict ${verdict.ok ? "ok" : "bad"}`} role="alert" onClick={() => setVerdict(null)}>
            <div className="verdict-mark" aria-hidden>
              {verdict.ok ? "✓" : "✕"}
            </div>
            <div className="verdict-title">{shown.title}</div>
            <div className="verdict-detail">{shown.detail}</div>
            {!verdict.ok && verdict.problem === "other_meal" && meals.some((m) => m.id === verdict.payload?.m) && (
              <button
                type="button"
                className="soft"
                style={{ marginTop: 18 }}
                onClick={(e) => {
                  e.stopPropagation();
                  pick(verdict.payload!.m);
                  setVerdict(null);
                }}
              >
                Serve {verdict.payload?.t} now
              </button>
            )}
          </div>
        )}
      </div>

      <section className="counter-stats" aria-live="polite">
        <div>
          <div className="count">{served}</div>
          <div className="note">served here</div>
        </div>
        <div>
          <div className="count">{serverServed ?? "–"}</div>
          <div className="note">all counters</div>
        </div>
        <div>
          <div className="count">{waiting}</div>
          <div className="note">waiting to send</div>
        </div>
      </section>
      {syncProblem && <p className="counter-warn">{syncProblem}</p>}

      <form
        className="counter-manual"
        onSubmit={(e) => {
          e.preventDefault();
          if (manual.trim()) handleCode(manual, "typed");
          setManual("");
        }}
      >
        <label htmlFor="manual">No camera? Paste the pass text here (a USB/Bluetooth scanner works anywhere on this page):</label>
        <div className="row">
          <input id="manual" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Pass text" autoComplete="off" />
          <button type="submit" className="soft">
            Check
          </button>
        </div>
      </form>

      {problems.length > 0 && (
        <section className="counter-panel">
          <h2>Check with the mess office</h2>
          <ul>
            {problems.map((p) => (
              <li key={`${p.mealId}:${p.studentId}`}>
                ID …{p.studentId.slice(-4)} at {istTime(p.usedAt)}:{" "}
                {p.note === "duplicate"
                  ? "this pass was already used at another counter."
                  : p.note === "skipped_meal"
                    ? "had skipped this meal (not charged)."
                    : p.note === "inactive"
                      ? "account is paused (not charged)."
                      : p.note === "too_old"
                        ? "sent more than a week late, so it wasn't recorded."
                        : "the server refused this pass."}
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="note counter-foot">
        Counter {state.counterId.slice(-6)} · Tap the screen once to turn on sound · <Link href="/manager">Admin home</Link>
      </p>
    </main>
  );
}

/** Everything the counter needs to work offline for the coming week. */
async function fetchConfig(client: SupabaseClient): Promise<CounterConfig> {
  const { data: hostelId, error } = await client.rpc("my_managed_hostel");
  if (error) throw new Error("Couldn't load the hostel. Check the internet and try again.");
  if (!hostelId) throw new Error("This login isn't an admin of the mess.");
  const [{ data: hostel, error: hErr }, { data: times, error: tErr }] = await Promise.all([
    client.from("hostels").select("id, name").eq("id", hostelId).single(),
    client.from("meal_times").select("type, serve_from, serve_to").eq("hostel_id", hostelId),
  ]);
  // Any part missing: keep the whole set-up saved before, never half of a new one.
  if (hErr || tErr) throw new Error("Couldn't load the hostel. Check the internet and try again.");
  const today = istDate();
  const { data: meals, error: mErr } = await client
    .from("meals")
    .select("id, hostel_id, date, type, cutoff_at")
    .eq("hostel_id", hostel.id)
    .gte("date", today)
    .lte("date", istDate(6))
    .order("cutoff_at");
  if (mErr) throw new Error("Couldn't load today's meals.");
  const res = await fetch("/api/pass/public-key");
  const key = (await res.json().catch(() => ({}))) as { publicKey?: string; message?: string };
  if (!res.ok || !key.publicKey) throw new Error(key.message ?? "Couldn't load the Meal Pass key.");
  if (!rawKeyFromPem(key.publicKey)) throw new Error("The Meal Pass key on the server isn't a valid Ed25519 public key.");
  return {
    hostelId: hostel.id,
    hostelName: hostel.name,
    publicKeyPem: key.publicKey,
    date: today,
    times: times?.length === 4 ? times : undefined,
    meals: (meals ?? []).map((m) => ({ id: m.id, hostelId: m.hostel_id, date: m.date, type: m.type, cutoffAt: m.cutoff_at })),
  };
}
