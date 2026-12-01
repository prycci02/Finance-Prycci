"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Plus, Lock } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { usePlan } from "@/hooks/use-plan";
import { openPluggyConnect, saveAndSyncItem } from "@/lib/pluggy/connect-client";

export function PluggyWidget() {
  const [loading, setLoading] = useState(false);
  const { limits, loading: planLoading, error: planError } = usePlan();

  async function handleConnect() {
    setLoading(true);
    try {
      // O servidor confere o limite de bancos do plano ao gerar o token
      const itemId = await openPluggyConnect();
      if (!itemId) return; // usuário fechou o widget

      toast({ title: "Banco conectado!", description: "Buscando contas, transações e investimentos..." });
      const { ok, data } = await saveAndSyncItem(itemId);
      if (ok) {
        toast({ title: "Banco adicionado com sucesso!", description: data.message });
      } else {
        toast({ title: "Banco salvo, mas sincronização falhou", description: data.error || data.message || "Tente sincronizar novamente.", variant: "destructive" });
      }
      window.location.reload();
    } catch (err) {
      const e = err as Error & { code?: string };
      toast({
        title: e.code === "BANK_LIMIT" ? "Limite de bancos atingido" : "Erro na conexão",
        description: e.message || "Erro desconhecido",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }

  const button = (
    <Button
      onClick={handleConnect}
      disabled={loading}
      className="gap-2 bg-emerald-500 text-slate-950 hover:bg-emerald-400"
    >
      <Plus className="h-4 w-4" />
      {loading ? "Conectando..." : "Adicionar Banco"}
    </Button>
  );

  // Só mostra o selo de limite quando o plano foi carregado com sucesso e tem
  // limite de bancos (Free). Se a API do plano falhar, não mostra nada.
  if (!planLoading && !planError && limits.maxBanks < Infinity) {
    return (
      <div className="flex items-center gap-2">
        {button}
        <Link href="/pricing">
          <Button variant="ghost" size="sm" className="gap-1 text-xs text-slate-400 hover:text-white">
            <Lock className="h-3 w-3" />
            Limite: {limits.maxBanks}
          </Button>
        </Link>
      </div>
    );
  }

  return button;
}
