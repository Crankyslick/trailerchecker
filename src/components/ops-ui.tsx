import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export type Tone = "ok" | "warn" | "bad" | "info" | "mute";
const TONES: Record<Tone, string> = {
  ok: "bg-success/15 text-success border-success/30",
  warn: "bg-warning/15 text-warning border-warning/30",
  bad: "bg-danger/15 text-danger border-danger/30",
  info: "bg-primary/10 text-primary border-primary/30",
  mute: "bg-surface-2 text-muted-foreground border-border",
};
export function Pill({
  tone = "mute",
  children,
  title,
}: {
  tone?: Tone;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span title={title} className={cn("chip border text-[11px] whitespace-nowrap", TONES[tone])}>
      {children}
    </span>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { key: T; label: string; badge?: number }[];
  value: T;
  onChange: (t: T) => void;
}) {
  return (
    <div className="flex gap-1 border-b border-border overflow-x-auto">
      {tabs.map((t) => (
        <button
          key={t.key}
          onClick={() => onChange(t.key)}
          className={cn(
            "px-3 py-2 text-sm font-medium border-b-2 -mb-px whitespace-nowrap",
            value === t.key
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
          {t.badge ? (
            <span className="ml-1.5 chip border bg-danger/15 text-danger border-danger/30 text-[10px]">
              {t.badge}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export const inputCls =
  "w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm outline-none focus:border-primary";
export const btnCls =
  "inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-2 px-3 py-1.5 text-xs font-medium hover:border-primary disabled:opacity-50";
export const btnPrimary =
  "inline-flex items-center gap-1.5 rounded-md bg-primary text-primary-foreground px-3 py-1.5 text-xs font-semibold hover:opacity-90 disabled:opacity-50";

export function Card({
  title,
  actions,
  children,
}: {
  title?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border bg-surface/60">
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-border">
          <h2 className="text-sm font-semibold">{title}</h2>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="text-sm text-muted-foreground py-6 text-center">{children}</div>;
}

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground border-b border-border">
            {head.map((h) => (
              <th key={h} className="py-2 pr-3 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">{children}</tbody>
      </table>
    </div>
  );
}

export function Stat({
  label,
  value,
  tone,
  sub,
}: {
  label: string;
  value: ReactNode;
  tone?: Tone;
  sub?: ReactNode;
}) {
  return (
    <div
      className={cn("rounded-lg border p-3", tone ? TONES[tone] : "border-border bg-surface/60")}
    >
      <div className="text-[11px] uppercase tracking-wide opacity-80">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {sub ? <div className="text-xs opacity-80">{sub}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Generic form modal driven by a field list.
// ---------------------------------------------------------------------------------------------
export type FieldDef = {
  name: string;
  label: string;
  type?:
    "text" | "number" | "date" | "datetime-local" | "select" | "textarea" | "checkbox" | "password";
  options?: { value: string; label: string }[];
  required?: boolean;
  placeholder?: string;
  step?: string;
  hint?: string;
};
export type FormValues = Record<string, string | boolean>;

export function FormModal({
  title,
  fields,
  initial,
  onSubmit,
  onClose,
  submitLabel = "Save",
  extra,
}: {
  title: string;
  fields: FieldDef[];
  initial?: FormValues;
  onClose: () => void;
  submitLabel?: string;
  onSubmit: (v: FormValues) => Promise<void>;
  extra?: (v: FormValues) => ReactNode;
}) {
  const [v, setV] = useState<FormValues>(() =>
    Object.fromEntries(
      fields.map((f) => [f.name, initial?.[f.name] ?? (f.type === "checkbox" ? false : "")]),
    ),
  );
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    for (const f of fields)
      if (f.required && (v[f.name] === "" || v[f.name] === undefined))
        return toast.error(`${f.label} is required`);
    setBusy(true);
    try {
      await onSubmit(v);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        onSubmit={submit}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-lg border border-border bg-background p-4 space-y-3"
      >
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {fields.map((f) => (
            <label
              key={f.name}
              className={cn("space-y-1 text-xs", f.type === "textarea" && "sm:col-span-2")}
            >
              {f.type === "checkbox" ? (
                <span className="flex items-center gap-2 pt-5">
                  <input
                    type="checkbox"
                    checked={!!v[f.name]}
                    onChange={(e) => setV({ ...v, [f.name]: e.target.checked })}
                  />{" "}
                  {f.label}
                </span>
              ) : (
                <>
                  <span className="text-muted-foreground">
                    {f.label}
                    {f.required ? " *" : ""}
                  </span>
                  {f.type === "select" ? (
                    <select
                      className={inputCls}
                      value={String(v[f.name])}
                      onChange={(e) => setV({ ...v, [f.name]: e.target.value })}
                    >
                      <option value="">—</option>
                      {f.options?.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : f.type === "textarea" ? (
                    <textarea
                      className={inputCls}
                      rows={3}
                      value={String(v[f.name])}
                      placeholder={f.placeholder}
                      onChange={(e) => setV({ ...v, [f.name]: e.target.value })}
                    />
                  ) : (
                    <input
                      className={inputCls}
                      type={f.type ?? "text"}
                      step={f.step}
                      value={String(v[f.name])}
                      placeholder={f.placeholder}
                      onChange={(e) => setV({ ...v, [f.name]: e.target.value })}
                      autoComplete="off"
                    />
                  )}
                  {f.hint ? (
                    <span className="block text-[10px] text-muted-foreground">{f.hint}</span>
                  ) : null}
                </>
              )}
            </label>
          ))}
        </div>
        {extra?.(v)}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button className={btnPrimary} disabled={busy}>
            {busy ? "Saving…" : submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

// -- helpers -----------------------------------------------------------------------------------
export const money = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "—"
    : n.toLocaleString("en-US", { style: "currency", currency: "USD" });
export const fmtDT = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        timeZone: "America/New_York",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";
export const etToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
export const toLocalInput = (iso: string | null | undefined) =>
  iso
    ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60_000)
        .toISOString()
        .slice(0, 16)
    : "";
export const fromLocalInput = (s: string) => (s ? new Date(s).toISOString() : null);
export const num = (s: string | boolean | undefined) =>
  typeof s === "string" && s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : null;
export const txt = (s: string | boolean | undefined) =>
  typeof s === "string" && s.trim() ? s.trim() : null;
