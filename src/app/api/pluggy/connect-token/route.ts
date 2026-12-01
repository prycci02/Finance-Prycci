import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireBankSlot } from "@/lib/plan-guard";
import { createPluggyClient } from "@/lib/pluggy/client";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Gera um connectToken para o Pluggy Connect Widget
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const body = await request.json().catch(() => ({}));
    const itemId = (body as { itemId?: string }).itemId;

    // Reconectar/atualizar um banco: só se o item pertencer ao usuário logado
    if (itemId) {
      const [owned] = await sql`
        SELECT 1 FROM pluggy_items WHERE item_id = ${itemId} AND user_id = ${userId} AND source = 'pluggy'
      `;
      if (!owned) {
        return NextResponse.json({ error: "Este item não pertence a você" }, { status: 403 });
      }
    } else {
      // Conectar um banco novo: respeitar o limite de bancos do plano
      const limited = await requireBankSlot(userId);
      if (limited) return limited;
    }

    const client = createPluggyClient();
    // clientUserId: a Pluggy devolve esse id nos avisos (webhooks), ligando o banco ao usuário
    const { accessToken } = await client.createConnectToken(itemId || undefined, { clientUserId: userId });

    return NextResponse.json({ accessToken });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro ao gerar token";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
