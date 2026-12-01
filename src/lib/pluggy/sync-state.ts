// Estado de sincronização de cada banco, como aparece na tela (sem dependências: testável).
//
//   syncing   → a Pluggy está buscando dados no banco (ou o app está gravando)
//   updated   → dados atualizados
//   error     → a última tentativa falhou (tentaremos de novo)
//   reconnect → só o usuário resolve (refazer login / renovar consentimento)

export type BankSyncState = "syncing" | "updated" | "error" | "reconnect";

export const SYNC_STATE_LABEL: Record<BankSyncState, string> = {
  syncing: "Sincronizando",
  updated: "Atualizado",
  error: "Erro",
  reconnect: "Precisa reconectar",
};

// A Pluggy ainda está coletando dados deste item?
export function isPluggyUpdating(item: { status?: string | null }): boolean {
  return String(item.status ?? "") === "UPDATING";
}

// Os dados da Pluggy são mais novos que os gravados no app? (decide se precisa puxar de novo)
export function needsDataPull(
  pluggyLastUpdatedAt: string | Date | null | undefined,
  appLastSyncedAt: string | Date | null | undefined,
): boolean {
  if (!appLastSyncedAt) return true;
  if (!pluggyLastUpdatedAt) return false;
  const p = new Date(pluggyLastUpdatedAt).getTime();
  const a = new Date(appLastSyncedAt).getTime();
  if (isNaN(p) || isNaN(a)) return true;
  return p > a;
}

// Estado a partir da linha gravada em pluggy_items
export function stateFromRow(row: {
  status: string | null;
  needs_reconnect: boolean | null;
  last_sync_error: string | null;
}): BankSyncState {
  if (row.needs_reconnect) return "reconnect";
  if (row.status === "UPDATING") return "syncing";
  if (row.last_sync_error) return "error";
  return "updated";
}
