import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireBankSlot } from "@/lib/plan-guard";
import { createPluggyClient } from "@/lib/pluggy/client";
import { assessItem, reasonMessage } from "@/lib/pluggy/status";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Salva um novo item do Pluggy no banco (ou atualiza o status depois de reconectar)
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
    // Conectou/reconectou agora: o status atual da Pluggy substitui qualquer aviso antigo
    const st = assessItem(item as Parameters<typeof assessItem>[0]);

    // O WHERE do ON CONFLICT garante que, mesmo numa corrida entre duas requisições,
    // só o dono atual consegue atualizar o item — o user_id nunca é trocado.
    // institution_name não é sobrescrito: o sync guarda o nome real (ex.: MeuPluggy → Nubank).
    const [row] = await sql`
      INSERT INTO pluggy_items (item_id, institution_name, status, user_id, needs_reconnect, status_reason, status_checked_at)
      VALUES (${itemId}, ${item.connector.name}, ${st.status}, ${userId}, ${st.needsReconnect}, ${st.reason}, now())
      ON CONFLICT (item_id) DO UPDATE SET
        status = EXCLUDED.status,
        needs_reconnect = EXCLUDED.needs_reconnect,
        status_reason = EXCLUDED.status_reason,
        status_checked_at = now()
      WHERE pluggy_items.user_id = EXCLUDED.user_id AND pluggy_items.source = 'pluggy'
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

// Lista as conexões do usuário (Open Finance e extratos importados), com status e última atualização
export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const rows = await sql`
      SELECT pi.id, pi.item_id, pi.institution_name, pi.status, pi.source, pi.created_at,
             pi.last_synced_at, pi.last_sync_error, pi.needs_reconnect, pi.status_reason,
             COUNT(a.id)::int AS account_count,
             MIN(a.name) AS first_account_name,
             (ARRAY_AGG(a.id::text))[1] AS first_account_id
      FROM pluggy_items pi
      LEFT JOIN accounts a ON a.item_id = pi.id
      WHERE pi.user_id = ${userId}
      GROUP BY pi.id
      ORDER BY pi.source, pi.created_at DESC
    `;

    const items = rows.map((r) => ({
      ...r,
      status_message: r.needs_reconnect || r.status_reason ? reasonMessage(r.status_reason) : null,
    }));

    return NextResponse.json({ items });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro ao buscar items";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
