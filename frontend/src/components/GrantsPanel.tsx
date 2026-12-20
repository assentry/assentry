"use client";

import { Check, ChevronDown, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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

function agentName(agent: Agent): string {
  return agent.label || PLATFORM_LABELS[agent.platform];
}

// A dropdown of the person's connected agents. Each one has a delete icon:
// deleting disconnects the agent and ends every authorisation it holds, at once.
function AgentSelect({
  agents,
  value,
  onSelect,
  onDeleted,
}: {
  agents: Agent[];
  value: string;
  onSelect: (id: string) => void;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const selected = agents.find((a) => a.id === value);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setConfirmId(null);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  async function remove(id: string) {
    setDeletingId(id);
    setError(null);
    try {
      await api.post(`/agents/${id}/revoke`);
      setConfirmId(null);
      onDeleted();
    } catch {
      setError("Couldn't delete that agent. Please try again.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-lg border border-white/15 bg-navy-900 px-3 py-2 text-left text-sm text-slate-100 focus:border-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-400"
      >
        <span className="truncate">{selected ? agentName(selected) : "Choose an agent"}</span>
        <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-slate-500" />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute z-20 mt-1 w-full rounded-lg border border-white/10 bg-navy-900 p-1.5 shadow-xl shadow-black/40"
        >
          {agents.map((agent) =>
            confirmId === agent.id ? (
              <div key={agent.id} className="rounded-md bg-rose-500/10 px-2.5 py-2">
                <p className="text-xs text-rose-200">
                  Delete {agentName(agent)}? It&apos;s disconnected and all its authorisations end now.
                </p>
                <div className="mt-2 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => remove(agent.id)}
                    disabled={deletingId === agent.id}
                    className="rounded-md border border-rose-400/30 bg-rose-500/20 px-2 py-1 text-xs font-medium text-rose-200 hover:bg-rose-500/30 disabled:opacity-50"
                  >
                    {deletingId === agent.id ? "Deleting…" : "Delete"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmId(null)}
                    className="rounded-md bg-white/5 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div key={agent.id} className="flex items-center gap-1 rounded-md hover:bg-white/5">
                <button
                  type="button"
                  role="option"
                  aria-selected={agent.id === value}
                  onClick={() => {
                    onSelect(agent.id);
                    setOpen(false);
                  }}
                  className="flex min-w-0 flex-1 items-center justify-between px-2.5 py-1.5 text-left text-sm"
                >
                  <span className="truncate text-slate-300">{agentName(agent)}</span>
                  {agent.id === value && <Check className="h-4 w-4 shrink-0 text-neutral-300" />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setConfirmId(agent.id);
                  }}
                  aria-label={`Delete ${agentName(agent)}`}
                  title="Delete agent"
                  className="mr-1 shrink-0 rounded-md p-1.5 text-slate-500 hover:bg-rose-500/10 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ),
          )}
          {error && <p className="px-2.5 pt-1.5 text-xs text-rose-300">{error}</p>}
        </div>
      )}
    </div>
  );
}

function grantStatus(grant: Grant): { label: string; tone: "success" | "danger" | "warning" } {
  if (grant.revokedAt) return { label: "Revoked", tone: "danger" };
  if (new Date(grant.expiresAt) < new Date()) return { label: "Expired", tone: "warning" };
  return { label: "Active", tone: "success" };
}

export function GrantsPanel({
  agents,
  grants,
  onChange,
}: {
  agents: Agent[];
  grants: Grant[];
  onChange: () => void;
}) {
  const activeAgents = agents.filter((a) => !a.revokedAt);
  const standardFields = useStandardFields();
  const fieldOptions = (standardFields ?? []).map((f) => ({ value: f.key, label: f.label }));
  const [chosenAgentId, setAgentId] = useState(activeAgents[0]?.id ?? "");
  // If the chosen agent was deleted, fall back to the first one still connected.
  const agentId = activeAgents.some((a) => a.id === chosenAgentId) ? chosenAgentId : (activeAgents[0]?.id ?? "");
  const [fields, setFields] = useState<string[]>(["name", "email"]);
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [authorised, setAuthorised] = useState(false);

  async function authorise(e: React.FormEvent) {
    e.preventDefault();
    if (!agentId) return;
    setBusy(true);
    setAuthorised(false);
    try {
      await api.post("/grants", {
        agentId,
        consentedFields: fields,
        expiresInMinutes: Number(minutes),
      });
      setAuthorised(true);
      onChange();
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    await api.post(`/grants/${id}/revoke`);
    onChange();
  }

  return (
    <div className="space-y-6">
      <Card>
        <h2 className="mb-1 text-sm font-semibold text-white">Authorise an agent</h2>
        <p className="mb-4 text-sm text-slate-400">
          Authorise an agent to act on your behalf, with only the details you choose, for a bounded time. This is
          the permission participating sites check with Assentry. It isn&apos;t a password, and there&apos;s nothing to copy.
        </p>

        {activeAgents.length === 0 ? (
          <EmptyState>Connect an agent above before authorising it.</EmptyState>
        ) : (
          <form onSubmit={authorise} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Agent</Label>
                <AgentSelect agents={activeAgents} value={agentId} onSelect={setAgentId} onDeleted={onChange} />
              </div>
              <div>
                <Label>Details it may share</Label>
                <MultiSelect options={fieldOptions} selected={fields} onChange={setFields} />
              </div>
              <div>
                <Label>Expires in (minutes)</Label>
                <Input
                  type="number"
                  min={1}
                  value={minutes}
                  onChange={(e) => setMinutes(Number(e.target.value))}
                />
              </div>
            </div>
            <Button type="submit" disabled={busy}>
              Authorise
            </Button>
          </form>
        )}

        {authorised && (
          <p className="mt-4 rounded-lg border border-white/20 bg-white/5 p-4 text-sm text-neutral-200">
            Authorised. Your agent can now sign in to participating sites for you. Each site only gets the details it
            asks for and you allowed here, and you can see and end every sign-in under Sign-ins.
          </p>
        )}
      </Card>

      <Card>
        <h2 className="mb-4 text-sm font-semibold text-white">Authorisations</h2>
        {grants.length === 0 ? (
          <EmptyState>No authorisations issued yet.</EmptyState>
        ) : (
          <ul className="divide-y divide-white/10">
            {grants.map((grant) => {
              const status = grantStatus(grant);
              const agent = agents.find((a) => a.id === grant.agentId);
              const name = agent ? agentName(agent) : PLATFORM_LABELS.other;
              return (
                <li key={grant.id} className="flex items-center justify-between py-3 gap-4">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-100">{name}</p>
                    <p className="text-xs text-slate-500">
                      Expires {new Date(grant.expiresAt).toLocaleString()} ·{" "}
                      {grant.consentedFields.join(", ") || "no data fields"}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <Badge tone={status.tone}>{status.label}</Badge>
                    {status.label === "Active" && (
                      <Button variant="danger" onClick={() => revoke(grant.id)}>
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
