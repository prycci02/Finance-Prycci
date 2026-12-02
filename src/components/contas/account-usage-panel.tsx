"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { BankAvatar } from "@/components/bank-avatar";
import { apiFetch } from "@/lib/api-client";
import { toast } from "@/hooks/use-toast";
import { USAGE_LABEL, type AccountUsage } from "@/lib/account-usage";
import { Briefcase } from "lucide-react";

interface UsageAccount {
  id: string;
  name: string;
  institution: string;
  kind: "conta" | "cartao";
  usage: AccountUsage;
  automatic: boolean;
  defaultUsage: AccountUsage;
}

// Pessoal ou Empresa, por conta e cartão. O Score Prycci usa só as contas Pessoais;
// transferências da Empresa para o Pessoal contam como renda (pró-labore).
export function AccountUsagePanel() {
  const [accounts, setAccounts] = useState<UsageAccount[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch("/api/contas/uso");
      const json = await res.json();
      if (res.ok) setAccounts(json.accounts || []);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function choose(a: UsageAccount, usage: AccountUsage) {
    if (usage === a.usage) return;
    setSaving(a.id);
    try {
      // Escolher o mesmo do automático volta ao automático (segue a regra se o banco mudar de nome)
      const res = await apiFetch("/api/contas/uso", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: a.id, usage: usage === a.defaultUsage ? null : usage }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setAccounts((xs) => xs.map((x) => (x.id === a.id ? { ...x, usage, automatic: usage === a.defaultUsage } : x)));
      toast({ title: `${a.institution}: ${USAGE_LABEL[usage]}`, description: "O Score Prycci passa a considerar essa escolha." });
    } catch (e) {
      toast({ title: "Não foi possível salvar", description: e instanceof Error ? e.message : "Erro", variant: "destructive" });
    } finally {
      setSaving(null);
    }
  }

  if (!loaded || accounts.length === 0) return null;

  return (
    <Card className="border-slate-800 bg-slate-900">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-white">
          <Briefcase className="h-4 w-4 text-slate-400" />
          Pessoal ou Empresa
        </CardTitle>
        <p className="text-xs text-slate-500">
          O Score Prycci usa só as contas Pessoais. Dinheiro que vem das contas da Empresa para as Pessoais conta como renda (pró-labore).
          Bancos “Empresas” começam como Empresa.
        </p>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-slate-800">
          {accounts.map((a) => (
            <li key={a.id} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <BankAvatar bankName={a.institution} size={28} />
                <div className="min-w-0">
                  <p className="truncate text-sm text-white">{a.institution} <span className="text-slate-500">· {a.kind === "cartao" ? "cartão" : "conta"}</span></p>
                  <p className="truncate text-xs text-slate-500">{a.name}{a.automatic ? " · automático" : ""}</p>
                </div>
              </div>
              <div className="flex shrink-0 overflow-hidden rounded-md border border-slate-700" role="radiogroup" aria-label={`Uso de ${a.name}`}>
                {(["pessoal", "empresa"] as AccountUsage[]).map((u) => (
                  <button
                    key={u}
                    role="radio"
                    aria-checked={a.usage === u}
                    disabled={saving === a.id}
                    onClick={() => choose(a, u)}
                    className={`px-3 py-1 text-xs transition-colors disabled:opacity-50 ${a.usage === u ? (u === "empresa" ? "bg-sky-500/20 text-sky-300" : "bg-emerald-500/20 text-emerald-300") : "text-slate-400 hover:text-white"}`}
                  >
                    {USAGE_LABEL[u]}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
