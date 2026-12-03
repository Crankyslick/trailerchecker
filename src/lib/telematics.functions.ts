import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

type RpcClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

async function requireAdminCompany(supabase: unknown): Promise<string> {
  const c = supabase as RpcClient;
  const { data: ok } = await c.rpc("current_user_has_any_role", { _roles: ["owner", "admin"] });
  if (ok !== true) throw new Error("Only owners and admins can manage telematics connections.");
  const { data: companyId } = await c.rpc("current_company_id");
  if (typeof companyId !== "string" || !companyId)
    throw new Error("Your account is not linked to a company yet.");
  return companyId;
}

const connectSchema = z
  .object({
    provider: z.enum(["motive", "samsara", "geotab"]),
    secret: z.string().min(4).max(500),
    username: z.string().max(200).optional(),
    database: z.string().max(100).optional(),
    server: z.string().max(100).optional(),
    label: z.string().max(100).optional(),
    syncLocations: z.boolean().default(true),
    syncHos: z.boolean().default(true),
  })
  .refine((v) => v.provider !== "geotab" || (v.username && v.database), {
    message: "Geotab needs a database and username.",
  });

export const connectTelematics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => connectSchema.parse(d))
  .handler(
    async ({
      context,
      data,
    }): Promise<{ ok: true; account: string } | { ok: false; error: string }> => {
      const companyId = await requireAdminCompany(context.supabase);
      const { providers } = await import("@/lib/telematics/providers.server");
      const { encryptSecret } = await import("@/lib/telematics/crypto.server");
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated types lag behind the schema
      const admin = supabaseAdmin as unknown as { from: (t: string) => any };

      let account: string;
      try {
        account = await providers[data.provider].verify({
          secret: data.secret,
          username: data.username,
          database: data.database,
          server: data.server,
        });
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "Could not connect." };
      }

      const encrypted = await encryptSecret({
        secret: data.secret,
        ...(data.username ? { username: data.username } : {}),
        ...(data.database ? { database: data.database } : {}),
      });
      const { data: conn, error } = await admin
        .from("telematics_connections")
        .upsert(
          {
            company_id: companyId,
            provider: data.provider,
            label: data.label ?? null,
            status: "CONNECTED",
            account_name: account,
            geotab_database: data.database ?? null,
            geotab_server: data.server ?? null,
            sync_locations: data.syncLocations,
            sync_hos: data.syncHos,
            last_error: null,
            created_by: context.userId,
          },
          { onConflict: "company_id,provider" },
        )
        .select("id")
        .single();
      if (error) return { ok: false, error: error.message };
      const { error: ce } = await admin.from("telematics_credentials").upsert(
        {
          connection_id: conn.id,
          company_id: companyId,
          secret_encrypted: encrypted,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "connection_id" },
      );
      if (ce) return { ok: false, error: ce.message };
      return { ok: true, account };
    },
  );

export const disconnectTelematics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ connectionId: z.string().uuid() }).parse(d))
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    const companyId = await requireAdminCompany(context.supabase);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated types lag behind the schema
    const { error } = await (supabaseAdmin as unknown as { from: (t: string) => any })
      .from("telematics_connections")
      .delete()
      .eq("id", data.connectionId)
      .eq("company_id", companyId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const syncTelematicsNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ connectionId: z.string().uuid() }).parse(d))
  .handler(async ({ context, data }) => {
    const c = context.supabase as unknown as RpcClient;
    const { data: ok } = await c.rpc("is_dispatcher_or_admin");
    if (ok !== true) throw new Error("You do not have permission to sync telematics.");
    const { data: companyId } = await c.rpc("current_company_id");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generated types lag behind the schema
    const admin = supabaseAdmin as unknown as { from: (t: string) => any; rpc: any };
    const { data: conn } = await admin
      .from("telematics_connections")
      .select("id")
      .eq("id", data.connectionId)
      .eq("company_id", companyId as string)
      .maybeSingle();
    if (!conn) throw new Error("Connection not found.");
    const { syncConnection } = await import("@/lib/telematics/sync.server");
    return syncConnection(admin, data.connectionId);
  });
