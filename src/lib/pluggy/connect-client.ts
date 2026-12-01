"use client";

import { apiFetch } from "@/lib/api-client";
import { followBank } from "@/lib/pluggy/bank-sync-store";

// Abre o widget da Pluggy (no navegador). Sem itemId = conectar banco novo;
// com itemId = reconectar/atualizar um banco existente (refazer login, renovar consentimento).
// Resolve com o id do item quando o usuário conclui, ou null se fechar o widget.
export async function openPluggyConnect(itemId?: string): Promise<string | null> {
  const tokenRes = await apiFetch("/api/pluggy/connect-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(itemId ? { itemId } : {}),
  });
  if (!tokenRes.ok) {
    const err = await tokenRes.json().catch(() => ({}));
    const e = new Error(err.error || `Erro ao gerar token (${tokenRes.status})`) as Error & { code?: string };
    e.code = err.code;
    throw e;
  }
  const { accessToken } = await tokenRes.json();
  const { PluggyConnect } = await import("pluggy-connect-sdk");

  return new Promise((resolve, reject) => {
    let done = false;
    const widget = new PluggyConnect({
      connectToken: accessToken,
      updateItem: itemId,
      theme: "dark",
      onSuccess: (data) => { done = true; resolve(data.item.id); },
      onError: (error) => { done = true; reject(new Error(error.message)); },
      onClose: () => { if (!done) resolve(null); },
    });
    widget.init().catch(reject);
  });
}

// Depois de conectar/reconectar: registra o item e acompanha a sincronização SÓ desse banco
// (painel de status no cabeçalho). Não espera terminar: a tela se atualiza sozinha.
export async function saveAndSyncItem(itemId: string): Promise<{ id: string; institution: string }> {
  const saveRes = await apiFetch("/api/pluggy/items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ itemId }),
  });
  const json = await saveRes.json().catch(() => ({}));
  if (!saveRes.ok) {
    throw new Error(json.error || `Erro ao salvar conexão (${saveRes.status})`);
  }
  const row = json.item as { id: string; institution_name: string };
  void followBank(row.id, row.institution_name);
  return { id: row.id, institution: row.institution_name };
}
