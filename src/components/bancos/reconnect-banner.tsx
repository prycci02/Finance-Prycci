"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { useBankConnections } from "@/hooks/use-bank-connections";
import { translateInstitution } from "@/lib/institutions";

// Faixa no topo de todas as telas quando algum banco precisa ser reconectado.
export function ReconnectBanner() {
  const { items } = useBankConnections();
  const pathname = usePathname();
  const broken = items.filter((c) => c.source === "pluggy" && c.needs_reconnect);
  if (broken.length === 0) return null;

  const names = Array.from(new Set(broken.map((c) => translateInstitution(c.institution_name))));
  const list = names.length > 2 ? `${names.slice(0, 2).join(", ")} e mais ${names.length - 2}` : names.join(" e ");

  return (
    <div className="flex flex-col gap-2 border-b border-red-900/60 bg-red-950/40 px-4 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <p className="flex items-start gap-2 text-red-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
        <span>
          {names.length === 1 ? "O banco" : "Os bancos"} <strong className="text-white">{list}</strong>{" "}
          {names.length === 1 ? "precisa" : "precisam"} ser reconectado{names.length === 1 ? "" : "s"} para continuar atualizando.
        </span>
      </p>
      {pathname !== "/contas" && (
        <Link href="/contas" className="shrink-0 font-medium text-red-300 underline-offset-2 hover:text-white hover:underline">
          Reconectar agora →
        </Link>
      )}
    </div>
  );
}
