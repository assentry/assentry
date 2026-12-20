"use client";

import { ArrowLeft, Bot, Check } from "lucide-react";
import { useState } from "react";
import { api } from "../lib/api";
import type { Agent, Grant, Platform } from "../lib/types";
import { useStandardFields } from "../lib/profileFields";
import { Badge, Button, Card, EmptyState, Input, Label, MultiSelect } from "./ui";

const PLATFORM_LABELS: Record<Platform, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  grok: "Grok",
  other: "Other",
};

function grantStatus(grant: Grant): { label: string; tone: "success" | "danger" | "warning" } {
  if (grant.revokedAt) return { label: "Revoked", tone: "danger" };
  if (new Date(grant.expiresAt) < new Date()) return { label: "Expired", tone: "warning" };
  return { label: "Active", tone: "success" };
}

/**
 * One agent: what it is, the permissions it holds, and (while it's
 * connected) where the person grants it new ones.
 */
/** Deletes a revoked agent after a second tap: "Delete agent", then "Delete for good?". */
export function DeleteAgentButton({ agent, onDeleted, label = "Delete agent" }: { agent: Agent; onDeleted: () => void; label?: string }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api.del(`/agents/${agent.id}`);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete it.");
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {confirming ? (
        <>
          <Button variant="danger" onClick={remove} disabled={busy}>
            {busy ? "Deleting…" : "Delete for good?"}
          </Button>
          <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
            Cancel
          </Button>
        </>
      ) : (
        <Button variant="danger" onClick={() => setConfirming(true)}>
          {label}
        </Button>
      )}
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </span>
  );
}

export function AgentDetail({
  agent,
  grants,
  onBack,
  onChange,
}: {
  agent: Agent;
  grants: Grant[];
  onBack: () => void;
  onChange: () => void;
}) {
  const active = !agent.revokedAt;
  const name = agent.label || PLATFORM_LABELS[agent.platform];
  const own = grants.filter((g) => g.agentId === agent.id);
  const standardFields = useStandardFields();
  const labelOf = (key: string) => standardFields?.find((f) => f.key === key)?.label ?? key;
  const [revoking, setRevoking] = useState(false);

  async function revokeAgent() {
    setRevoking(true);
    try {
      await api.post(`/agents/${agent.id}/revoke`);
      onChange();
    } finally {
      setRevoking(false);
    }
  }

  async function revokeGrant(id: string) {
    await api.post(`/grants/${id}/revoke`);
    onChange();
  }

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-[40px] items-center gap-1.5 text-sm text-slate-400 hover:text-white"
      >
        <ArrowLeft className="h-4 w-4" /> All agents
      </button>

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/10 text-neutral-300">
              <Bot className="h-5 w-5" strokeWidth={2} />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold text-white">{name}</h1>
              <p className="text-xs text-slate-500">
                {PLATFORM_LABELS[agent.platform]} · connected {new Date(agent.createdAt).toLocaleDateString()}
                {agent.revokedAt && ` · revoked ${new Date(agent.revokedAt).toLocaleDateString()}`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Badge tone={active ? "success" : "neutral"}>{active ? "Connected" : "Revoked"}</Badge>
            {active ? (
              <Button variant="danger" onClick={revokeAgent} disabled={revoking}>
                {revoking ? "Revoking…" : "Revoke agent"}
              </Button>
            ) : (
              <DeleteAgentButton
                agent={agent}
                onDeleted={() => {
                  onBack();
                  onChange();
                }}
              />
            )}
          </div>
        </div>
        {!active && (
          <p className="mt-4 text-sm text-slate-400">
            This agent is disconnected, so it can&apos;t be given new permissions. To use it again, connect it again from
            the agents list. Deleting it removes it and its past permissions for good; your activity history stays.
          </p>
        )}
      </Card>

      {active && <GrantForm agent={agent} grants={own} onGranted={onChange} />}

      <Card>
        <h2 className="mb-4 text-sm font-semibold text-white">Permissions</h2>
        {own.length === 0 ? (
          <EmptyState>{active ? "No permissions granted yet." : "It never had any permissions."}</EmptyState>
        ) : (
          <ul className="divide-y divide-white/10">
            {own.map((grant) => {
              const status = grantStatus(grant);
              return (
                <li key={grant.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="text-sm text-slate-100">{grant.consentedFields.map(labelOf).join(", ") || "No details"}</p>
                    <p className="text-xs text-slate-500">
                      {status.label === "Active" ? "Expires" : "Ended"} {new Date(grant.revokedAt ?? grant.expiresAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <Badge tone={status.tone}>{status.label}</Badge>
                    {status.label === "Active" && (
                      <Button variant="danger" onClick={() => revokeGrant(grant.id)}>
                        Revoke
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

function GrantForm({ agent, grants, onGranted }: { agent: Agent; grants: Grant[]; onGranted: () => void }) {
  const standardFields = useStandardFields();
  const fieldOptions = (standardFields ?? []).map((f) => ({ value: f.key, label: f.label }));
  const [fields, setFields] = useState<string[]>(["name", "email"]);
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An active permission for exactly these details already exists: granting
  // again would only add a duplicate.
  const sameDetails = (a: string[], b: string[]) => a.length === b.length && a.every((k) => b.includes(k));
  const alreadyGranted = grants.some(
    (g) => !g.revokedAt && new Date(g.expiresAt) > new Date() && sameDetails(g.consentedFields, fields)
  );

  async function grant(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setDone(false);
    setError(null);
    try {
      await api.post("/grants", { agentId: agent.id, consentedFields: fields, expiresInMinutes: Number(minutes) });
      setDone(true);
      onGranted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't grant that permission.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold text-white">Grant permission</h2>
      <p className="mb-4 text-sm text-slate-400">
        Let this agent act for you, with only the details you choose, for a limited time. Participating sites check this
        with Assentry. It isn&apos;t a password, and there&apos;s nothing to copy.
      </p>
      <form onSubmit={grant} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label>Details it may share</Label>
            <MultiSelect options={fieldOptions} selected={fields} onChange={setFields} />
          </div>
          <div>
            <Label htmlFor="grant-minutes">Expires in (minutes)</Label>
            <Input
              id="grant-minutes"
              type="number"
              min={1}
              value={minutes}
              onChange={(e) => setMinutes(Number(e.target.value))}
            />
          </div>
        </div>
        <Button type="submit" disabled={busy || alreadyGranted}>
          {alreadyGranted ? (
            <>
              <Check className="h-3.5 w-3.5" /> Granted
            </>
          ) : busy ? (
            "Granting…"
          ) : (
            "Grant permission"
          )}
        </Button>
        {alreadyGranted && !done && (
          <p className="text-xs text-slate-500">
            It already has an active permission for these details. Choose different details to grant another, or revoke it
            below.
          </p>
        )}
        {error && <p className="text-sm text-rose-300">{error}</p>}
      </form>
      {done && (
        <p className="mt-4 rounded-lg border border-white/20 bg-white/5 p-4 text-sm text-neutral-200">
          Granted. Your agent can now sign in to participating sites for you. Each site only gets the details it asks for
          and you allowed here, and you can see and end every sign-in under Sign-ins.
        </p>
      )}
    </Card>
  );
}
