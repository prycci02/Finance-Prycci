import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import sql from "@/lib/db";
import { cancelPreapproval } from "@/lib/billing/mercadopago";
import { cancelIfStillPending, syncPreapproval } from "@/lib/billing/subscriptions";

export const dynamic = "force-dynamic";

// Cancela a assinatura ativa. O acesso pago continua até o fim do período já pago.
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const subs = await sql`
      SELECT provider_subscription_id FROM subscriptions
      WHERE user_id = ${userId} AND status IN ('authorized', 'paused')`;
    if (subs.length === 0) {
      return NextResponse.json({ error: "Nenhuma assinatura ativa." }, { status: 404 });
    }

    for (const s of subs) {
      await cancelPreapproval(s.provider_subscription_id);
      await syncPreapproval(s.provider_subscription_id);
    }
    // pendentes: cancela só se no Mercado Pago ainda estiverem sem pagamento
    const pendings = await sql`
      SELECT provider_subscription_id FROM subscriptions WHERE user_id = ${userId} AND status = 'pending'`;
    for (const s of pendings) await cancelIfStillPending(s.provider_subscription_id);

    const [up] = await sql`SELECT plan_expires_at FROM user_plans WHERE user_id = ${userId}`;
    return NextResponse.json({ ok: true, accessUntil: up?.plan_expires_at ?? null });
  } catch (error) {
    console.error("[billing/cancel]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Não foi possível cancelar. Tente novamente." }, { status: 500 });
  }
}
