import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import sql from "@/lib/db";
import { PLANS } from "@/lib/plans";
import { createPreapproval, isTestMode } from "@/lib/billing/mercadopago";
import { buildExternalReference, cancelIfStillPending } from "@/lib/billing/subscriptions";

export const dynamic = "force-dynamic";

// Cria a assinatura no Mercado Pago e devolve o link de pagamento.
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const { plan } = (await request.json().catch(() => ({}))) as { plan?: string };
    if (plan !== "pro" && plan !== "business") {
      return NextResponse.json({ error: "Plano inválido" }, { status: 400 });
    }

    // Antes de tudo, confere no Mercado Pago as assinaturas pendentes deste usuário:
    // se alguma já foi paga (aviso atrasado), ela é sincronizada — nunca cancelada.
    // As que continuam sem pagamento são canceladas para não acumular.
    const pendings = await sql`
      SELECT provider_subscription_id FROM subscriptions
      WHERE user_id = ${userId} AND status = 'pending'`;
    for (const s of pendings) {
      try {
        await cancelIfStillPending(s.provider_subscription_id);
      } catch (e) {
        console.warn("[billing/checkout] pendente não verificada", s.provider_subscription_id, e instanceof Error ? e.message : e);
      }
    }

    const [active] = await sql`
      SELECT 1 FROM subscriptions
      WHERE user_id = ${userId} AND plan = ${plan} AND status = 'authorized'`;
    if (active) {
      return NextResponse.json({ error: "Você já assina este plano." }, { status: 409 });
    }

    const [user] = await sql`SELECT email FROM auth.users WHERE id::text = ${userId}`;
    if (!user?.email) {
      return NextResponse.json({ error: "Conta sem e-mail." }, { status: 400 });
    }

    // No modo de teste o pagador precisa ser um "usuário de teste" do Mercado Pago
    const testPayer = (process.env.MP_TEST_PAYER_EMAIL || "").trim();
    const payerEmail = isTestMode() && testPayer ? testPayer : user.email;

    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin).replace(/\/$/, "");
    const info = PLANS[plan];

    const pre = await createPreapproval({
      reason: `Prycci Finance — Plano ${info.name}`,
      externalReference: buildExternalReference(userId, plan),
      payerEmail,
      amount: info.price,
      backUrl: `${appUrl}/perfil?upgrade=success`,
    });

    await sql`
      INSERT INTO subscriptions (user_id, provider, provider_subscription_id, plan, status, amount)
      VALUES (${userId}, 'mercadopago', ${pre.id}, ${plan}, ${pre.status || "pending"}, ${info.price})
      ON CONFLICT (provider_subscription_id) DO NOTHING`;

    if (!pre.init_point) throw new Error("Mercado Pago não devolveu o link de pagamento");
    return NextResponse.json({ url: pre.init_point });
  } catch (error) {
    console.error("[billing/checkout]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Não foi possível iniciar o pagamento. Tente novamente." }, { status: 500 });
  }
}
