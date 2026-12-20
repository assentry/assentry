"use client";

import { getCountries, getCountryCallingCode, isSupportedCountry, parsePhoneNumberFromString, type CountryCode, type PhoneNumber } from "libphonenumber-js";
import { Bot, ChevronDown, Download, FileUp, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, API_BASE_URL, getToken } from "../lib/api";
import {
  countryList,
  FIELD_TYPES,
  TYPE_LABELS,
  type AddressValue,
  type FieldDescription,
  type FieldType,
  type FileValue,
} from "../lib/profileFields";
import { Badge, Button, Card, Input, Label, Select } from "./ui";

interface Entry {
  value: unknown;
  source: "person" | "agent";
  status: "confirmed" | "suggested";
  updatedAt: string;
}

interface Site {
  id: string;
  name: string;
  domain: string | null;
}

interface RequestNotice {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  site: Site;
  action: "fill" | "share" | "approve";
}

interface ProfileData {
  standard: FieldDescription[];
  custom: FieldDescription[];
  siteDetails: (FieldDescription & { site: Site; required: boolean })[];
  requests: RequestNotice[];
  values: Record<string, Entry>;
  settings: { agentAutoFill: boolean };
  emailVerification: { email: string; verified: boolean } | null;
}

const enc = encodeURIComponent;

export function ProfilePanel({ accountEmail, onNoticesChanged }: { accountEmail: string; onNoticesChanged?: () => void }) {
  const [data, setData] = useState<ProfileData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.get<ProfileData>("/me/profile"));
      onNoticesChanged?.();
    } catch {
      setError("Couldn't load your profile.");
    }
  }, [onNoticesChanged]);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <p className="text-sm text-rose-300">{error}</p>;
  if (!data) return <div className="h-64 animate-pulse rounded-2xl bg-white/5" />;

  const suggestions = Object.entries(data.values).filter(([, e]) => e.status === "suggested");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-white">Your profile</h1>
        <p className="mt-1 text-sm text-slate-400">
          Fill in only what you want. Websites never see any of this unless you allow it, and then only the details they
          asked for.
        </p>
      </div>

      {(data.requests.length > 0 || suggestions.length > 0) && (
        <Card className="border-white/30">
          <h2 className="mb-1 text-sm font-semibold uppercase tracking-wider text-slate-300">Needs your attention</h2>
          <p className="mb-4 text-sm text-slate-400">
            Sites your agent signed in to asked for these, and your agent may have suggested some answers.
          </p>
          <ul className="space-y-3">
            {suggestions.map(([key]) => (
              <li key={key} className="text-sm text-slate-200">
                <Bot className="mr-1.5 inline h-4 w-4" />
                Your agent suggested a value for <b>{labelFor(data, key)}</b>. Check it below, set it to Approved and save.
              </li>
            ))}
            {data.requests.map((r) => (
              <RequestRow key={r.id} request={r} onChanged={load} />
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <h2 className="mb-1 text-sm font-semibold uppercase tracking-wider text-slate-300">Your data</h2>
        <p className="mb-4 text-sm text-slate-400">
          This is the data sites can ask for. Declare what you&apos;re happy to share, and update or delete it any time. A
          site only receives the data it asked for, and only if you allow it.
        </p>
        <DataTable
          rows={data.standard.map((f) => ({ field: f, displayKey: f.key }))}
          values={data.values}
          accountEmail={accountEmail}
          emailVerification={data.emailVerification}
          onChanged={load}
        />
      </Card>

      {data.siteDetails.length > 0 && (
        <Card>
          <h2 className="mb-1 text-sm font-semibold uppercase tracking-wider text-slate-300">Requested by sites</h2>
          <p className="mb-4 text-sm text-slate-400">
            Data a site asked for that isn&apos;t in the list above. Each is only ever shared with the site that asked.
          </p>
          <DataTable
            rows={data.siteDetails.map((f) => ({
              field: f,
              displayKey: f.key.split(":").slice(2).join(":"),
              site: f.site,
              required: f.required,
            }))}
            values={data.values}
            onChanged={load}
          />
        </Card>
      )}

      <Card>
        <h2 className="mb-1 text-sm font-semibold uppercase tracking-wider text-slate-300">Your own data</h2>
        <p className="mb-4 text-sm text-slate-400">Anything else about you. These are for you; sites don&apos;t receive them.</p>
        <DataTable
          rows={data.custom.map((f) => ({ field: f, displayKey: f.key.replace(/^my:/, ""), removable: true }))}
          values={data.values}
          onChanged={load}
          removableColumn
        />
        <AddDetail onAdded={load} />
      </Card>

      <Card>
        <label className="flex items-start gap-3 text-sm text-slate-300">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-white"
            checked={data.settings.agentAutoFill}
            onChange={async (e) => {
              await api.put("/me/settings", { agentAutoFill: e.target.checked });
              await load();
            }}
          />
          <span>
            <b className="text-white">Let my agent fill in missing details without asking</b>
            <span className="block text-slate-400">
              When a site asks for something you haven&apos;t filled in, your agent can supply it if it knows. Off: its
              answers wait here for you to confirm.
            </span>
          </span>
        </label>
      </Card>
    </div>
  );
}

function labelFor(data: ProfileData, key: string): string {
  return (
    [...data.standard, ...data.custom, ...data.siteDetails].find((f) => f.key === key)?.label ?? key
  );
}

function RequestRow({ request, onChanged }: { request: RequestNotice; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  async function act(path: string, body?: unknown) {
    setBusy(true);
    try {
      await api.post(path, body);
      await onChanged();
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-white/5 px-3 py-2 text-sm">
      <span className="text-slate-200">
        <b className="text-white">{request.site.name}</b> asks for your <b className="text-white">{request.label}</b>
        {request.required && (
          <span className="ml-2 align-middle">
            <Badge tone="warning">required</Badge>
          </span>
        )}
        <span className="block text-xs text-slate-400">
          {request.action === "share"
            ? "You've filled this in, but your permission doesn't include it. Share it with this site?"
            : request.action === "approve"
              ? "You've filled this in but marked it Not approved, so no site gets it. Approve it to share it with sites that ask?"
              : "Fill it in below and set it to Approved to share it with this site."}
        </span>
      </span>
      <span className="flex gap-2">
        {request.action === "approve" && (
          <Button onClick={() => act(`/me/profile/values/${enc(request.key)}/approval`, { approved: true })} disabled={busy}>
            Approve
          </Button>
        )}
        {request.action === "share" && (
          <Button onClick={() => act(`/me/requests/${request.id}/share`)} disabled={busy}>
            Share with {request.site.name}
          </Button>
        )}
        <Button variant="ghost" onClick={() => act(`/me/requests/${request.id}/dismiss`)} disabled={busy}>
          Dismiss
        </Button>
      </span>
    </li>
  );
}

// ---- One detail ----

const VERIFY_ERRORS: Record<string, string> = {
  wrong_code: "That code isn't right. Check the email and try again.",
  code_expired: "That code has expired. Send a new one.",
  too_many_attempts: "Too many wrong tries. Send a new code.",
  too_many_requests: "Too many codes sent. Try again in an hour.",
  email_changed: "Your email changed since that code was sent. Send a new one.",
  no_pending_code: "Send a code first.",
};

/** Proving the email shared with sites is the person's own: sites never receive it until then. */
function EmailVerifier({ status, onChanged }: { status: { email: string; verified: boolean }; onChanged: () => Promise<void> }) {
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setSent(false);
    setCode("");
    setMessage(null);
  }, [status.email]);

  if (status.verified) return <Badge tone="success">Verified</Badge>;

  async function run(fn: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      if (done) setMessage({ ok: true, text: done });
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      setMessage({ ok: false, text: VERIFY_ERRORS[key] ?? "Something went wrong. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg bg-white/5 p-3 text-sm">
      <p className="text-slate-300">
        <Badge tone="warning">Not verified</Badge>{" "}
        <span className="text-slate-400">Sites won&apos;t receive this email until you confirm it&apos;s yours.</span>
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await api.post("/me/email-verification/start");
              setSent(true);
            }, `We sent a 6-digit code to ${status.email}.`)
          }
        >
          {sent ? "Send a new code" : "Send code"}
        </Button>
        {sent && (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await api.post("/me/email-verification/confirm", { code });
                await onChanged();
              });
            }}
          >
            <Input
              aria-label="Verification code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              className="w-28"
            />
            <Button type="submit" disabled={busy || code.length !== 6}>
              Verify
            </Button>
          </form>
        )}
      </div>
      {message && <p className={`mt-2 ${message.ok ? "text-slate-300" : "text-rose-300"}`}>{message.text}</p>}
    </div>
  );
}

// ---- The data form ----
// Laid out exactly like the developer's "Required data" table, but here the
// person declares a value for each row and approves (or not) sharing it.

interface TableRow {
  field: FieldDescription;
  displayKey: string;
  site?: Site;
  required?: boolean;
  removable?: boolean;
}

/** Unsaved changes to one row: a new value (undefined = delete it) and/or approval. */
interface RowEdit {
  value?: unknown;
  valueEdited?: boolean;
  approved?: boolean;
}

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (typeof v === "object" && !Array.isArray(v)) return Object.values(v as object).every((x) => x === undefined || x === "");
  return false;
}

const same = (a: unknown, b: unknown) => JSON.stringify(isEmpty(a) ? null : a) === JSON.stringify(isEmpty(b) ? null : b);

function DataTable({
  rows,
  values,
  accountEmail,
  emailVerification,
  onChanged,
  removableColumn = false,
}: {
  rows: TableRow[];
  values: Record<string, Entry>;
  accountEmail?: string;
  emailVerification?: { email: string; verified: boolean } | null;
  onChanged: () => Promise<void>;
  removableColumn?: boolean;
}) {
  const [edits, setEdits] = useState<Record<string, RowEdit>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const cols = removableColumn ? 4 : 3;

  const edit = (key: string, patch: RowEdit) => {
    setNote(null);
    setEdits((e) => ({ ...e, [key]: { ...e[key], ...patch } }));
  };

  function current(row: TableRow) {
    const key = row.field.key;
    const entry = values[key];
    const e = edits[key] ?? {};
    const value = e.valueEdited ? e.value : entry?.value;
    // New data starts Not approved: nothing is shared until the person approves it.
    const savedApproved = entry ? entry.status === "confirmed" : false;
    const approved = e.approved ?? savedApproved;
    return { entry, value, approved, savedApproved };
  }

  type Op = { key: string; run: () => Promise<unknown> };
  const ops: Op[] = rows.flatMap((row): Op[] => {
    const key = row.field.key;
    if (row.field.type === "file") {
      const { entry, approved, savedApproved } = current(row);
      return entry && approved !== savedApproved
        ? [{ key, run: () => api.post(`/me/profile/values/${enc(key)}/approval`, { approved }) }]
        : [];
    }
    const { entry, value, approved, savedApproved } = current(row);
    const valueChanged = !same(value, entry?.value);
    if (valueChanged && isEmpty(value)) {
      return entry ? [{ key, run: () => api.del(`/me/profile/values/${enc(key)}`) }] : [];
    }
    if (valueChanged) return [{ key, run: () => api.put(`/me/profile/values/${enc(key)}`, { value, approved }) }];
    if (entry && approved !== savedApproved) {
      return [{ key, run: () => api.post(`/me/profile/values/${enc(key)}/approval`, { approved }) }];
    }
    return [];
  });

  async function save() {
    setBusy(true);
    setNote(null);
    const failed: Record<string, string> = {};
    for (const op of ops) {
      try {
        await op.run();
      } catch (err) {
        failed[op.key] = err instanceof Error ? err.message : "Couldn't save.";
      }
    }
    // Keep only the rows that failed, so they can be fixed and saved again.
    setEdits((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k in failed)));
    setErrors(failed);
    const n = Object.keys(failed).length;
    setNote(n ? { ok: false, text: `${n} couldn't be saved. See the rows marked in red.` } : { ok: true, text: "Saved" });
    await onChanged();
    setBusy(false);
  }

  return (
    <div>
      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full min-w-[36rem] text-left text-sm">
          <thead className="bg-white/5 text-xs uppercase tracking-wider text-slate-400">
            <tr>
              <th className="px-3 py-2.5 font-medium">Data</th>
              <th className="w-[50%] px-3 py-2.5 font-medium">Your data</th>
              <th className="px-3 py-2.5 text-right font-medium">Sharing</th>
              {removableColumn && (
                <th className="w-12 px-3 py-2.5">
                  <span className="sr-only">Remove</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {rows.length === 0 && (
              <tr>
                <td colSpan={cols} className="px-3 py-4 text-center text-xs text-slate-500">
                  None yet.
                </td>
              </tr>
            )}
            {rows.map((row) => {
              const { field } = row;
              const { entry, value, approved } = current(row);
              const declared = !isEmpty(value) || (field.type === "file" && !!entry);
              const suggested = entry?.status === "suggested";
              const id = `field-${field.key.replace(/[^a-z0-9]/gi, "-")}`;
              const isEmail = field.key === "email";
              return (
                <tr key={field.key} className={`align-top ${declared ? "bg-white/[0.03]" : ""}`}>
                  <td className="px-3 py-2.5">
                    <label htmlFor={id} className={declared ? "text-white" : "text-slate-300"}>
                      {field.label}
                    </label>
                    {row.site && (
                      <span className="mt-0.5 block text-xs text-slate-500">
                        {row.site.name}
                        {row.required ? " · required" : ""}
                      </span>
                    )}
                    {suggested && (
                      <span className="mt-0.5 flex items-center gap-1 text-xs text-neutral-200">
                        <Bot className="h-3 w-3" /> Suggested by your agent
                      </span>
                    )}
                    {entry?.source === "agent" && !suggested && (
                      <span className="mt-0.5 block text-xs text-slate-500">from your agent</span>
                    )}
                    {isEmail && entry && emailVerification && (
                      <span className="mt-1 block">
                        <Badge tone={emailVerification.verified ? "success" : "warning"}>
                          {emailVerification.verified ? "Verified" : "Not verified"}
                        </Badge>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {field.type === "file" ? (
                      <FileCell field={field} value={entry?.value as FileValue | undefined} onChanged={onChanged} />
                    ) : (
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <ValueInput
                            id={id}
                            field={field}
                            value={value}
                            placeholder={isEmail ? accountEmail : undefined}
                            onChange={(v) => edit(field.key, { value: v, valueEdited: true })}
                          />
                        </div>
                        {declared && (
                          <button
                            type="button"
                            onClick={() => edit(field.key, { value: undefined, valueEdited: true })}
                            aria-label={`Delete ${field.label}`}
                            title="Delete"
                            className="mt-2 shrink-0 text-slate-500 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                    {errors[field.key] && <p className="mt-1 text-xs text-rose-300">{errors[field.key]}</p>}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <ApprovalToggle value={approved} onChange={(v) => edit(field.key, { approved: v })} />
                  </td>
                  {removableColumn && (
                    <td className="px-3 py-2.5 text-right">
                      {row.removable && (
                        <button
                          type="button"
                          className="mt-1 text-xs text-slate-500 hover:text-rose-300"
                          onClick={async () => {
                            await api.del(`/me/fields/${enc(field.key)}`);
                            await onChanged();
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {rows.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button type="button" variant="success" onClick={save} disabled={busy || ops.length === 0}>
            {busy ? "Saving…" : "Save your data"}
          </Button>
          {ops.length > 0 && !busy && (
            <button type="button" onClick={() => (setEdits({}), setErrors({}), setNote(null))} className="text-xs text-slate-400 hover:text-white">
              Discard changes
            </button>
          )}
          {note && <span className={`text-xs ${note.ok ? "text-neutral-300" : "text-rose-400"}`}>{note.text}</span>}
        </div>
      )}

      {emailVerification && !emailVerification.verified && rows.some((r) => r.field.key === "email") && (
        <div className="mt-4">
          <EmailVerifier status={emailVerification} onChanged={onChanged} />
        </div>
      )}
    </div>
  );
}

/** Approved: sites the person allows may receive it. Not approved: kept here, never shared. */
function ApprovalToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <span className="inline-flex overflow-hidden rounded-md border border-white/15 text-xs">
      {[false, true].map((v) => (
        <button
          key={String(v)}
          type="button"
          onClick={() => onChange(v)}
          className={`whitespace-nowrap px-2 py-1 ${value === v ? "bg-white text-black" : "text-slate-400 hover:text-white"}`}
        >
          {v ? "Approved" : "Not approved"}
        </button>
      ))}
    </span>
  );
}

/** Files upload straight away (they can't wait in a form). */
function FileCell({ field, value, onChanged }: { field: FieldDescription; value?: FileValue; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setStatus(null);
    try {
      await fn();
      setStatus({ ok: true, text: done });
      await onChanged();
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : "Couldn't save." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <FileInput field={field} value={value} busy={busy} run={run} />
      {status && <p className={`mt-1 text-xs ${status.ok ? "text-slate-300" : "text-rose-300"}`}>{status.text}</p>}
    </div>
  );
}

/** A country's flag, drawn from its two-letter code. */
function flag(code: string): string {
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

/** The visitor's own country, as a starting point for a new phone number. */
function homeCountry(): CountryCode {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    if (region && isSupportedCountry(region)) return region as CountryCode;
  } catch {}
  return "GB";
}

// For dialling codes shared by several countries, the one to show when a
// number alone doesn't say which (e.g. +1 is the US, +44 the UK).
const MAIN_COUNTRY: Record<string, CountryCode> = { "1": "US", "7": "RU", "44": "GB", "47": "NO", "61": "AU", "262": "RE", "290": "SH", "358": "FI", "590": "GP", "599": "CW" };

/** The country a saved number belongs to, from its dialling code when it can't be told exactly. */
function countryOf(p: PhoneNumber): CountryCode {
  if (p.country) return p.country;
  const code = p.countryCallingCode;
  return MAIN_COUNTRY[code] ?? getCountries().find((c) => getCountryCallingCode(c) === code) ?? homeCountry();
}

/**
 * A phone number as a country (flag and dialling code) plus the number itself.
 * The value is always the full international number, e.g. +447700900123.
 */
function PhoneInput({ id, value, onChange }: { id: string; value: string; onChange: (v: unknown) => void }) {
  const countries = useMemo(
    () => countryList().filter(([code]) => isSupportedCountry(code)) as [CountryCode, string][],
    []
  );
  const parsed = value ? parsePhoneNumberFromString(value) : undefined;
  const [country, setCountry] = useState<CountryCode>(() => (parsed ? countryOf(parsed) : homeCountry()));
  const [local, setLocal] = useState(() => (parsed ? parsed.formatNational() : value.replace(/^\+\d+\s*/, "")));
  const lastSent = useRef(value);

  // Reload when the saved value changes from outside (saved, discarded, deleted).
  useEffect(() => {
    if (value === lastSent.current) return;
    lastSent.current = value;
    const p = value ? parsePhoneNumberFromString(value) : undefined;
    if (p) setCountry(countryOf(p));
    setLocal(p ? p.formatNational() : "");
  }, [value]);

  function send(nextCountry: CountryCode, nextLocal: string) {
    const digits = nextLocal.replace(/[^\d]/g, "");
    let full: string | undefined;
    if (digits) {
      full = parsePhoneNumberFromString(nextLocal, nextCountry)?.number ?? `+${getCountryCallingCode(nextCountry)}${digits}`;
    }
    lastSent.current = full ?? "";
    onChange(full);
  }

  return (
    <div className="flex gap-2">
      <div className="relative shrink-0">
        <div
          aria-hidden
          className="pointer-events-none flex h-full items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 text-sm text-slate-100"
        >
          <span className="text-base leading-none">{flag(country)}</span>
          <span>+{getCountryCallingCode(country)}</span>
          <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
        </div>
        <select
          aria-label="Country code"
          value={country}
          onChange={(e) => {
            const next = e.target.value as CountryCode;
            setCountry(next);
            send(next, local);
          }}
          className="absolute inset-0 cursor-pointer opacity-0"
        >
          {countries.map(([code, name]) => (
            <option key={code} value={code}>
              {flag(code)} {name} +{getCountryCallingCode(code)}
            </option>
          ))}
        </select>
      </div>
      <Input
        id={id}
        type="tel"
        autoComplete="tel-national"
        placeholder="Phone number"
        value={local}
        onChange={(e) => {
          setLocal(e.target.value);
          send(country, e.target.value);
        }}
      />
    </div>
  );
}

const inputClass =
  "w-full rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-400";

function ValueInput({
  id,
  field,
  value,
  placeholder: hint,
  onChange,
}: {
  id: string;
  field: FieldDescription;
  value: unknown;
  placeholder?: string;
  onChange: (v: unknown) => void;
}) {
  const countries = useMemo(() => (field.type === "country" || field.type === "address" ? countryList() : []), [field.type]);
  const text = value === undefined || value === null ? "" : String(value);

  switch (field.type) {
    case "phone":
      return <PhoneInput id={id} value={text} onChange={onChange} />;
    case "long_text":
      return <textarea id={id} rows={4} className={inputClass} value={text} onChange={(e) => onChange(e.target.value)} />;
    case "boolean":
      return (
        <Select id={id} value={value === true ? "yes" : value === false ? "no" : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value === "yes")}>
          <option value="">Not set</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </Select>
      );
    case "choice":
      return (
        <Select id={id} value={text} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Choose…</option>
          {(field.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Select>
      );
    case "country":
      return (
        <Select id={id} value={text} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Choose a country…</option>
          {countries.map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </Select>
      );
    case "address": {
      const a = (value ?? {}) as AddressValue;
      const set = (k: keyof AddressValue, v: string) => onChange({ ...a, [k]: v || undefined, formatted: undefined });
      return (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {a.formatted && !a.street_address && !a.locality && (
            <p className="text-xs text-slate-400 sm:col-span-2">
              Previously saved as: <span className="text-slate-300">{a.formatted}</span>. Fill in the parts below to update it.
            </p>
          )}
          <Input id={id} className="sm:col-span-2" placeholder="Street and number" value={a.street_address ?? ""} onChange={(e) => set("street_address", e.target.value)} />
          <Input placeholder="Town or city" value={a.locality ?? ""} onChange={(e) => set("locality", e.target.value)} />
          <Input placeholder="County, state or region" value={a.region ?? ""} onChange={(e) => set("region", e.target.value)} />
          <Input placeholder="Postcode" value={a.postal_code ?? ""} onChange={(e) => set("postal_code", e.target.value)} />
          <Select value={a.country ?? ""} onChange={(e) => set("country", e.target.value)}>
            <option value="">Country…</option>
            {countries.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </Select>
        </div>
      );
    }
    default: {
      const inputType: Record<string, string> = {
        email: "email",
        phone: "tel",
        date: "date",
        url: "url",
        integer: "number",
        decimal: "number",
      };
      const placeholder: Record<string, string> = {
        phone: "+44 7700 900123",
        url: "https://",
        email: "you@example.com",
      };
      return (
        <Input
          id={id}
          type={inputType[field.type] ?? "text"}
          step={field.type === "decimal" ? "any" : field.type === "integer" ? "1" : undefined}
          placeholder={hint ?? placeholder[field.type]}
          value={text}
          onChange={(e) => {
            const v = e.target.value;
            if (field.type === "integer" || field.type === "decimal") onChange(v === "" ? undefined : Number(v));
            else onChange(v === "" ? undefined : v);
          }}
        />
      );
    }
  }
}

function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function FileInput({
  field,
  value,
  busy,
  run,
}: {
  field: FieldDescription;
  value?: FileValue;
  busy: boolean;
  run: (fn: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  const accept = field.file?.contentTypes.join(",");

  async function upload(file: File) {
    await run(async () => {
      const start = await api.post<{ fileId: string; upload: { url: string; method: string; headers: Record<string, string> } }>(
        "/me/files",
        { fieldKey: field.key, filename: file.name, contentType: file.type, size: file.size }
      );
      const put = await fetch(start.upload.url, { method: start.upload.method, headers: start.upload.headers, body: file });
      if (!put.ok) throw new Error("Upload failed. Try again.");
      await api.post(`/me/files/${start.fileId}/complete`);
    }, "Uploaded.");
  }

  async function download() {
    if (!value) return;
    const res = await fetch(`${API_BASE_URL}/me/files/${value.fileId}`, { headers: { Authorization: `Bearer ${getToken()}` } });
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = value.filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {value ? (
        <>
          <span className="text-sm text-slate-200">
            {value.filename} <span className="text-slate-500">· {formatSize(value.size)}</span>
          </span>
          <Button variant="ghost" onClick={download} type="button">
            <Download className="h-4 w-4" /> Download
          </Button>
          <Button
            variant="ghost"
            type="button"
            onClick={() => run(() => api.del(`/me/profile/values/${enc(field.key)}`), "Removed.")}
            disabled={busy}
          >
            <Trash2 className="h-4 w-4" /> Remove
          </Button>
        </>
      ) : (
        <span className="text-sm text-slate-500">No file yet</span>
      )}
      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm font-medium text-slate-200 hover:bg-white/10">
        <FileUp className="h-4 w-4" /> {busy ? "Uploading…" : value ? "Replace" : "Upload"}
        <input
          type="file"
          className="hidden"
          accept={accept}
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) upload(f);
          }}
        />
      </label>
      <span className="w-full text-xs text-slate-500">
        {(field.file?.contentTypes ?? []).map(shortType).join(", ")} · up to {formatSize(field.file?.maxBytes ?? 10 * 1024 * 1024)}
      </span>
    </div>
  );
}

function shortType(t: string): string {
  return (
    {
      "image/jpeg": "JPEG",
      "image/png": "PNG",
      "image/webp": "WebP",
      "application/pdf": "PDF",
      "application/msword": "Word",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
      "text/plain": "text",
    }[t] ?? t
  );
}

function AddDetail({ onAdded }: { onAdded: () => Promise<void> }) {
  const [label, setLabel] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const [options, setOptions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post("/me/fields", {
        label,
        type,
        options: type === "choice" ? options.split(",").map((o) => o.trim()).filter(Boolean) : undefined,
      });
      setLabel("");
      setOptions("");
      setType("text");
      await onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't add it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={add} className="mt-4 flex flex-col gap-3 border-t border-white/5 pt-4 sm:flex-row sm:items-end">
      <div className="flex-1">
        <Label htmlFor="new-detail-label">Add a detail</Label>
        <Input id="new-detail-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Driving licence category" required />
      </div>
      <div>
        <Label htmlFor="new-detail-type">Type</Label>
        <Select id="new-detail-type" value={type} onChange={(e) => setType(e.target.value as FieldType)}>
          {FIELD_TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]}
            </option>
          ))}
        </Select>
      </div>
      {type === "choice" && (
        <div className="flex-1">
          <Label htmlFor="new-detail-options">Options (comma-separated)</Label>
          <Input id="new-detail-options" value={options} onChange={(e) => setOptions(e.target.value)} placeholder="A, B, C1" required />
        </div>
      )}
      <Button type="submit" disabled={busy}>
        <Plus className="h-4 w-4" /> Add
      </Button>
      {error && <p className="text-sm text-rose-300">{error}</p>}
    </form>
  );
}
