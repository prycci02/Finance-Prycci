import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import sql from "@/lib/db";
import { reconcileUser } from "@/lib/billing/subscriptions";

export const dynamic = "force-dynamic";

// Assinatura atual do usuário (para a tela Perfil).
export async function GET(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    // Rede de segurança: se algum aviso do Mercado Pago não chegou, relê lá
    await reconcileUser(userId).catch((e) =>
      console.error("[billing/subscription] reconcile:", e instanceof Error ? e.message : e)
    );

    // Mostra: a autorizada mais recente; senão a mais recente que já teve cobrança;
    // senão uma pendente recente. Tentativas canceladas sem pagamento não aparecem.
    const [sub] = await sql`
      SELECT plan, status, amount::float AS amount, current_period_end, cancel_at, last_payment_status, created_at
      FROM subscriptions
      WHERE user_id = ${userId}
        AND (status IN ('authorized', 'paused')
             OR last_payment_status IS NOT NULL
             OR (status = 'pending' AND created_at > now() - interval '24 hours'))
      ORDER BY (status = 'authorized') DESC, (last_payment_status IS NOT NULL) DESC, created_at DESC
      LIMIT 1`;

    const [up] = await sql`SELECT plan_expires_at FROM user_plans WHERE user_id = ${userId}`;

    return NextResponse.json({
      subscription: sub ?? null,
      accessUntil: up?.plan_expires_at ?? null,
      // O Mercado Pago não tem portal próprio por loja: o cliente gerencia
      // as assinaturas na conta dele do Mercado Pago.
      manageUrl: "https://www.mercadopago.com.br/subscriptions",
    });
  } catch (error) {
    console.error("[billing/subscription]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Não foi possível carregar a assinatura." }, { status: 500 });
  }
}
