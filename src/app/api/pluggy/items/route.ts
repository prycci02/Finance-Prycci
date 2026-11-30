import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireBankSlot } from "@/lib/plan-guard";
import { createPluggyClient } from "@/lib/pluggy/client";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Salva um novo item do Pluggy no banco
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const { itemId } = (await request.json()) as { itemId: string };
    if (!itemId) {
      return NextResponse.json({ error: "itemId é obrigatório" }, { status: 400 });
    }

    // Se o item já está cadastrado para outro usuário, recusar (não transferir o dono)
    const [existing] = await sql`
      SELECT user_id FROM pluggy_items WHERE item_id = ${itemId}
    `;
    if (existing && existing.user_id !== userId) {
      return NextResponse.json({ error: "Este item não pertence a você" }, { status: 403 });
    }

    // Banco novo para este usuário: respeitar o limite de bancos do plano
    if (!existing) {
      const limited = await requireBankSlot(userId);
      if (limited) return limited;
    }

    const pluggy = createPluggyClient();
    const item = await pluggy.fetchItem(itemId);

    // O WHERE do ON CONFLICT garante que, mesmo numa corrida entre duas requisições,
    // só o dono atual consegue atualizar o item — o user_id nunca é trocado.
    const [row] = await sql`
      INSERT INTO pluggy_items (item_id, institution_name, status, user_id)
      VALUES (${itemId}, ${item.connector.name}, ${item.status}, ${userId})
      ON CONFLICT (item_id) DO UPDATE SET
        institution_name = EXCLUDED.institution_name,
        status = EXCLUDED.status
      WHERE pluggy_items.user_id = EXCLUDED.user_id
      RETURNING *
    `;

    if (!row) {
      return NextResponse.json({ error: "Este item não pertence a você" }, { status: 403 });
    }

    return NextResponse.json({ item: row });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro ao salvar item";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// Lista todos os items conectados do usuário
export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const items = await sql`
      SELECT * FROM pluggy_items WHERE user_id = ${userId} ORDER BY created_at DESC
    `;

    return NextResponse.json({ items });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro ao buscar items";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
