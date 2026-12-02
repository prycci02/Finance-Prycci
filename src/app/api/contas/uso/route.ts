import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { effectiveUsage, defaultUsage } from "@/lib/account-usage";
import { translateInstitution } from "@/lib/institutions";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

// Uso de cada conta e cartão: Pessoal ou Empresa (accounts.usage).
// O Score Prycci (plano Pro) usa só as contas Pessoais.

// GET: contas e cartões das conexões ativas, com o uso escolhido e o automático
export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const rows = await sql<{ id: string; name: string; type: string; usage: string | null; institution_name: string }[]>`
      SELECT a.id, a.name, a.type, a.usage, p.institution_name
      FROM accounts a JOIN pluggy_items p ON p.id = a.item_id AND p.status <> 'DELETED'
      WHERE a.user_id = ${userId}
      ORDER BY p.institution_name, a.type`;

    return NextResponse.json({
      accounts: rows.map((r) => ({
        id: r.id,
        name: (r.name || "").trim() || translateInstitution(r.institution_name),
        institution: translateInstitution(r.institution_name),
        kind: r.type === "CREDIT" || r.type === "CREDIT_CARD" ? "cartao" : "conta",
        usage: effectiveUsage(r.usage, r.institution_name),
        automatic: r.usage === null,
        defaultUsage: defaultUsage(r.institution_name),
      })),
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Erro ao carregar contas" }, { status: 500 });
  }
}

// PATCH { accountId, usage: "pessoal" | "empresa" | null }  (null = voltar ao automático)
export async function PATCH(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const body = (await request.json().catch(() => ({}))) as { accountId?: string; usage?: string | null };
    if (!body.accountId || !/^[0-9a-f-]{36}$/i.test(body.accountId)) {
      return NextResponse.json({ error: "accountId inválido" }, { status: 400 });
    }
    const usage = body.usage === "pessoal" || body.usage === "empresa" ? body.usage : body.usage === null ? null : undefined;
    if (usage === undefined) return NextResponse.json({ error: "usage deve ser pessoal, empresa ou null" }, { status: 400 });

    // Só o dono da conta altera
    const [row] = await sql`UPDATE accounts SET usage = ${usage} WHERE id = ${body.accountId}::uuid AND user_id = ${userId} RETURNING id`;
    if (!row) return NextResponse.json({ error: "Conta não encontrada" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Erro ao salvar" }, { status: 500 });
  }
}
