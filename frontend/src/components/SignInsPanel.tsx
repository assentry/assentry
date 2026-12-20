"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { Badge, Button, Card, EmptyState } from "./ui";

interface SignIn {
  id: string;
  site: { name: string; domain: string | null };
  agent: { id: string; label: string | null; platform: string };
  signedInAt: string;
  endedAt: string | null;
  active: boolean;
}

interface SiteRow {
  id: string;
  site: { name: string; domain: string | null };
  agent: { id: string; label: string | null; platform: string } | null;
  asksFor: { label: string; required: boolean }[];
  requestedAt: string;
  allowedAt: string | null;
}

interface Group {
  key: string;
  site: { name: string; domain: string | null };
  allowed: SiteRow | null;
  signIns: SignIn[];
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function SignInsPanel({ onSitesChanged }: { onSitesChanged?: () => void }) {
  const [signIns, setSignIns] = useState<SignIn[] | null>(null);
  const [sites, setSites] = useState<{
    pending: SiteRow[];
    allowed: SiteRow[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ending, setEnding] = useState<string | null>(null);
  const [busySite, setBusySite] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [data, siteData] = await Promise.all([
        api.get<{ signIns: SignIn[] }>("/me/sign-ins"),
        api.get<{ pending: SiteRow[]; allowed: SiteRow[] }>("/me/sites"),
      ]);
      setSignIns(data.signIns);
      setSites(siteData);
    } catch {
      setError("Couldn't load your sign-ins.");
    }
  }, []);

  // A site waiting on the person should show up without a reload.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) load();
    }, 5000);
    return () => clearInterval(timer);
  }, [load]);

  async function decide(id: string, action: "allow" | "decline" | "remove") {
    setBusySite(id);
    try {
      await api.post(`/me/sites/${id}/${action}`);
      await load();
      onSitesChanged?.();
    } finally {
      setBusySite(null);
    }
  }

  useEffect(() => {
    load();
  }, [load]);

  async function end(id: string) {
    setEnding(id);
    try {
      await api.post(`/me/sign-ins/${id}/end`);
      await load();
    } finally {
      setEnding(null);
    }
  }

  // One entry per site: the site you allowed, with the sign-ins made to it.
  const groups = useMemo(() => {
    const keyOf = (site: { name: string; domain: string | null }) => site.domain ?? site.name;
    const map = new Map<string, Group>();
    for (const a of sites?.allowed ?? [])
      map.set(keyOf(a.site), {
        key: keyOf(a.site),
        site: a.site,
        allowed: a,
        signIns: [],
      });
    for (const si of signIns ?? []) {
      const k = keyOf(si.site);
      if (!map.has(k)) map.set(k, { key: k, site: si.site, allowed: null, signIns: [] });
      map.get(k)!.signIns.push(si);
    }
    const latest = (g: Group) =>
      Math.max(
        g.allowed?.allowedAt ? new Date(g.allowed.allowedAt).getTime() : 0,
        ...g.signIns.map((si) => new Date(si.signedInAt).getTime()),
      );
    return [...map.values()].sort((a, b) => latest(b) - latest(a));
  }, [sites, signIns]);

  return (
    <div className="space-y-6">
      <p className="text-sm text-slate-400">
        The sites your agents use for you, and every time they signed in. End a sign-in you don&apos;t recognise and the
        site signs the agent out on its next page. Remove a site to sign your agents out of it and stop it getting your
        details; you&apos;re asked again if an agent goes back.
      </p>
      {sites && sites.pending.length > 0 && (
        <Card>
          <h2 className="text-base font-semibold text-white">Waiting for you</h2>
          <p className="mt-1 text-sm text-slate-400">
            The first time your agent signs in to a site, you decide whether that site is allowed. Only allow sites you
            meant your agent to use.
          </p>
          <ul className="mt-3 divide-y divide-white/10">
            {sites.pending.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-medium text-white">
                    {p.agent ? p.agent.label || p.agent.platform : "Your agent"} wants to sign in to {p.site.name}
                  </p>
                  <p className="text-xs text-slate-400">
                    {p.site.domain} · {ago(p.requestedAt)}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    {p.asksFor.length
                      ? `It asks for: ${p.asksFor.map((f) => f.label + (f.required ? " (required)" : "")).join(", ")}. It only gets what you allow.`
                      : "It doesn't ask for any of your details."}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="secondary" onClick={() => decide(p.id, "decline")} disabled={busySite === p.id}>
                    Decline
                  </Button>
                  <Button variant="success" onClick={() => decide(p.id, "allow")} disabled={busySite === p.id}>
                    Allow
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <h2 className="mb-4 text-base font-semibold text-white">Sites you&apos;ve allowed</h2>
        {error ? (
          <p className="text-sm text-rose-300">{error}</p>
        ) : signIns === null || sites === null ? (
          <div className="h-24 animate-pulse rounded-xl bg-white/5" />
        ) : groups.length === 0 ? (
          <EmptyState>No sites yet. When you allow a site your agent wants to sign in to, it shows up here.</EmptyState>
        ) : (
          <ul className="divide-y divide-white/10">
            {groups.map((g) => (
              <li key={g.key} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-white">{g.site.name}</p>
                    <p className="text-xs text-slate-400">
                      {g.site.domain}
                      {g.allowed?.allowedAt
                        ? ` · allowed on ${when(g.allowed.allowedAt)}`
                        : g.allowed
                          ? ""
                          : " · removed, you'll be asked again"}
                    </p>
                  </div>
                  {g.allowed && (
                    <Button
                      variant="danger"
                      onClick={() => decide(g.allowed!.id, "remove")}
                      disabled={busySite === g.allowed.id}
                    >
                      {busySite === g.allowed.id ? "Removing…" : "Remove site"}
                    </Button>
                  )}
                </div>
                {g.signIns.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">No sign-ins yet.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {g.signIns.map((si) => (
                      <li
                        key={si.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-3 py-2"
                      >
                        <div className="min-w-0 text-sm">
                          <span className="text-slate-200">Signed in on {when(si.signedInAt)}</span>
                          <span className="text-xs text-slate-500">
                            {" "}
                            · {si.agent.label || si.agent.platform}
                            {si.endedAt && ` · ended ${when(si.endedAt)}`}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge tone={si.active ? "success" : "neutral"}>{si.active ? "Active" : "Ended"}</Badge>
                          {si.active && (
                            <Button variant="danger" onClick={() => end(si.id)} disabled={ending === si.id}>
                              {ending === si.id ? "Ending…" : "End"}
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
