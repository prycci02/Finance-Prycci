"use client";

import { apiFetch } from "@/lib/api-client";
import { followBank } from "@/lib/pluggy/bank-sync-store";
import { decideConnectError } from "@/lib/pluggy/errors";
import { translateInstitution } from "@/lib/institutions";

export interface ConnectResult {
  itemId: string | null;     // null = em andamento, mas a Pluggy não disse qual item (ver bankName)
  alreadyUpdating: boolean;  // havia uma conexão/atualização em andamento: reaproveitamos
  bankName: string | null;   // banco escolhido no widget
}

// Abre o widget da Pluggy (no navegador). Sem itemId = conectar banco novo;
// com itemId = reconectar/atualizar um banco existente (refazer login, renovar consentimento).
// Resolve com o item quando o usuário conclui, ou null se fechar o widget.
// "Atualização já em andamento" (ITEM_IS_ALREADY_UPDATING) não é erro: resolve com
// alreadyUpdating = true e o item existente, para a tela acompanhar em vez de falhar.
export async function openPluggyConnect(itemId?: string): Promise<ConnectResult | null> {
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
    let lastItemId: string | null = null;
    let bankName: string | null = null;
    const widget = new PluggyConnect({
      connectToken: accessToken,
      updateItem: itemId,
      theme: "dark",
      onEvent: (ev) => {
        if (ev.event === "SELECTED_INSTITUTION") bankName = ev.connector?.name ?? bankName;
        if ("item" in ev && ev.item?.id) lastItemId = ev.item.id;
      },
      onSuccess: (data) => { done = true; resolve({ itemId: data.item.id, alreadyUpdating: false, bankName }); },
      onError: (error) => {
        done = true;
        const d = decideConnectError(error, { lastItemId, updateItemId: itemId });
        if (d.kind === "reuse") resolve({ itemId: d.itemId, alreadyUpdating: true, bankName });
        else if (d.kind === "reuse-by-bank") resolve({ itemId: null, alreadyUpdating: true, bankName });
        else reject(new Error(d.message));
      },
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

// Conexão em andamento sem id do item: acompanha o banco já salvo com o mesmo nome, se houver.
async function followSavedBank(bankName: string | null): Promise<boolean> {
  if (!bankName) return false;
  const res = await apiFetch("/api/pluggy/items");
  const json = await res.json().catch(() => ({}));
  const wanted = translateInstitution(bankName).toLowerCase();
  const match = ((json.items || []) as { id: string; institution_name: string; source: string; status: string }[])
    .find((i) => i.source === "pluggy" && i.status !== "DELETED" && translateInstitution(i.institution_name).toLowerCase() === wanted);
  if (!match) return false;
  void followBank(match.id, match.institution_name);
  return true;
}

// Fluxo completo usado pelas telas (Adicionar Banco e Reconectar).
// Devolve a mensagem para o aviso na tela, ou null se o usuário fechou o widget.
export async function connectBank(updateItemId?: string): Promise<{ title: string; description: string } | null> {
  const r = await openPluggyConnect(updateItemId);
  if (!r) return null;

  if (r.itemId) {
    await saveAndSyncItem(r.itemId);
    if (r.alreadyUpdating) {
      return { title: "Conexão já em andamento", description: "Este banco já estava sendo atualizado. Vamos acompanhar essa conexão — os dados aparecem assim que ela terminar." };
    }
    return updateItemId
      ? { title: "Banco reconectado!", description: "Buscando os dados mais recentes — acompanhe o status no topo da tela." }
      : { title: "Banco conectado!", description: "Buscando contas e transações — acompanhe o status no topo da tela." };
  }

  // Em andamento, mas sem o id do item
  const following = await followSavedBank(r.bankName);
  return following
    ? { title: "Conexão já em andamento", description: "Este banco já estava sendo atualizado. Acompanhe o status no topo da tela." }
    : { title: "Conexão já em andamento", description: `Já existe uma conexão${r.bankName ? ` com ${translateInstitution(r.bankName)}` : ""} sendo processada. Aguarde alguns minutos e tente de novo.` };
}
