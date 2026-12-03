import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { geocodeAddress } from "./geocode.server";

/** Look up map coordinates for an address. Signed-in users only. */
export const geocode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ address: z.string().min(1).max(300) }).parse(d))
  .handler(async ({ data }) => {
    const p = await geocodeAddress(data.address);
    return p ? { ok: true as const, ...p } : { ok: false as const };
  });
