"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { BarChart3, Check, Zap, Building2 } from "lucide-react";
import { PLANS, type PlanType } from "@/lib/plans";
import { useAuth } from "@/components/providers/session-provider";
import { apiFetch } from "@/lib/api-client";
import { toast } from "@/hooks/use-toast";

// Nomes, preços e recursos vêm de src/lib/plans.ts (fonte única).
// Aqui fica só a aparência de cada cartão.
const LOOK: Record<PlanType, {
  icon: React.ReactNode; popular: boolean; cta: string;
  bg: string; border: string; text: string; iconBg: string; btn: string;
}> = {
  free: {
    icon: <BarChart3 className="h-6 w-6" />, popular: false, cta: "Criar conta grátis",
    bg: "bg-slate-900", border: "border-slate-800", text: "text-slate-300",
    iconBg: "bg-slate-800 text-slate-300", btn: "bg-slate-700 text-white hover:bg-slate-600",
  },
  pro: {
    icon: <Zap className="h-6 w-6" />, popular: true, cta: "Assinar Pro",
    bg: "bg-emerald-950/30", border: "border-emerald-500/50", text: "text-emerald-400",
    iconBg: "bg-emerald-500/10 text-emerald-400", btn: "bg-emerald-500 text-slate-950 hover:bg-emerald-400",
  },
  business: {
    icon: <Building2 className="h-6 w-6" />, popular: false, cta: "Assinar Business",
    bg: "bg-blue-950/30", border: "border-blue-500/50", text: "text-blue-400",
    iconBg: "bg-blue-500/10 text-blue-400", btn: "bg-blue-500 text-white hover:bg-blue-400",
  },
};

const ORDER: PlanType[] = ["free", "pro", "business"];

function formatPrice(price: number) {
  return price === 0 ? "R$ 0" : price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export default function PricingPage() {
  const { user } = useAuth();
  const router = useRouter();
  const [busy, setBusy] = useState<PlanType | null>(null);

  async function choose(plan: PlanType) {
    if (plan === "free") {
      router.push(user ? "/dashboard" : "/cadastro");
      return;
    }
    if (!user) {
      router.push(`/cadastro?plan=${plan}`);
      return;
    }
    setBusy(plan);
    try {
      const res = await apiFetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || "Não foi possível iniciar o pagamento.");
      window.location.href = data.url; // página de pagamento do Mercado Pago
    } catch (e) {
      toast({ title: "Erro no pagamento", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
      setBusy(null);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center bg-slate-950 px-4 py-16">
      <Link href="/" className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-500">
        <BarChart3 className="h-7 w-7 text-slate-950" />
      </Link>
      <h1 className="text-3xl font-bold text-white">Prycci Finance</h1>
      <p className="mt-2 text-center text-slate-400">Escolha o plano ideal para organizar suas finanças</p>

      {!user && (
        <div className="mt-6 flex gap-4 text-sm">
          <Link href="/login" className="text-slate-400 hover:text-white">Entrar</Link>
          <Link href="/cadastro" className="text-slate-400 hover:text-white">Criar conta</Link>
        </div>
      )}

      <div className="mt-12 grid w-full max-w-4xl gap-6 sm:grid-cols-3">
        {ORDER.map((id) => {
          const plan = PLANS[id];
          const look = LOOK[id];
          return (
            <Card key={id} className={`relative ${look.bg} ${look.border} border transition-transform hover:scale-[1.02]`}>
              {look.popular && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-emerald-500 px-3 py-0.5 text-xs font-semibold text-slate-950">
                  Mais popular
                </div>
              )}
              <CardHeader className="text-center">
                <div className={`mx-auto flex h-12 w-12 items-center justify-center rounded-xl ${look.iconBg}`}>{look.icon}</div>
                <CardTitle className="mt-3 text-white">{plan.name}</CardTitle>
                <div className="mt-2">
                  <span className="text-3xl font-bold text-white">{formatPrice(plan.price)}</span>
                  {plan.price > 0 && <span className="text-sm text-slate-400">/mês</span>}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <ul className="space-y-2">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-2 text-sm text-slate-300">
                      <Check className={`mt-0.5 h-4 w-4 shrink-0 ${look.text}`} />
                      {feature}
                    </li>
                  ))}
                </ul>
                <Button className={`w-full ${look.btn}`} disabled={busy !== null} onClick={() => choose(id)}>
                  {busy === id ? "Abrindo pagamento..." : look.cta}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="mt-12 space-y-2 text-center text-sm text-slate-500">
        <p>Pagamento mensal pelo Mercado Pago. Cancele a qualquer momento — o acesso continua até o fim do período pago.</p>
        {!user && (
          <Link href="/login" className="inline-block text-emerald-400 hover:underline">Já tem conta? Entrar</Link>
        )}
      </div>
    </div>
  );
}
