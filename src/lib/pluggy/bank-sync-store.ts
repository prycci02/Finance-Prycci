"use client";

import { useSyncExternalStore } from "react";
import { apiFetch } from "@/lib/api-client";
import type { BankSyncState } from "@/lib/pluggy/sync-state";

// Estado da sincronização na tela, compartilhado entre o cabeçalho (botão + painel),
// a lista de bancos e o dashboard. Cada banco é acompanhado separadamente:
// POST /api/pluggy/sync dispara todos e responde na hora; depois chamamos
// POST /api/pluggy/sync/item para cada banco até ele sair de "sincronizando".

export interface BankSyncEntry {
  id: string;
  institution: string;
  state: BankSyncState;
  message: string | null;
}

interface Snapshot {
  running: boolean;
  panelOpen: boolean;
  banks: BankSyncEntry[];
  dataVersion: number;   // muda quando algum banco terminou de gravar dados → telas recarregam
  lastFinishedAt: number | null;
}

const POLL_MS = 4_000;
const MAX_WAIT_MS = 4 * 60_000;

const EMPTY: Snapshot = { running: false, panelOpen: false, banks: [], dataVersion: 0, lastFinishedAt: null };
let snap: Snapshot = EMPTY;
const listeners = new Set<() => void>();
const following = new Set<string>();

function set(patch: Partial<Snapshot>) {
  snap = { ...snap, ...patch };
  listeners.forEach((l) => l());
}

function upsert(entry: BankSyncEntry) {
  const banks = snap.banks.some((b) => b.id === entry.id)
    ? snap.banks.map((b) => (b.id === entry.id ? entry : b))
    : [...snap.banks, entry];
  set({ banks });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Acompanha UM banco até ele ficar pronto (ou desistir de esperar, sem travar a tela)
async function follow(id: string, institution: string) {
  if (following.has(id)) return;
  following.add(id);
  const started = Date.now();
  let failures = 0;
  try {
    while (true) {
      let json: Partial<BankSyncEntry> & { error?: string } = {};
      try {
        const res = await apiFetch("/api/pluggy/sync/item", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        json = await res.json().catch(() => ({}));
        if (!res.ok && !json.state) throw new Error(json.error || `HTTP ${res.status}`);
        failures = 0;
      } catch (e) {
        if (++failures < 3) { await sleep(POLL_MS); continue; }
        upsert({ id, institution, state: "error", message: e instanceof Error ? e.message : "Erro de rede" });
        return;
      }

      const state = (json.state as BankSyncState) || "error";
      upsert({ id, institution: json.institution || institution, state, message: json.message ?? null });
      if (state !== "syncing") {
        if (state === "updated") set({ dataVersion: snap.dataVersion + 1 });
        return;
      }
      if (Date.now() - started > MAX_WAIT_MS) {
        upsert({ id, institution, state: "syncing", message: "O banco está demorando. Os dados entram sozinhos assim que ele terminar." });
        return;
      }
      await sleep(POLL_MS);
    }
  } finally {
    following.delete(id);
  }
}

// Botão "Sincronizar": dispara todos os bancos e acompanha cada um
export async function startSyncAll(): Promise<{ ok: boolean; error?: string; count: number }> {
  if (snap.running) return { ok: true, count: snap.banks.length };
  set({ running: true, panelOpen: true, banks: [] });
  try {
    const res = await apiFetch("/api/pluggy/sync", { method: "POST" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.error) return { ok: false, error: String(json.error || `HTTP ${res.status}`), count: 0 };
    const banks = (json.banks || []) as BankSyncEntry[];
    set({ banks: banks.map((b) => ({ id: b.id, institution: b.institution, state: b.state, message: b.message })) });
    await Promise.all(banks.filter((b) => b.state === "syncing").map((b) => follow(b.id, b.institution)));
    return { ok: true, count: banks.length };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Erro de rede", count: 0 };
  } finally {
    set({ running: false, lastFinishedAt: Date.now(), dataVersion: snap.dataVersion + 1 });
  }
}

// Depois de conectar/reconectar um banco: acompanhar só ele
export async function followBank(id: string, institution: string) {
  upsert({ id, institution, state: "syncing", message: null });
  set({ panelOpen: true });
  await follow(id, institution);
}

export function closeSyncPanel() {
  set({ panelOpen: false });
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function useBankSync(): Snapshot {
  return useSyncExternalStore(subscribe, () => snap, () => EMPTY);
}
