"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/providers/session-provider";
import { apiFetch } from "@/lib/api-client";

export interface BankConnection {
  id: string;
  item_id: string;
  institution_name: string;
  status: string;
  source: "pluggy" | "manual";
  created_at: string;
  last_synced_at: string | null;
  last_sync_error: string | null;
  needs_reconnect: boolean;
  status_reason: string | null;
  status_message: string | null;
  account_count: number;
  first_account_id: string | null;
  first_account_name: string | null;
}

// Conexões do usuário (bancos via Open Finance + extratos importados), com status.
export function useBankConnections() {
  const { user } = useAuth();
  const [items, setItems] = useState<BankConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch("/api/pluggy/items");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setItems(json.items || []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro ao carregar bancos");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => { reload(); }, [reload]);

  return { items, loading, error, reload };
}

// "há 3 horas", "ontem", "há 5 dias"
export function timeAgo(iso: string | null): string {
  if (!iso) return "nunca";
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  if (d === 1) return "ontem";
  return `há ${d} dias`;
}
