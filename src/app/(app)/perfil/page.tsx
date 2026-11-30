"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/providers/session-provider";
import { usePlan } from "@/hooks/use-plan";
import { PLANS } from "@/lib/plans";
import { apiFetch } from "@/lib/api-client";
import { toast } from "@/hooks/use-toast";
import { User, Mail, LogOut, Shield, ArrowUpRight, ExternalLink, CheckCircle } from "lucide-react";

interface SubscriptionInfo {
  subscription: {
    plan: string; status: string; amount: number; current_period_end: string | null;
    cancel_at: string | null; last_payment_status: string | null;
  } | null;
  accessUntil: string | null;
  manageUrl: string;
}

const STATUS_LABEL: Record<string, string> = {
  authorized: "Ativa", paused: "Pausada", cancelled: "Cancelada", pending: "Aguardando pagamento",
};

function fmtDate(d: string | null | undefined) {
  return d ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "long" }).format(new Date(d)) : "—";
}

export default function PerfilPage() {
  const { user, signOut } = useAuth();
  const { plan, role, loading: planLoading, error: planError } = usePlan();
  const searchParams = useSearchParams();
  const upgraded = searchParams.get("upgrade") === "success";
  const [billing, setBilling] = useState<SubscriptionInfo | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (!user) return;
    apiFetch("/api/billing/subscription")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setBilling(d))
      .catch(() => {});
  }, [user]);

  async function cancelar() {
    if (!confirm("Cancelar a assinatura? Você continua com acesso até o fim do período já pago.")) return;
    setCancelling(true);
    try {
      const res = await apiFetch("/api/billing/cancel", { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Erro ao cancelar");
      toast({ title: "Assinatura cancelada", description: `Seu acesso continua até ${fmtDate(d.accessUntil)}.` });
      window.location.reload();
    } catch (e) {
      toast({ title: "Erro", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
      setCancelling(false);
    }
  }

  const sub = billing?.subscription;
  const subActive = sub?.status === "authorized";

  const name = user?.user_metadata?.name || user?.email?.split("@")[0] || "Usuário";
  const email = user?.email || "—";
  const createdAt = user?.created_at
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "long" }).format(new Date(user.created_at))
    : "—";

  const planInfo = PLANS[plan];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Perfil</h1>
        <p className="text-sm text-slate-400">Suas informações de conta</p>
      </div>

      <Card className="border-slate-800 bg-slate-900">
        <CardHeader>
          <CardTitle className="text-white">Dados pessoais</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <User className="h-5 w-5 text-slate-400" />
            <div>
              <p className="text-xs text-slate-500">Nome</p>
              <p className="text-sm font-medium text-white">{name}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Mail className="h-5 w-5 text-slate-400" />
            <div>
              <p className="text-xs text-slate-500">Email</p>
              <p className="text-sm font-medium text-white">{email}</p>
            </div>
          </div>
          <p className="text-xs text-slate-600">Membro desde {createdAt}</p>
        </CardContent>
      </Card>

      {/* Plano */}
      <Card className="border-slate-800 bg-slate-900">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-white">
            <Shield className="h-5 w-5 text-slate-400" />
            Plano
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {upgraded && (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-300">
              <CheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
              Pagamento enviado! Assim que o Mercado Pago confirmar, seu plano é ativado (normalmente em poucos minutos).
            </div>
          )}
          {planLoading ? (
            <p className="text-sm text-slate-500">Carregando...</p>
          ) : planError ? (
            <p className="text-sm text-red-400">Não foi possível carregar o seu plano. Recarregue a página.</p>
          ) : (
            <>
              <div className="flex items-center gap-3">
                <span className={`rounded-full px-3 py-1 text-sm font-semibold ${
                  plan === "business" ? "bg-blue-500/10 text-blue-400" :
                  plan === "pro" ? "bg-emerald-500/10 text-emerald-400" :
                  "bg-slate-800 text-slate-300"
                }`}>
                  {planInfo.name}
                </span>
                {role === "owner" && (
                  <span className="text-xs text-slate-500">Dono do app — acesso total</span>
                )}
                {role !== "owner" && planInfo.price > 0 && (
                  <span className="text-sm text-slate-500">
                    R$ {planInfo.price.toFixed(2).replace(".", ",")}/mês
                  </span>
                )}
              </div>
              <ul className="space-y-1">
                {planInfo.features.map((f) => (
                  <li key={f} className="text-xs text-slate-400">• {f}</li>
                ))}
              </ul>
              {sub && role !== "owner" && (
                <div className="space-y-1 rounded-lg border border-slate-800 p-3 text-sm">
                  <p className="text-slate-300">
                    Assinatura: <span className="font-medium text-white">{STATUS_LABEL[sub.status] ?? sub.status}</span>
                    {sub.last_payment_status === "rejected" && (
                      <span className="ml-2 text-xs text-amber-400">Último pagamento recusado — atualize o cartão no Mercado Pago</span>
                    )}
                  </p>
                  {subActive && <p className="text-slate-400">Próxima cobrança: {fmtDate(sub.current_period_end)}</p>}
                  {!subActive && billing?.accessUntil && (
                    <p className="text-slate-400">Acesso ao plano até: {fmtDate(billing.accessUntil)}</p>
                  )}
                  <div className="flex flex-wrap gap-2 pt-2">
                    <a href={billing?.manageUrl} target="_blank" rel="noopener noreferrer">
                      <Button size="sm" variant="outline" className="gap-1 border-slate-700 text-slate-300">
                        <ExternalLink className="h-3.5 w-3.5" />
                        Gerenciar assinatura
                      </Button>
                    </a>
                    {subActive && (
                      <Button size="sm" variant="outline" disabled={cancelling} onClick={cancelar}
                        className="border-red-800 text-red-400 hover:bg-red-950/30 hover:text-red-300">
                        {cancelling ? "Cancelando..." : "Cancelar assinatura"}
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {plan === "free" && (
                <Link href="/pricing">
                  <Button size="sm" className="mt-2 gap-1 bg-emerald-500 text-slate-950 hover:bg-emerald-400">
                    <ArrowUpRight className="h-3.5 w-3.5" />
                    Fazer upgrade
                  </Button>
                </Link>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Button
        variant="outline"
        onClick={signOut}
        className="gap-2 border-red-800 text-red-400 hover:bg-red-950/30 hover:text-red-300"
      >
        <LogOut className="h-4 w-4" />
        Sair da conta
      </Button>
    </div>
  );
}
