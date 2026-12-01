import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getUserPlan } from "@/lib/plan-guard";
import { reconcileUser } from "@/lib/billing/subscriptions";
import sql from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    // Usuário sem linha em user_plans (ex.: criado antes do trigger) → cria como Free
    await sql`
      INSERT INTO user_plans (user_id, plan, status)
      VALUES (${userId}, 'free', 'active')
      ON CONFLICT (user_id) DO NOTHING`;

    // Se um aviso do Mercado Pago não chegou, relê lá (falha aqui não impede de responder)
    await reconcileUser(userId).catch((e) =>
      console.error("[api/user/plan] reconcile:", e instanceof Error ? e.message : e)
    );

    const p = await getUserPlan(userId);
    return NextResponse.json({ plan: p.plan, status: p.status, role: p.role });
  } catch (error) {
    // Antes devolvia "free" aqui, escondendo o problema (e mostrando
    // travas erradas para quem paga). Agora o erro aparece.
    console.error("[api/user/plan] Erro ao ler plano:", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Não foi possível carregar o seu plano." }, { status: 500 });
  }
}
