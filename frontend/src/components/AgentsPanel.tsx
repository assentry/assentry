"use client";

import { Bot, Check, ChevronRight, Copy, ExternalLink } from "lucide-react";
import { useMemo, useState } from "react";
import { api, API_BASE_URL } from "../lib/api";
import type { Agent, Grant, Platform } from "../lib/types";
import { AgentDetail, DeleteAgentButton } from "./AgentDetail";
import { Badge, Button, Card, EmptyState } from "./ui";

const PLATFORM_LABELS: Record<Platform, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  grok: "Grok",
  other: "Other",
};

const PLATFORM_COLORS: Record<Platform, string> = {
  claude: "bg-white/10 text-neutral-300",
  chatgpt: "bg-white/10 text-neutral-300",
  grok: "bg-white/5 text-slate-300",
  other: "bg-white/10 text-neutral-300",
};

// The address a person's AI connects to, not a secret. The frontend is now
// its own deployment (a different origin from the Assentry backend), so the
// backend's address always has to be configured explicitly via
// NEXT_PUBLIC_API_BASE_URL rather than inferred from window.location.
const MCP_URL = `${API_BASE_URL}/mcp`;

type ConnectProvider = "claude" | "chatgpt" | "grok" | "other";

const CONNECT_PROVIDERS: Record<
  ConnectProvider,
  { label: string; connectUrl?: (mcpUrl: string) => string; settingsUrl?: string }
> = {
  claude: {
    label: "Claude",
    // Verified, documented deep link (Anthropic): pre-fills the "Add custom
    // connector" dialog with the name and URL already entered, the person
    // only has to review and click Add.
    connectUrl: (mcpUrl) =>
      `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Assentry&connectorUrl=${encodeURIComponent(mcpUrl)}`,
  },
  chatgpt: {
    // No public deep-link/prefill exists for ChatGPT's custom connectors
    // today, only a manual Settings > Connectors > Create flow. We still
    // remove the error-prone part (retyping the URL) with a copy button.
    label: "ChatGPT",
    settingsUrl: "https://chatgpt.com/",
  },
  grok: {
    // Same story as ChatGPT: grok.com/connectors only supports manual paste.
    label: "Grok",
    settingsUrl: "https://grok.com/connectors",
  },
  other: {
    label: "Another AI",
  },
};

export function AgentsPanel({ agents, grants, onChange }: { agents: Agent[]; grants: Grant[]; onChange: () => void }) {
  const [copied, setCopied] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  // Each AI can be connected once ("Other" covers many AIs, so it's never taken).
  const connected = useMemo(
    () => new Set(agents.filter((a) => !a.revokedAt && a.platform !== "other").map((a) => a.platform as string)),
    [agents]
  );
  const providers = Object.keys(CONNECT_PROVIDERS) as ConnectProvider[];
  const [chosen, setProvider] = useState<ConnectProvider | null>(null);
  const provider = chosen ?? providers.find((p) => !connected.has(p)) ?? "other";
  const config = CONNECT_PROVIDERS[provider];
  const taken = connected.has(provider);

  function copyUrl() {
    navigator.clipboard.writeText(MCP_URL);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function revoke(id: string) {
    await api.post(`/agents/${id}/revoke`);
    onChange();
  }

  function permissionCount(agentId: string): string {
    const n = grants.filter((g) => g.agentId === agentId && !g.revokedAt && new Date(g.expiresAt) > new Date()).length;
    return n === 0 ? "no permissions" : n === 1 ? "1 permission" : `${n} permissions`;
  }

  const open = agents.find((a) => a.id === openId);
  if (open) return <AgentDetail agent={open} grants={grants} onBack={() => setOpenId(null)} onChange={onChange} />;

  return (
    <div className="space-y-6">
      <Card>
        <h2 className="mb-1 text-sm font-semibold text-white">Connect an agent</h2>
        <p className="mb-4 text-sm text-slate-400">
          {taken
            ? `${config.label} is already connected. Each AI can be connected once; to connect it again, revoke it below first.`
            : config.connectUrl
              ? "Choose your AI, then click connect. It opens with everything already filled in. Just review and confirm."
              : "Choose your AI. This platform doesn't yet support one-click setup, so we'll copy the address for you to paste in."}
        </p>

        <div role="radiogroup" aria-label="Your AI" className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {providers.map((key) => {
            const isTaken = connected.has(key);
            const isChosen = key === provider;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={isChosen}
                onClick={() => setProvider(key)}
                className={`min-h-[3.25rem] rounded-lg border px-3 py-2 text-left transition-colors ${
                  isChosen ? "border-white/40 bg-white/10" : "border-white/10 bg-white/[0.03] hover:bg-white/5"
                } ${isTaken ? "opacity-50" : ""}`}
              >
                <span className={`block text-sm font-medium ${isTaken ? "text-slate-500" : "text-slate-100"}`}>
                  {CONNECT_PROVIDERS[key].label}
                </span>
                {isTaken && <span className="block text-xs text-slate-500">Already connected</span>}
              </button>
            );
          })}
        </div>

        {taken ? (
          <Button type="button" className="w-full" disabled>
            <Check className="h-3.5 w-3.5" /> Already connected
          </Button>
        ) : config.connectUrl ? (
          <Button
            type="button"
            className="w-full"
            onClick={() => window.open(config.connectUrl!(MCP_URL), "_blank", "noopener,noreferrer")}
          >
            Connect with {config.label} <ExternalLink className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded bg-white/5 px-2 py-1.5 text-xs text-slate-300">
                {MCP_URL}
              </code>
              <Button variant="secondary" onClick={copyUrl} type="button">
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            {config.settingsUrl && (
              <a
                href={config.settingsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-neutral-300 hover:text-neutral-200"
              >
                Open {config.label} connector settings <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        )}
      </Card>

      <Card>
        <h2 className="mb-1 text-sm font-semibold text-white">Your agents</h2>
        <p className="mb-3 text-sm text-slate-400">Open an agent to grant it permissions, see what it holds, or revoke it. Revoked agents can be deleted.</p>
        {agents.length === 0 ? (
          <EmptyState>No agents connected yet.</EmptyState>
        ) : (
          <ul className="-mx-2 divide-y divide-white/10">
            {agents.map((agent) => (
              <li key={agent.id} className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setOpenId(agent.id)}
                  className="flex min-h-[3.5rem] min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3 text-left hover:bg-white/5"
                >
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${PLATFORM_COLORS[agent.platform]} ${agent.revokedAt ? "opacity-50" : ""}`}
                  >
                    <Bot className="h-4 w-4" strokeWidth={2} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className={`truncate text-sm font-medium ${agent.revokedAt ? "text-slate-400" : "text-slate-100"}`}>
                      {agent.label || PLATFORM_LABELS[agent.platform]}
                    </p>
                    <p className="text-xs text-slate-500">
                      {PLATFORM_LABELS[agent.platform]}
                      {agent.revokedAt ? " · revoked" : ` · ${permissionCount(agent.id)}`}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
                </button>
                <div className="hidden shrink-0 items-center gap-3 pr-2 sm:flex">
                  <Badge tone={agent.revokedAt ? "neutral" : "success"}>
                    {agent.revokedAt ? "Revoked" : "Active"}
                  </Badge>
                  {agent.revokedAt ? (
                    <DeleteAgentButton agent={agent} onDeleted={onChange} label="Delete" />
                  ) : (
                    <Button variant="danger" onClick={() => revoke(agent.id)}>
                      Revoke
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
