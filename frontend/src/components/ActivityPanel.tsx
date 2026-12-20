"use client";

import { useState } from "react";
import type { AuditLog } from "../lib/types";
import { AuditPanel } from "./AuditPanel";
import { SignInsPanel } from "./SignInsPanel";

type View = "signins" | "other";

/** Activity: sign-ins on one tab, everything else on the other. */
export function ActivityPanel({
  logs,
  pendingSites,
  onSitesChanged,
}: {
  logs: AuditLog[];
  pendingSites: number;
  onSitesChanged: () => void;
}) {
  const [view, setView] = useState<View>("signins");
  const tabs: { id: View; label: string; badge?: number }[] = [
    { id: "signins", label: "Sign-ins", badge: pendingSites },
    { id: "other", label: "Other activity" },
  ];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold text-white">Activity</h1>
      <div
        role="tablist"
        aria-label="Activity"
        className="grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1"
      >
        {tabs.map((t) => {
          const active = view === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`activity-tab-${t.id}`}
              aria-selected={active}
              aria-controls={`activity-view-${t.id}`}
              onClick={() => setView(t.id)}
              className={`flex min-h-[2.75rem] items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors ${
                active
                  ? "bg-white/10 text-white"
                  : "text-slate-400 hover:bg-white/5 hover:text-slate-200"
              }`}
            >
              {t.label}
              {t.badge ? (
                <span
                  className="rounded-full bg-white px-1.5 text-[11px] font-semibold leading-5 text-black"
                  aria-label={`${t.badge} need your attention`}
                >
                  {t.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`activity-view-${view}`}
        aria-labelledby={`activity-tab-${view}`}
      >
        {view === "signins" ? (
          <SignInsPanel onSitesChanged={onSitesChanged} />
        ) : (
          <AuditPanel logs={logs} />
        )}
      </div>
    </div>
  );
}
