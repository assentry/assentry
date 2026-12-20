"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AgentsPanel } from "../../components/AgentsPanel";
import { ActivityPanel } from "../../components/ActivityPanel";
import { OverviewPanel } from "../../components/OverviewPanel";
import { ProfilePanel } from "../../components/ProfilePanel";
import { Sidebar, type Tab } from "../../components/Sidebar";
import { api, clearToken, getToken } from "../../lib/api";
import type { Agent, AuditLog, Grant, User } from "../../lib/types";

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [tab, setTab] = useState<Tab>("overview");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [notices, setNotices] = useState(0);
  const [siteNotices, setSiteNotices] = useState(0);

  const refreshNotices = useCallback(async () => {
    try {
      const data = await api.get<{ count: number; sites: number }>("/me/notices");
      setNotices(data.count);
      setSiteNotices(data.sites);
    } catch {
      // The badge is a convenience; ignore failures.
    }
  }, []);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }
    api
      .get<{ user: User }>("/auth/me")
      .then((data) => setUser(data.user))
      .catch(() => {
        clearToken();
        router.replace("/login");
      })
      .finally(() => setCheckingSession(false));
  }, [router]);

  async function refreshAgents() {
    const data = await api.get<{ agents: Agent[] }>("/agents");
    setAgents(data.agents);
  }
  async function refreshGrants() {
    const data = await api.get<{ grants: Grant[] }>("/grants");
    setGrants(data.grants);
  }
  async function refreshAudit() {
    const data = await api.get<{ logs: AuditLog[] }>("/audit");
    setLogs(data.logs);
  }
  async function refreshAll() {
    await Promise.all([refreshAgents(), refreshGrants(), refreshAudit()]);
  }

  useEffect(() => {
    if (!user) return;
    refreshAll().finally(() => setLoading(false));
    refreshNotices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // A site waiting for the person to allow it should show up while they're here.
  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => {
      if (!document.hidden) refreshNotices();
    }, 10000);
    return () => clearInterval(timer);
  }, [user, refreshNotices]);

  // Connecting an agent finishes on the AI's own site, in another tab. Check
  // again as soon as the person comes back here, and every few seconds while
  // they're on Agents, so a new connection shows up without a reload.
  useEffect(() => {
    if (!user) return;
    const refresh = () => {
      if (!document.hidden) refreshAgents().catch(() => {});
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = tab === "agents" ? setInterval(refresh, 4000) : undefined;
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      if (timer) clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, tab]);

  function signOut() {
    clearToken();
    router.replace("/login");
  }

  async function signOutEverywhere() {
    try {
      await api.post("/auth/logout-everywhere");
    } finally {
      signOut();
    }
  }

  if (checkingSession || !user) return null;

  const TITLES: Record<Tab, string> = {
    overview: "Overview",
    profile: "Profile",
    agents: "Agents",
    audit: "Activity",
  };

  return (
    <div className="flex min-h-screen flex-col bg-navy-950 lg:flex-row">
      <Sidebar
        tab={tab}
        onTabChange={setTab}
        email={user.email}
        onSignOut={signOut}
        onSignOutEverywhere={signOutEverywhere}
        badges={{ profile: notices, audit: siteNotices }}
      />

      <div className="flex-1 overflow-y-auto">
        <header className="sticky top-0 z-10 hidden border-b border-white/10 bg-navy-950/80 px-8 py-4 backdrop-blur lg:block">
          <h2 className="text-sm font-medium text-slate-400">{TITLES[tab]}</h2>
        </header>

        <main className="w-full px-4 py-6 sm:px-8 sm:py-8">
          {loading ? (
            <DashboardSkeleton />
          ) : (
            <div key={tab} className="animate-fade-in">
              {tab === "overview" && <OverviewPanel user={user} agents={agents} grants={grants} logs={logs} />}
              {tab === "profile" && <ProfilePanel accountEmail={user.email} onNoticesChanged={refreshNotices} />}
              {tab === "agents" && <AgentsPanel agents={agents} grants={grants} onChange={refreshAll} />}
              {tab === "audit" && (
                <ActivityPanel logs={logs} pendingSites={siteNotices} onSitesChanged={refreshNotices} />
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="animate-pulse space-y-4">
      <div className="h-24 rounded-2xl bg-white/5" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="h-24 rounded-2xl bg-white/5" />
        <div className="h-24 rounded-2xl bg-white/5" />
        <div className="h-24 rounded-2xl bg-white/5" />
      </div>
      <div className="h-40 rounded-2xl bg-white/5" />
    </div>
  );
}
