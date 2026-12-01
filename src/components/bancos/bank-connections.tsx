"use client";

import { useEffect, useState } from "react";
import { useBankSync, type BankSyncEntry } from "@/lib/pluggy/bank-sync-store";
import { SYNC_STATE_LABEL, type BankSyncState } from "@/lib/pluggy/sync-state";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { BankAvatar } from "@/components/bank-avatar";
import { ImportStatementPanel } from "@/components/bancos/import-statement-panel";
import { useBankConnections, timeAgo, type BankConnection } from "@/hooks/use-bank-connections";
import { openPluggyConnect, saveAndSyncItem } from "@/lib/pluggy/connect-client";
import { translateInstitution } from "@/lib/institutions";
import { apiFetch } from "@/lib/api-client";
import { toast } from "@/hooks/use-toast";
import { Building2, FileUp, RefreshCw, Trash2 } from "lucide-react";

type Tone = "ok" | "warn" | "error" | "info" | "muted";

const TONE_CLASSES: Record<Tone, string> = {
  ok: "bg-emerald-500/15 text-emerald-400",
  warn: "bg-amber-500/15 text-amber-400",
  error: "bg-red-500/15 text-red-400",
  info: "bg-sky-500/15 text-sky-400",
  muted: "bg-slate-800 text-slate-400",
};

const STALE_MS = 3 * 86400_000;

const LIVE_TONE: Record<BankSyncState, Tone> = { syncing: "info", updated: "ok", error: "error", reconnect: "error" };

function describe(c: BankConnection, live?: BankSyncEntry): { label: string; tone: Tone; detail: string | null } {
  if (c.source === "manual") return { label: "Extrato importado", tone: "muted", detail: null };
  // Sincronização em andamento nesta tela: mostra o estado ao vivo
  if (live) return { label: SYNC_STATE_LABEL[live.state], tone: LIVE_TONE[live.state], detail: live.message };
  if (c.needs_reconnect) return { label: "Precisa reconectar", tone: "error", detail: c.status_message };
  if (c.status === "UPDATING") return { label: "Sincronizando", tone: "info", detail: null };
  if (c.status_reason) return { label: "Instável", tone: "warn", detail: c.status_message };
  if (c.last_sync_error) return { label: "Erro no último sync", tone: "warn", detail: "Tentaremos de novo automaticamente." };
  if (!c.last_synced_at || Date.now() - new Date(c.last_synced_at).getTime() > STALE_MS) {
    return { label: "Desatualizado", tone: "warn", detail: "Clique em Sincronizar para buscar os dados mais recentes." };
  }
  return { label: "OK", tone: "ok", detail: null };
}

export function BankConnections() {
  const { items, loading, error, reload } = useBankConnections();
  const { banks: liveBanks, dataVersion } = useBankSync();
  const [busy, setBusy] = useState<string | null>(null);

  // Um banco terminou de sincronizar → recarrega a lista (última sincronização, contas)
  useEffect(() => { if (dataVersion > 0) reload(); }, [dataVersion, reload]);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);

  async function handleReconnect(c: BankConnection) {
    setBusy(c.id);
    try {
      const itemId = await openPluggyConnect(c.item_id);
      if (!itemId) return;
      await saveAndSyncItem(itemId);
      toast({ title: "Banco reconectado!", description: "Buscando os dados mais recentes — acompanhe o status no topo da tela." });
      reload();
    } catch (e) {
      toast({ title: "Erro ao reconectar", description: e instanceof Error ? e.message : "Erro desconhecido", variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete(c: BankConnection) {
    if (!c.first_account_id) return;
    setBusy(c.id);
    try {
      const res = await apiFetch(`/api/import/statement?accountId=${c.first_account_id}`, { method: "DELETE" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      toast({ title: "Conta importada removida" });
      window.location.reload();
    } catch (e) {
      toast({ title: "Erro ao remover", description: e instanceof Error ? e.message : "Erro desconhecido", variant: "destructive" });
    } finally {
      setBusy(null);
      setConfirmDelete(null);
    }
  }

  const manualAccounts = items
    .filter((c) => c.source === "manual" && c.first_account_id)
    .map((c) => ({ id: c.first_account_id as string, label: `${c.first_account_name} • ${c.institution_name}` }));

  return (
    <Card className="border-slate-800 bg-slate-900">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle className="flex items-center gap-2 text-white">
          <Building2 className="h-4 w-4 text-slate-400" />
          Bancos e extratos
        </CardTitle>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowImport((v) => !v)}
          className="gap-2 border-slate-700 text-slate-300 hover:text-white"
        >
          <FileUp className="h-4 w-4" />
          {showImport ? "Fechar importação" : "Importar extrato (OFX/CSV)"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {showImport && (
          <ImportStatementPanel
            manualAccounts={manualAccounts}
            onDone={() => { setShowImport(false); window.location.reload(); }}
          />
        )}

        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-14 rounded-lg" />
            <Skeleton className="h-14 rounded-lg" />
          </div>
        ) : error ? (
          <p className="text-sm text-red-400">Não foi possível carregar seus bancos: {error}</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-slate-400">
            Nenhum banco conectado. Conecte pelo botão <strong className="text-white">Adicionar Banco</strong> no Dashboard
            ou importe um extrato do seu banco.
          </p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {items.map((c) => {
              const st = describe(c, liveBanks.find((b) => b.id === c.id));
              const name = translateInstitution(c.institution_name);
              return (
                <li key={c.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <BankAvatar bankName={name} size={36} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-medium text-white">{name}</p>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${TONE_CLASSES[st.tone]}`}>{st.label}</span>
                      </div>
                      <p className="text-xs text-slate-500">
                        {c.source === "manual" ? "Último extrato importado" : "Última sincronização"}: {timeAgo(c.last_synced_at)}
                        {c.account_count > 0 && ` • ${c.account_count} conta${c.account_count > 1 ? "s" : ""}`}
                        {c.source === "manual" && c.first_account_name && ` • ${c.first_account_name}`}
                      </p>
                      {st.detail && <p className={`mt-0.5 text-xs ${st.tone === "error" ? "text-red-400" : "text-amber-400"}`}>{st.detail}</p>}
                    </div>
                  </div>

                  <div className="flex shrink-0 gap-2">
                    {c.source === "pluggy" && c.needs_reconnect && (
                      <Button
                        size="sm"
                        onClick={() => handleReconnect(c)}
                        disabled={busy === c.id}
                        className="gap-2 bg-red-500 text-white hover:bg-red-400"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${busy === c.id ? "animate-spin" : ""}`} />
                        Reconectar
                      </Button>
                    )}
                    {c.source === "manual" && (confirmDelete === c.id ? (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(null)} className="text-slate-400">
                          Cancelar
                        </Button>
                        <Button size="sm" onClick={() => handleDelete(c)} disabled={busy === c.id} className="bg-red-500 text-white hover:bg-red-400">
                          Apagar conta e transações
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(c.id)} className="gap-1 text-slate-400 hover:text-red-400">
                        <Trash2 className="h-3.5 w-3.5" />
                        Remover
                      </Button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {!loading && !error && items.length > 0 && (
          <button onClick={reload} className="text-xs text-slate-500 hover:text-slate-300">Atualizar status</button>
        )}
      </CardContent>
    </Card>
  );
}
