/* eslint-disable @typescript-eslint/no-explicit-any -- generated Database types lag behind this schema; regenerate after applying migration 0006 */
/** Applies parsed terminal records to the database and raises LFD / demurrage / per-diem alerts. Server-only. */
import {
  chargeAlerts,
  diffAvailability,
  changeMessage,
  perDiemFreeThrough,
  type Availability,
  type Tier,
} from "./terminal";
import type { TerminalRecord } from "./terminal-ingest";

type Admin = { from: (t: string) => any };

async function notify(
  admin: Admin,
  companyId: string,
  title: string,
  body: string,
  type: string,
  link = "/terminals",
) {
  await admin
    .from("notifications")
    .insert({ company_id: companyId, title, body, type, link, role_target: "dispatcher" });
}

export async function applyTerminalRecords(
  admin: Admin,
  companyId: string,
  records: TerminalRecord[],
) {
  const { data: terms } = await admin
    .from("terminals")
    .select("id,code")
    .eq("company_id", companyId);
  const termByCode = new Map<string, string>(
    (terms ?? []).map((t: { id: string; code: string }) => [t.code.toUpperCase(), t.id]),
  );
  const counts = {
    availability: 0,
    gate_events: 0,
    eir: 0,
    restrictions: 0,
    appointments: 0,
    changes: 0,
    unknown_terminal: 0,
  };

  for (const r of records) {
    const terminalId =
      "terminal_code" in r && r.terminal_code ? (termByCode.get(r.terminal_code) ?? null) : null;
    if ("terminal_code" in r && r.terminal_code && !terminalId) counts.unknown_terminal++;

    if (r.type === "availability") {
      const { data: prevRow } = await admin
        .from("container_availability")
        .select("*")
        .eq("company_id", companyId)
        .eq("container_number", r.container_number)
        .maybeSingle();
      const prev: Availability | null = prevRow
        ? {
            container_number: r.container_number,
            available: prevRow.available,
            holds: prevRow.holds ?? [],
            vessel_arrived_at: prevRow.vessel_arrived_at,
            discharged_at: prevRow.discharged_at,
            last_free_day: prevRow.last_free_day,
            vessel_eta: prevRow.vessel_eta,
          }
        : null;
      const next: Availability = {
        container_number: r.container_number,
        available: r.available ?? prev?.available ?? false,
        holds: r.holds ?? prev?.holds ?? [],
        vessel_arrived_at: r.vessel_arrived_at ?? prev?.vessel_arrived_at ?? null,
        discharged_at: r.discharged_at ?? prev?.discharged_at ?? null,
        last_free_day: r.last_free_day ?? prev?.last_free_day ?? null,
        vessel_eta: r.vessel_eta ?? prev?.vessel_eta ?? null,
      };
      const now = new Date().toISOString();
      const { error } = await admin.from("container_availability").upsert(
        {
          company_id: companyId,
          container_number: r.container_number,
          terminal_id: terminalId ?? prevRow?.terminal_id ?? null,
          steamship_line: r.steamship_line ?? prevRow?.steamship_line ?? null,
          size: r.size ?? prevRow?.size ?? null,
          vessel_name: r.vessel_name ?? prevRow?.vessel_name ?? null,
          voyage: r.voyage ?? prevRow?.voyage ?? null,
          vessel_eta: next.vessel_eta,
          vessel_arrived_at: next.vessel_arrived_at,
          discharged_at: next.discharged_at,
          available: next.available,
          available_at: next.available && !prev?.available ? now : (prevRow?.available_at ?? null),
          holds: next.holds,
          last_free_day: next.last_free_day,
          lfd_source: r.last_free_day ? "terminal" : (prevRow?.lfd_source ?? null),
          last_synced_at: now,
          source: "feed",
        },
        { onConflict: "company_id,container_number" },
      );
      if (error) continue;
      counts.availability++;
      const changes = diffAvailability(prev, next);
      if (changes.length) {
        await admin.from("container_availability_events").insert(
          changes.map((c) => ({
            company_id: companyId,
            container_number: r.container_number,
            event_type: c.event_type,
            old_value: c.old_value,
            new_value: c.new_value,
            source: "feed",
          })),
        );
        for (const c of changes)
          await notify(
            admin,
            companyId,
            "Container update",
            changeMessage(c, r.container_number),
            `terminal_${c.event_type.toLowerCase()}`,
          );
        counts.changes += changes.length;
      }
    } else if (r.type === "ingate" || r.type === "outgate") {
      const dedupe = r.event_id
        ? `${r.type}:${r.event_id}`
        : `${r.type}:${r.container_number}:${r.occurred_at}`;
      const { error } = await admin.from("terminal_gate_events").insert({
        company_id: companyId,
        terminal_id: terminalId,
        container_number: r.container_number,
        event_type: r.type.toUpperCase(),
        occurred_at: r.occurred_at,
        truck_plate: r.truck_plate,
        chassis_number: r.chassis_number,
        source: "feed",
        dedupe_key: dedupe,
      });
      if (!error) {
        counts.gate_events++;
        await notify(
          admin,
          companyId,
          r.type === "outgate" ? "Container out-gated" : "Container in-gated",
          `${r.container_number} ${r.type === "outgate" ? "left" : "entered"} the terminal${r.truck_plate ? ` (truck ${r.truck_plate})` : ""}.`,
          `terminal_${r.type}`,
        );
      }
    } else if (r.type === "eir") {
      const { error } = await admin.from("eir_records").insert({
        company_id: companyId,
        terminal_id: terminalId,
        container_number: r.container_number,
        interchange_type: r.interchange_type,
        eir_number: r.eir_number,
        issued_at: r.issued_at,
        seal_number: r.seal_number,
        chassis_number: r.chassis_number,
        truck_plate: r.truck_plate,
        condition: r.condition,
        damage_notes: r.damage_notes,
        source: "feed",
      });
      if (!error) {
        counts.eir++;
        if (r.condition === "DAMAGED")
          await notify(
            admin,
            companyId,
            "EIR damage noted",
            `${r.container_number}: ${r.damage_notes ?? "damage recorded on interchange"}.`,
            "terminal_eir_damage",
          );
      }
    } else if (r.type === "restriction") {
      const { error } = await admin.from("terminal_restrictions").insert({
        company_id: companyId,
        terminal_id: terminalId,
        kind: r.kind,
        title: r.title,
        details: r.details,
        starts_at: r.starts_at,
        ends_at: r.ends_at,
        affects: r.affects,
        severity: r.severity,
        source: "feed",
      });
      if (!error) {
        counts.restrictions++;
        await notify(admin, companyId, "Terminal restriction", r.title, "terminal_restriction");
      }
    } else if (r.type === "appointment") {
      if (!terminalId) continue;
      const q = admin.from("terminal_appointments");
      const { data: existing } = r.confirmation_number
        ? await q
            .select("id")
            .eq("company_id", companyId)
            .eq("terminal_id", terminalId)
            .eq("confirmation_number", r.confirmation_number)
            .maybeSingle()
        : { data: null };
      const row = {
        company_id: companyId,
        terminal_id: terminalId,
        container_number: r.container_number,
        move_type: r.move_type,
        window_start: r.window_start,
        window_end: r.window_end,
        status: r.status,
        confirmation_number: r.confirmation_number,
        source: "feed",
      };
      const { error } = existing
        ? await admin
            .from("terminal_appointments")
            .update(row)
            .eq("id", existing.id)
            .eq("company_id", companyId)
        : await admin.from("terminal_appointments").insert(row);
      if (!error) counts.appointments++;
    }
  }
  return counts;
}

const today = (tz = "America/New_York") =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());

/** Sweep every container for LFD / demurrage / per-diem alerts; one notification per alert key per day. */
export async function runTerminalAlerts(admin: Admin): Promise<{ raised: number }> {
  const t = today();
  const { data: avail } = await admin
    .from("container_availability")
    .select("*")
    .not("last_free_day", "is", null);
  const { data: tariffs } = await admin.from("demurrage_tariffs").select("*").eq("active", true);
  let raised = 0;
  for (const a of (avail ?? []) as {
    company_id: string;
    container_number: string;
    terminal_id: string | null;
    steamship_line: string | null;
    last_free_day: string | null;
  }[]) {
    const { data: gates } = await admin
      .from("terminal_gate_events")
      .select("event_type,occurred_at")
      .eq("company_id", a.company_id)
      .eq("container_number", a.container_number)
      .order("occurred_at", { ascending: true });
    const out = (gates ?? []).find((g: { event_type: string }) => g.event_type === "OUTGATE");
    const back = out
      ? (gates ?? []).find(
          (g: { event_type: string; occurred_at: string }) =>
            g.event_type === "INGATE" && g.occurred_at > out.occurred_at,
        )
      : null;
    const dayOf = (iso: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso));
    const mine = (tariffs ?? []).filter(
      (x: { company_id: string }) => x.company_id === a.company_id,
    );
    const dem =
      mine.find(
        (x: { charge_type: string; terminal_id: string | null }) =>
          x.charge_type === "DEMURRAGE" && x.terminal_id === a.terminal_id,
      ) ??
      mine.find(
        (x: { charge_type: string; terminal_id: string | null }) =>
          x.charge_type === "DEMURRAGE" && !x.terminal_id,
      );
    const pd = mine.find(
      (x: { charge_type: string; steamship_line: string | null }) =>
        x.charge_type === "PER_DIEM" &&
        x.steamship_line &&
        a.steamship_line &&
        x.steamship_line.toLowerCase() === a.steamship_line.toLowerCase(),
    );
    const alerts = chargeAlerts({
      containerNumber: a.container_number,
      today: t,
      lastFreeDay: a.last_free_day,
      pickedUpDay: out ? dayOf(out.occurred_at) : null,
      perDiemFreeThroughDay:
        out && pd ? perDiemFreeThrough(dayOf(out.occurred_at), pd.free_days) : null,
      returnedDay: back ? dayOf(back.occurred_at) : null,
      demurrageTiers: (dem?.tiers ?? []) as Tier[],
      perDiemTiers: (pd?.tiers ?? []) as Tier[],
    });
    for (const al of alerts) {
      const key = al.level === "ACCRUING" ? `${al.key}:${t}` : al.key;
      const { error } = await admin
        .from("container_alert_state")
        .insert({ company_id: a.company_id, container_number: a.container_number, alert_key: key });
      if (error) continue; // already raised (unique)
      await notify(
        admin,
        a.company_id,
        al.kind === "DEMURRAGE" ? "Demurrage alert" : "Per-diem alert",
        `${a.container_number}: ${al.message}`,
        `terminal_${al.kind.toLowerCase()}`,
      );
      raised++;
    }
  }
  return { raised };
}
