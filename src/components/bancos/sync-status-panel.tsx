"use client";

import { CheckCircle2, Loader2, XCircle, AlertTriangle, X } from "lucide-react";
import { closeSyncPanel, useBankSync } from "@/lib/pluggy/bank-sync-store";
import { SYNC_STATE_LABEL, type BankSyncState } from "@/lib/pluggy/sync-state";
import { translateInstitution } from "@/lib/institutions";

const STYLE: Record<BankSyncState, { cls: string; Icon: typeof Loader2 }> = {
  syncing: { cls: "text-sky-400", Icon: Loader2 },
  updated: { cls: "text-emerald-400", Icon: CheckCircle2 },
  error: { cls: "text-red-400", Icon: XCircle },
  reconnect: { cls: "text-amber-400", Icon: AlertTriangle },
};

// Painel com o status de cada banco durante a sincronização ("sincronizando", "atualizado", "erro")
export function SyncStatusPanel() {
  const { panelOpen, banks, running } = useBankSync();
  if (!panelOpen) return null;

  return (
    <div className="absolute right-0 top-full z-40 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-lg border border-slate-800 bg-slate-900 p-3 shadow-xl">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-sm font-medium text-white">{running ? "Sincronizando bancos" : "Sincronização"}</p>
        <button onClick={closeSyncPanel} aria-label="Fechar" className="text-slate-500 hover:text-slate-300">
          <X className="h-4 w-4" />
        </button>
      </div>
      {banks.length === 0 ? (
        <p className="text-xs text-slate-400">{running ? "Pedindo atualização aos bancos..." : "Nenhum banco conectado."}</p>
      ) : (
        <ul className="space-y-2">
          {banks.map((b) => {
            const { cls, Icon } = STYLE[b.state];
            return (
              <li key={b.id} className="flex items-start gap-2">
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${cls} ${b.state === "syncing" ? "animate-spin" : ""}`} />
                <div className="min-w-0">
                  <p className="text-sm text-white">
                    {translateInstitution(b.institution)}{" "}
                    <span className={`text-xs ${cls}`}>— {SYNC_STATE_LABEL[b.state].toLowerCase()}</span>
                  </p>
                  {b.message && <p className="text-xs text-slate-400">{b.message}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {banks.some((b) => b.state === "reconnect") && (
        <p className="mt-2 text-xs text-amber-400">Abra Contas e clique em Reconectar no banco indicado.</p>
      )}
    </div>
  );
}
