import { createFileRoute } from "@tanstack/react-router";

/**
 * Scheduled pull of every active telematics connection plus the terminal alert sweep.
 * Public route prefix, private handler: requires the job token only the scheduler can read.
 * Scheduled by migration 0007.
 */
export const Route = createFileRoute("/api/public/telematics-sync")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const json = (b: unknown, s: number) =>
          new Response(JSON.stringify(b), {
            status: s,
            headers: { "content-type": "application/json", "cache-control": "no-store" },
          });
        const provided = request.headers.get("x-job-secret") ?? "";
        if (!provided) return json({ error: "unauthorized" }, 401);
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated types lag behind the schema
          const admin = supabaseAdmin as unknown as { from: (t: string) => any; rpc: any };
          const { data: tok } = await admin
            .from("internal_job_tokens")
            .select("token")
            .eq("name", "telematics_sync")
            .maybeSingle();
          if (!tok?.token || tok.token !== provided) return json({ error: "unauthorized" }, 401);

          const { syncConnection } = await import("@/lib/telematics/sync.server");
          const { runTerminalAlerts } = await import("@/lib/terminal-alerts.server");
          const { data: conns } = await admin
            .from("telematics_connections")
            .select("id")
            .neq("status", "DISABLED");
          const results = [];
          for (const c of (conns ?? []) as { id: string }[])
            results.push({ id: c.id, ...(await syncConnection(admin, c.id)) });
          const alerts = await runTerminalAlerts(admin);
          return json({ connections: results.length, results, alerts }, 200);
        } catch (e) {
          console.error("[telematics-sync]", (e as Error).message);
          return json({ error: "sync failed" }, 500);
        }
      },
    },
  },
});
