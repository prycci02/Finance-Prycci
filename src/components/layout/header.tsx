"use client";

import { RefreshCw, LogOut } from "lucide-react";
import { useAuth } from "@/components/providers/session-provider";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/date-range-picker";
import { SyncStatusPanel } from "@/components/bancos/sync-status-panel";
import { startSyncAll, useBankSync } from "@/lib/pluggy/bank-sync-store";
import { toast } from "@/hooks/use-toast";

export function Header() {
  const { user, signOut } = useAuth();
  const { running: syncing, lastFinishedAt } = useBankSync();

  const userName = user?.user_metadata?.name || user?.email?.split("@")[0] || "Usuário";
  const lastSync = lastFinishedAt
    ? new Date(lastFinishedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : null;

  // Dispara a atualização de cada banco e acompanha um por um (painel abaixo do botão).
  // A tela não trava nem recarrega: o dashboard se atualiza quando cada banco termina.
  async function handleSync() {
    const r = await startSyncAll();
    if (!r.ok) {
      toast({ title: "Erro na sincronização", description: r.error || "Erro desconhecido", variant: "destructive" });
    }
  }

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-800 bg-slate-950/80 px-4 backdrop-blur-sm sm:px-6 lg:pl-72">
      <div className="flex min-w-0 items-center gap-3 pl-12 lg:pl-0">
        <h2 className="truncate text-base font-semibold text-white sm:text-lg">
          Olá, {userName}
        </h2>
        {lastSync && (
          <span className="hidden text-xs text-slate-500 sm:inline">Sync: {lastSync}</span>
        )}
      </div>

      <div className="relative flex shrink-0 items-center gap-2">
        <SyncStatusPanel />
        <DateRangePicker />
        <Button
          variant="outline"
          size="sm"
          onClick={handleSync}
          disabled={syncing}
          className="gap-2 border-slate-700 text-slate-300 hover:text-white disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          <span className="hidden sm:inline">{syncing ? "Sincronizando..." : "Sincronizar"}</span>
        </Button>
        <Button variant="ghost" size="icon" onClick={signOut} className="text-slate-400 hover:text-white">
          <LogOut className="h-4 w-4" />
        </Button>
      </div>
    </header>
  );
}
