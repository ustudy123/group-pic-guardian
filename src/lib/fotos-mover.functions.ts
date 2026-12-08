// Mover fotos para outra pasta (dia) do mesmo encarregado — pedido de 09/12:
// encarregados mandam no dia seguinte as fotos do dia anterior. Só muda
// data_pasta (a pasta onde a foto aparece); data_envio continua sendo a hora
// real em que chegou no WhatsApp e o arquivo no storage não muda de lugar.

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export const moverFotosDeDia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i) =>
    z
      .object({
        encarregadoId: z.string().uuid(),
        ids: z.array(z.string().uuid()).min(1).max(500),
        novaData: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const { data: roles } = await context.supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId);
    const pode = ((roles ?? []) as Array<{ role: string }>).some(
      (r) => r.role === "admin" || r.role === "analista",
    );
    if (!pode) throw new Error("Só administradores e a equipe de qualidade podem mover fotos.");

    const { data: movidas, error } = await supabaseAdmin
      .from("fotos")
      .update({ data_pasta: data.novaData })
      .in("id", data.ids)
      .eq("encarregado_id", data.encarregadoId)
      .select("id");
    if (error) throw new Error(`Não foi possível mover as fotos: ${error.message}`);
    return { movidas: (movidas ?? []).length };
  });
