import type { AuditLog } from "../lib/types";
import { Badge, Card, EmptyState } from "./ui";

// A table on wider screens; on phones each entry stacks into a short block
// so nothing scrolls sideways.
const GRID =
  "sm:grid sm:grid-cols-[minmax(9rem,1.2fr)_minmax(8rem,1.2fr)_6rem_minmax(5rem,1fr)_minmax(5rem,1fr)] sm:gap-4";

export function AuditPanel({ logs }: { logs: AuditLog[] }) {
  return (
    <div className="space-y-6">
      <p className="text-sm text-slate-400">
        Everything else your agents and you did: permissions, sharing and more.
      </p>
      <Card>
        {logs.length === 0 ? (
          <EmptyState>No activity recorded yet.</EmptyState>
        ) : (
          <div className="text-sm">
            <div
              className={`hidden pb-2 text-xs font-medium text-slate-500 ${GRID}`}
            >
              <span>When</span>
              <span>Action</span>
              <span>Result</span>
              <span>Reason</span>
              <span>Partner</span>
            </div>
            <ul className="divide-y divide-white/10">
              {logs.map((log) => (
                <li
                  key={log.id}
                  className={`py-3 sm:items-center sm:py-2 ${GRID}`}
                >
                  <div className="flex items-start justify-between gap-3 sm:contents">
                    <span className="order-2 text-xs text-slate-500 sm:order-none sm:text-sm">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                    <span className="order-1 break-words font-medium text-slate-100 sm:order-none">
                      {log.action}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 sm:contents">
                    <span>
                      <Badge
                        tone={log.result === "allowed" ? "success" : "danger"}
                      >
                        {log.result}
                      </Badge>
                    </span>
                    <span className="break-words text-slate-500">
                      {log.reason ?? "-"}
                    </span>
                    <span className="break-words text-slate-500">
                      {log.partner?.name ?? "-"}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </div>
  );
}
