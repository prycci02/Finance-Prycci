"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/components/providers/session-provider";
import { apiFetch } from "@/lib/api-client";
import { type PlanType, type PlanLimits, getPlanLimits, PLANS } from "@/lib/plans";

interface UsePlanReturn {
  plan: PlanType;
  role: "user" | "owner";
  limits: PlanLimits;
  loading: boolean;
  /** true quando não foi possível descobrir o plano (erro na API). */
  error: boolean;
  isPro: boolean;
  isBusiness: boolean;
  canUse: (feature: keyof PlanLimits) => boolean;
}

export function usePlan(): UsePlanReturn {
  const { user } = useAuth();
  const [plan, setPlan] = useState<PlanType>("free");
  const [role, setRole] = useState<"user" | "owner">("user");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }

    apiFetch("/api/user/plan")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data.plan && data.plan in PLANS) setPlan(data.plan as PlanType);
        if (data.role === "owner") setRole("owner");
        setError(false);
      })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [user]);

  const limits = getPlanLimits(plan);

  return {
    plan,
    role,
    limits,
    loading,
    error,
    isPro: plan === "pro" || plan === "business",
    isBusiness: plan === "business",
    canUse: (feature) => {
      const val = limits[feature];
      if (typeof val === "boolean") return val;
      if (typeof val === "number") return val > 0;
      return true;
    },
  };
}
