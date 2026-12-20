"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import QrScanner from "@/components/QrScanner";
import { istDate, istTime } from "@/components/useStudent";
import {
  applySyncResults,
  flagged,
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
import { browserSupabase } from "@/lib/supabase/browser";

// Counter screen: the mess counter scans Meal Passes, even with no internet.
// - Passes are checked on this device with the public key (no server needed).
// - Each accepted pass is remembered, so the same pass is refused a second time.
// - When online, accepted passes are sent to the server every few seconds.
// The counter is logged in as the hostel's mess manager.

const STATE_KEY = "pashmina-counter-state:v1";
const CONFIG_KEY = "pashmina-counter-config:v1";
const SAME_CODE_IGNORE_MS = 5000; // the same QR held in front of the camera is read only once
const SYNC_EVERY_MS = 15_000;

interface CounterConfig {
  hostelId: string;
  hostelName: string;
  publicKeyPem: string;
  meals: (CounterMeal & { cutoffAt: string })[]; // today and the next 6 days, so the counter works offline all week
  date: string; // India date the list was loaded
}

type Verdict = PassVerdict & { shownAt: number };

function loadConfig(): CounterConfig | null {
  try {
    const c = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "null") as CounterConfig | null;
    return c && c.hostelId && c.publicKeyPem && Array.isArray(c.meals) ? c : null;
  } catch {
    return null;
  }
}

function todaysMeals(config: CounterConfig | null): CounterConfig["meals"] {
  const today = istDate();
  return config ? config.meals.filter((m) => m.date === today) : [];
}

/** The meal being served now: the latest one today whose cutoff has passed, else today's first. */
function currentMeal(config: CounterConfig | null, now = Date.now()): string | null {
  const meals = todaysMeals(config);
  const passed = meals.filter((m) => new Date(m.cutoffAt).getTime() <= now);
  return (passed.at(-1) ?? meals[0])?.id ?? null;
}

function beep(ok: boolean) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const tones = ok ? [880] : [220, 180];
    tones.forEach((hz, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = hz;
      gain.gain.value = 0.15;
      osc.connect(gain).connect(ctx.destination);
      const t = ctx.currentTime + i * 0.2;
      osc.start(t);
      osc.stop(t + (ok ? 0.12 : 0.18));
    });
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch {
    // sound is a nice-to-have
  }
  navigator.vibrate?.(ok ? 80 : [120, 80, 120]);
}

export default function CounterPage() {
  const router = useRouter();
  const [supabase, setSupabase] = useState<SupabaseClient | null>(null);
  const [config, setConfig] = useState<CounterConfig | null>(null);
  const [rawKey, setRawKey] = useState<Uint8Array | null>(null);
  const [mealId, setMealId] = useState<string | null>(null);
  const [state, setState] = useState<CounterState | null>(null);
  const stateRef = useRef<CounterState | null>(null);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [online, setOnline] = useState(true);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [syncProblem, setSyncProblem] = useState<string | null>(null);
  const [serverServed, setServerServed] = useState<number | null>(null);
  const [setupProblem, setSetupProblem] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const busyRef = useRef(false);
  const lastCodeRef = useRef<{ text: string; at: number } | null>(null);
  const syncingRef = useRef(false);

  /** Save state everywhere at once: memory (for checks), disk (for reloads), screen. */
  const commit = useCallback((next: CounterState) => {
    stateRef.current = next;
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(next));
    } catch {
      // storage full: the in-memory copy still protects this session
    }
    setState(next);
  }, []);

  // 1. Load what this counter remembers, then log-in check and fresh setup when online.
  useEffect(() => {
    const saved = parseState(localStorage.getItem(STATE_KEY), () => `counter-${crypto.randomUUID()}`);
    commit(prune(saved, istDate(-1)));
    setOnline(navigator.onLine);

    const cached = loadConfig();
    if (cached) {
      setConfig(cached);
      setRawKey(rawKeyFromPem(cached.publicKeyPem));
      setMealId(currentMeal(cached));
    }

    let client: SupabaseClient;
    try {
      client = browserSupabase();
    } catch (e) {
      setSetupProblem(e instanceof Error ? e.message : "Supabase is not set up.");
      return;
    }
    client.auth.getSession().then(async ({ data }) => {
      if (!data.session) {
        router.replace("/login");
        return;
      }
      setSupabase(client);
      if (!navigator.onLine) return;
      try {
        const fresh = await fetchConfig(client);
        localStorage.setItem(CONFIG_KEY, JSON.stringify(fresh));
        setConfig(fresh);
        setRawKey(rawKeyFromPem(fresh.publicKeyPem));
        setMealId((m) => (m && todaysMeals(fresh).some((x) => x.id === m) ? m : currentMeal(fresh)));
        setSetupProblem(null);
      } catch (e) {
        if (!cached) setSetupProblem(e instanceof Error ? e.message : "Couldn't set up the counter.");
      }
    });
  }, [commit, router]);

  // 2. Keep the screen awake while the counter is open (where the browser allows it).
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const grab = () => nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    grab();
    const onVisible = () => document.visibilityState === "visible" && grab();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release().catch(() => {});
    };
  }, []);

  // 3. Send accepted passes to the server.
  const sync = useCallback(async () => {
    if (!supabase || syncingRef.current || !navigator.onLine) return;
    const current = stateRef.current;
    if (!current) return;
    const batch = unsynced(current);
    if (batch.length === 0) return;
    syncingRef.current = true;
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        setSyncProblem("Logged out. Log in again as the mess manager to send passes.");
        return;
      }
      const res = await fetch("/api/counter/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${data.session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          counterId: current.counterId,
          passes: batch.map((e) => ({ mealId: e.mealId, studentId: e.studentId, token: e.token, usedAt: e.usedAt })),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { results?: SyncResult[]; message?: string };
      if (!res.ok) {
        setSyncProblem(body.message ?? "Couldn't send passes. They are kept here and will be sent again.");
        return;
      }
      // Re-read the latest state: more passes may have been scanned while we waited.
      commit(applySyncResults(stateRef.current ?? current, body.results ?? []));
      setLastSync(new Date().toISOString());
      setSyncProblem(null);
    } catch {
      setSyncProblem(null); // just offline; we'll try again
    } finally {
      syncingRef.current = false;
    }
  }, [supabase, commit]);

  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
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
  }, [sync]);

  // 4. Plates served by ALL counters (server count), when online.
  useEffect(() => {
    if (!supabase || !mealId) return;
    const load = () =>
      navigator.onLine &&
      supabase.rpc("meal_served_count", { p_meal_id: mealId }).then(({ data }) => {
        if (typeof data === "number") setServerServed(data);
      });
    setServerServed(null);
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [supabase, mealId, lastSync]);

  const meals = todaysMeals(config);
  const meal = meals.find((m) => m.id === mealId) ?? null;

  // After midnight the chosen meal belongs to yesterday: move to today's meal.
  useEffect(() => {
    if (config && !meal) {
      const next = currentMeal(config);
      if (next) setMealId(next);
    }
  }, [config, meal]);

  // 5. Check one scanned pass.
  const handleCode = useCallback(
    async (text: string) => {
      const now = Date.now();
      const last = lastCodeRef.current;
      if (last && last.text === text && now - last.at < SAME_CODE_IGNORE_MS) return;
      if (busyRef.current || !rawKey || !meal || !stateRef.current) return;
      busyRef.current = true;
      lastCodeRef.current = { text, at: now };
      try {
        const v = await checkPassAtCounter(text, rawKey, meal, usedAtLookup(stateRef.current));
        if (v.ok && stateRef.current) {
          commit(recordUse(stateRef.current, v.payload, text.trim(), new Date()));
          setTimeout(sync, 1500);
        }
        setVerdict({ ...v, shownAt: Date.now() });
        beep(v.ok);
      } finally {
        busyRef.current = false;
      }
    },
    [rawKey, meal, commit, sync],
  );

  // The big result stays up a moment, then the counter is ready for the next student.
  useEffect(() => {
    if (!verdict) return;
    const id = setTimeout(() => setVerdict(null), verdict.ok ? 2200 : 4000);
    return () => clearTimeout(id);
  }, [verdict]);

  if (setupProblem && !config) {
    return (
      <main className="counter">
        <div className="counter-panel">
          <h1>Counter</h1>
          <p>{setupProblem}</p>
          <p className="note">The first time, the counter must be online and logged in as the mess manager.</p>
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
          </div>
        </div>
        <label className="counter-meal">
          <span className="sr-only">Meal being served</span>
          <select value={mealId ?? ""} onChange={(e) => setMealId(e.target.value)}>
            {meals.map((m) => (
              <option key={m.id} value={m.id}>
                {m.type}
              </option>
            ))}
          </select>
        </label>
      </header>

      {staleList && (
        <p className="counter-warn">
          The saved meal list (from {config.date}) has no meals for today. Connect to the internet once to load them.
        </p>
      )}
      {meals.length === 0 && !staleList && <p className="counter-warn">No meals are listed for today.</p>}

      <div className="counter-stage">
        {meal && rawKey ? (
          <QrScanner onCode={handleCode} paused={!!verdict} />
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
          if (manual.trim()) handleCode(manual.trim());
          setManual("");
        }}
      >
        <label htmlFor="manual">No camera? A USB/Bluetooth scanner or pasted pass text works here:</label>
        <div className="row">
          <input id="manual" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Pass text" autoComplete="off" />
          <button type="submit" className="saffron">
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
                    : "the server refused this pass."}
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="note counter-foot">
        Counter {state.counterId.slice(-6)} · <Link href="/manager">Headcount</Link>
      </p>
    </main>
  );
}

/** Everything the counter needs to work offline for the rest of the day. */
async function fetchConfig(client: SupabaseClient): Promise<CounterConfig> {
  const { data: user } = await client.auth.getUser();
  const { data: hostels, error } = await client
    .from("hostels")
    .select("id, name")
    .eq("mess_manager_id", user.user?.id ?? "");
  if (error) throw new Error("Couldn't load the hostel. Check the internet and try again.");
  if (!hostels || hostels.length === 0) throw new Error("This login isn't the mess manager for any hostel.");
  const hostel = hostels[0];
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
    meals: (meals ?? []).map((m) => ({ id: m.id, hostelId: m.hostel_id, date: m.date, type: m.type, cutoffAt: m.cutoff_at })),
  };
}
