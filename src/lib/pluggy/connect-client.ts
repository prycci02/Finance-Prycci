"use client";

import { apiFetch } from "@/lib/api-client";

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

// Depois de conectar/reconectar: registra o item, puxa os dados e atualiza o resumo.
export async function saveAndSyncItem(itemId: string) {
  const saveRes = await apiFetch("/api/pluggy/items", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ itemId }),
  });
  if (!saveRes.ok) {
    const err = await saveRes.json().catch(() => ({}));
    throw new Error(err.error || `Erro ao salvar conexão (${saveRes.status})`);
  }
  const syncRes = await apiFetch("/api/pluggy/sync", { method: "POST" });
  const syncData = await syncRes.json().catch(() => ({}));
  await apiFetch("/api/pluggy/force-cache", { method: "POST" }).catch(() => {});
  return { ok: syncRes.ok && !!syncData.synced, data: syncData as { message?: string; error?: string } };
}
