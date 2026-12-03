import { createFileRoute } from "@tanstack/react-router";
import { parseTerminalPayload } from "@/lib/terminal-ingest";

/**
 * Inbound terminal feed (vessel / discharge / availability / LFD / gate events / EIR / restrictions).
 *
 *   POST /api/public/terminal
 *   Authorization: Bearer <inbound token from Integrations>
 *
 * Terminals and portal aggregators rarely offer a universal API, so this is the receiving side:
 * point a portal scraper, an eModal/Navis export job, a middleware tool or a terminal's own
 * webhook here. Body is `{ records: [...] }` or a single record; see src/lib/terminal-ingest.ts.
 */
export const Route = createFileRoute("/api/public/terminal")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const json = (b: unknown, s: number) =>
          new Response(JSON.stringify(b), {
            status: s,
            headers: { "content-type": "application/json", "cache-control": "no-store" },
          });
        const auth = request.headers.get("authorization") ?? "";
        const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
        if (!token) return json({ error: "Missing bearer token" }, 401);

        const text = await request.text();
        if (text.length > 1_000_000) return json({ error: "Body too large (max 1 MB)" }, 413);
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          return json({ error: "Invalid JSON" }, 400);
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated types lag behind the schema
        const admin = supabaseAdmin as unknown as { from: (t: string) => any; rpc: any };
        const { data: secret } = await admin
          .from("sync_secrets")
          .select("company_id")
          .eq("inbound_token", token)
          .maybeSingle();
        if (!secret) return json({ error: "Invalid token" }, 401);

        const { records, rejected } = parseTerminalPayload(raw);
        if (records.length === 0) return json({ error: "No usable records", rejected }, 400);
        if (records.length > 500) return json({ error: "Too many records (max 500)" }, 400);

        const { applyTerminalRecords } = await import("@/lib/terminal-alerts.server");
        const result = await applyTerminalRecords(admin, secret.company_id as string, records);
        return json({ ...result, rejected }, 200);
      },
    },
  },
});
