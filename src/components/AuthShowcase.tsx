import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ClipboardList,
  Container,
  DollarSign,
  Receipt,
  Send,
  ShieldAlert,
  Timer,
  Truck,
} from "lucide-react";

/**
 * Full-bleed, auto-advancing product story for the sign-in page.
 * Four scenes crossfade with slow drift, each animating one profit lever
 * (detention, yard aging, tender-to-invoice, drayage demurrage).
 * All visuals are built from DOM/CSS — no image or video assets to host.
 * Everything shown is illustrative sample data, and the page says so.
 */

const SCENE_MS = 7000;

const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
const ease = (t: number) => 1 - Math.pow(1 - clamp(t), 3);
const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/* ------------------------------ Scenes ------------------------------ */

function YardClockScene({ p }: { p: number }) {
  const rows = [
    { id: "TRL 4821", store: "Store 0412", base: 6.4, rate: 1.5 },
    { id: "TRL 1177", store: "Store 0388", base: 15.2, rate: 4.5 },
    { id: "TRL 9034", store: "Store 0127", base: 21.6, rate: 3.2 },
  ];
  return (
    <div className="space-y-3">
      {rows.map((r, i) => {
        const h = r.base + r.rate * ease(p);
        const tone = h >= 24 ? "danger" : h >= 18 ? "warning" : "success";
        const color =
          tone === "danger" ? "var(--danger)" : tone === "warning" ? "var(--warning)" : "var(--success)";
        const hh = Math.floor(h);
        const mm = Math.floor((h - hh) * 60);
        return (
          <div
            key={r.id}
            className="rounded-lg border border-border/70 bg-surface/80 p-3 backdrop-blur"
            style={{ animation: `showcase-rise .6s ${i * 0.12}s both ease-out` }}
          >
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 font-semibold">
                <Truck className="h-3.5 w-3.5 text-primary" /> {r.id}
                <span className="font-normal text-muted-foreground">· {r.store}</span>
              </span>
              <span className="font-mono tabular-nums" style={{ color }}>
                {hh}h {String(mm).padStart(2, "0")}m
              </span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
              <div
                className="h-full rounded-full transition-[width] duration-100"
                style={{ width: `${clamp(h / 24) * 100}%`, background: color }}
              />
            </div>
            {tone === "danger" && (
              <div
                className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-danger/40 bg-danger/15 px-2 py-0.5 text-[10px] font-semibold text-danger"
                style={{ animation: "showcase-ping 1.4s infinite" }}
              >
                <ShieldAlert className="h-3 w-3" /> 24h breach — dispatcher alerted
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function DetentionScene({ p }: { p: number }) {
  const total = 3600 * ease(p * 1.25);
  const bars = [22, 30, 38, 47, 58, 70, 84, 100];
  return (
    <div className="rounded-xl border border-border/70 bg-surface/80 p-5 backdrop-blur">
      <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground">
        <DollarSign className="h-3.5 w-3.5 text-success" /> Detention avoided · per month
      </div>
      <div className="mt-2 text-5xl font-black tracking-tight text-success tabular-nums">
        {money(total)}
        <span className="text-2xl">+</span>
      </div>
      <div className="mt-5 flex h-24 items-end gap-1.5">
        {bars.map((b, i) => {
          const local = clamp(p * 1.4 - i * 0.07);
          return (
            <div
              key={i}
              className="flex-1 rounded-t bg-gradient-to-t from-success/30 to-success"
              style={{ height: `${b * ease(local)}%` }}
            />
          );
        })}
      </div>
      <div className="mt-3 flex items-center justify-between text-[11px] text-muted-foreground">
        <span>Late trailers flagged before free time ends</span>
        <span>at $75 / hr</span>
      </div>
    </div>
  );
}

function FlowScene({ p }: { p: number }) {
  const steps = [
    { icon: ClipboardList, label: "Tender in" },
    { icon: Truck, label: "Load planned" },
    { icon: Send, label: "Dispatched" },
    { icon: CheckCircle2, label: "Delivered" },
    { icon: Receipt, label: "Invoiced" },
  ];
  const reached = p * (steps.length - 0.2);
  return (
    <div className="rounded-xl border border-border/70 bg-surface/80 p-5 backdrop-blur">
      <div className="relative flex items-start justify-between">
        <div className="absolute left-5 right-5 top-5 h-0.5 bg-surface-2" />
        <div
          className="absolute left-5 top-5 h-0.5 bg-primary transition-[width] duration-100"
          style={{ width: `calc((100% - 2.5rem) * ${clamp(reached / (steps.length - 1))})` }}
        />
        {steps.map((s, i) => {
          const on = reached >= i;
          return (
            <div key={s.label} className="relative z-10 flex w-16 flex-col items-center gap-2">
              <div
                className="grid h-10 w-10 place-items-center rounded-full border transition-colors duration-300"
                style={{
                  borderColor: on ? "var(--primary)" : "var(--border)",
                  background: on ? "var(--primary)" : "var(--surface-2)",
                  color: on ? "var(--primary-foreground)" : "var(--muted-foreground)",
                }}
              >
                <s.icon className="h-4 w-4" />
              </div>
              <span className={`text-[10px] text-center ${on ? "text-foreground" : "text-muted-foreground"}`}>
                {s.label}
              </span>
            </div>
          );
        })}
      </div>
      <div
        className="mt-5 flex items-center justify-between rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs transition-opacity duration-500"
        style={{ opacity: reached >= steps.length - 1 ? 1 : 0.25 }}
      >
        <span className="font-semibold text-success">Invoice ready — no re-keying</span>
        <span className="font-mono text-success">{money(1840)}</span>
      </div>
    </div>
  );
}

function DrayageScene({ p }: { p: number }) {
  const secLeft = Math.max(0, (2 * 24 + 6) * 3600 - ease(p) * 40 * 3600);
  const d = Math.floor(secLeft / 86400);
  const h = Math.floor((secLeft % 86400) / 3600);
  const risk = clamp(0.15 + ease(p) * 0.7);
  const color = risk > 0.7 ? "var(--danger)" : risk > 0.45 ? "var(--warning)" : "var(--success)";
  return (
    <div className="rounded-xl border border-border/70 bg-surface/80 p-5 backdrop-blur">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Container className="h-4 w-4 text-primary" /> MSKU 7741920
        </span>
        <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[10px] text-muted-foreground">
          Chassis assigned
        </span>
      </div>
      <div className="mt-4 flex items-end gap-2">
        <Timer className="mb-1.5 h-5 w-5" style={{ color }} />
        <div className="text-4xl font-black tabular-nums" style={{ color }}>
          {d}d {String(h).padStart(2, "0")}h
        </div>
        <div className="mb-1.5 text-xs text-muted-foreground">to last free day</div>
      </div>
      <div className="mt-4">
        <div className="flex justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
          <span>Demurrage risk</span>
          <span style={{ color }}>{risk > 0.7 ? "High" : risk > 0.45 ? "Rising" : "Low"}</span>
        </div>
        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-2">
          <div
            className="h-full rounded-full transition-[width] duration-100"
            style={{ width: `${risk * 100}%`, background: color }}
          />
        </div>
      </div>
    </div>
  );
}

const SCENES = [
  {
    key: "yard",
    kicker: "Yard compliance",
    headline: "Every trailer on a live 24-hour clock",
    sub: "Aging alerts fire before free time runs out, not after the bill arrives.",
    Visual: YardClockScene,
  },
  {
    key: "detention",
    kicker: "Profit",
    headline: "Stop paying for detention you could have prevented",
    sub: "Catch late trailers early and keep the money that would have gone to detention.",
    Visual: DetentionScene,
  },
  {
    key: "flow",
    kicker: "Tender to cash",
    headline: "From tender to invoice without re-keying",
    sub: "Load planning, dispatch, delivery and billing in one flow, so nothing falls between systems.",
    Visual: FlowScene,
  },
  {
    key: "drayage",
    kicker: "Drayage",
    headline: "Beat last free day, every container",
    sub: "Countdowns, chassis and appointments, so demurrage never comes as a surprise.",
    Visual: DrayageScene,
  },
] as const;

/* ---------------------------- Showcase shell ---------------------------- */

export function AuthShowcase({ onCta }: { onCta?: () => void }) {
  const [scene, setScene] = useState(0);
  const [p, setP] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const pRef = useRef(0);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (reduced || paused) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      if (document.hidden) return;
      pRef.current += dt / SCENE_MS;
      if (pRef.current >= 1) {
        pRef.current = 0;
        setScene((s) => (s + 1) % SCENES.length);
      }
      setP(pRef.current);
    }, 50);
    return () => window.clearInterval(id);
  }, [reduced, paused]);

  const go = (i: number) => {
    pRef.current = 0;
    setP(0);
    setScene(i);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden" aria-hidden={false}>
      {/* ambient glow + grid */}
      <div
        className="showcase-anim absolute -left-[10%] top-[8%] h-[60vh] w-[60vh] rounded-full opacity-30 blur-3xl"
        style={{ background: "var(--primary)", animation: "showcase-orb 16s ease-in-out infinite" }}
      />
      <div
        className="showcase-anim absolute bottom-[-10%] left-[30%] h-[50vh] w-[50vh] rounded-full opacity-20 blur-3xl"
        style={{ background: "var(--success)", animation: "showcase-orb 20s 3s ease-in-out infinite" }}
      />
      <div
        className="absolute inset-0 opacity-[0.07]"
        style={{
          backgroundImage:
            "linear-gradient(var(--foreground) 1px, transparent 1px), linear-gradient(90deg, var(--foreground) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />
      {/* keeps the form readable */}
      <div className="absolute inset-0 bg-gradient-to-r from-transparent via-background/40 to-background/90" />

      {/* story panel — large screens only */}
      <div
        className="pointer-events-auto absolute inset-y-0 left-0 hidden w-[56%] items-center pl-[6vw] pr-10 lg:flex"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        <div className="relative w-full max-w-md">
          {SCENES.map((s, i) => {
            const active = i === scene;
            return (
              <div
                key={s.key}
                className={`showcase-anim transition-opacity duration-700 ${active ? "relative opacity-100" : "pointer-events-none absolute inset-0 opacity-0"}`}
                style={active ? { animation: "showcase-drift 14s ease-in-out infinite alternate" } : undefined}
                aria-hidden={!active}
              >
                <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">
                  {s.kicker}
                </div>
                <h2 className="mt-2 text-3xl font-black leading-tight tracking-tight">{s.headline}</h2>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{s.sub}</p>
                <div className="mt-6">
                  <s.Visual p={reduced ? 1 : active ? p : 1} />
                </div>
              </div>
            );
          })}

          <div className="mt-6 flex items-center gap-3">
            <div className="flex items-center gap-2">
              {SCENES.map((s, i) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => go(i)}
                  aria-label={`Show: ${s.kicker}`}
                  className="relative h-1.5 w-10 overflow-hidden rounded-full bg-surface-2"
                >
                  <span
                    className="absolute inset-y-0 left-0 bg-primary"
                    style={{ width: i < scene ? "100%" : i === scene ? `${(reduced ? 1 : p) * 100}%` : "0%" }}
                  />
                </button>
              ))}
            </div>
            {onCta && (
              <button
                type="button"
                onClick={onCta}
                className="ml-auto rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
              >
                Start free
              </button>
            )}
          </div>
          <p className="mt-3 text-[10px] text-muted-foreground">Illustrative sample data.</p>
        </div>
      </div>
    </div>
  );
}
