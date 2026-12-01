import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { createPluggyClient } from "@/lib/pluggy/client";
import { triggerItemUpdate, type DbItem } from "@/lib/pluggy/sync";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Botão "Sincronizar": pede à Pluggy para atualizar CADA banco e responde na hora.
// Não espera os bancos (isso estourava o limite de 60 s da Vercel — FUNCTION_INVOCATION_TIMEOUT).
// Os dados entram depois, banco a banco:
//   - pela tela, que chama POST /api/pluggy/sync/item para cada banco até ficar pronto;
//   - pelos webhooks da Pluggy (item/updated, transactions/*), em api/pluggy/webhook.
// IMPORTANTE: todo retorno deve ser Response.json() — nunca texto puro
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    if (!(process.env.PLUGGY_CLIENT_ID || "").trim() || !(process.env.PLUGGY_CLIENT_SECRET || "").trim()) {
      return Response.json({ error: "PLUGGY_CLIENT_ID/SECRET não configurados" }, { status: 500 });
    }

    // Só conexões Open Finance ativas; extratos importados e conexões apagadas não têm o que puxar
    const savedItems = await sql<DbItem[]>`
      SELECT id, item_id, institution_name FROM pluggy_items
      WHERE user_id = ${userId} AND source = 'pluggy' AND status <> 'DELETED'
      ORDER BY created_at DESC`;

    if (savedItems.length === 0) {
      return Response.json({ message: "Nenhum banco conectado.", banks: [] });
    }

    const pluggy = createPluggyClient();
    const banks = await Promise.all(savedItems.map((it) => triggerItemUpdate(it, pluggy)));

    return Response.json({
      message: `Sincronização iniciada em ${banks.length} banco(s).`,
      banks,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("SYNC TRIGGER ERROR:", message);
    return Response.json({ error: message }, { status: 500 });
  }
}
