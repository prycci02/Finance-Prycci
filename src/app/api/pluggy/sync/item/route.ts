import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { checkAndPullItem } from "@/lib/pluggy/sync";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Chamada curta, UM banco por vez: confere o status na Pluggy e, quando a coleta terminou,
// puxa os dados desse banco. A tela chama em intervalos enquanto o banco está "sincronizando".
// Body: { id } — id da conexão em pluggy_items.
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const body = (await request.json().catch(() => ({}))) as { id?: string; force?: boolean };
    if (!body.id || !/^[0-9a-f-]{36}$/i.test(body.id)) {
      return Response.json({ error: "id é obrigatório" }, { status: 400 });
    }

    const [dbItem] = await sql<{ id: string; item_id: string; institution_name: string; last_synced_at: Date | null }[]>`
      SELECT id, item_id, institution_name, last_synced_at FROM pluggy_items
      WHERE id = ${body.id}::uuid AND user_id = ${userId} AND source = 'pluggy'`;
    if (!dbItem) return Response.json({ error: "Banco não encontrado" }, { status: 404 });

    const result = await checkAndPullItem(dbItem, userId, { force: !!body.force });
    return Response.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("SYNC ITEM ERROR:", message);
    return Response.json({ state: "error", message }, { status: 500 });
  }
}
