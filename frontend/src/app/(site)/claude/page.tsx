import { A, CONTACT, List, ProsePage, Section, SOURCE_URL } from "../../../components/marketing/Prose";

export const metadata = { title: "Using Assentry with Claude · Assentry" };

const MCP_URL = "https://api.assentry.io/mcp";

const TOOLS: [string, string, string][] = [
  ["List my permissions", "list_my_authorizations", "Shows Claude what you've allowed it to do for you, and until when. Reads only."],
  [
    "Get a sign-in credential for a site",
    "get_credential",
    "Gets a short-lived credential for a site you've allowed, so Claude can sign in there for you. It works only for that site.",
  ],
  [
    "Approve a site's sign-in code",
    "approve_sign_in",
    "Approves the sign-in code a site shows, after checking the code really belongs to that site.",
  ],
  ["List details sites have asked for", "list_requested_details", "Shows which of your details a site has asked for. Reads only."],
  [
    "Wait for the person to answer",
    "wait_for_person",
    "Lets Claude know the moment you answer in the Assentry app, so it carries on straight away. Reads only.",
  ],
  [
    "Suggest a detail for the person to confirm",
    "suggest_detail",
    "Lets Claude suggest a detail for your profile. Nothing is saved or shared until you confirm it.",
  ],
];

export default function ClaudeHelpPage() {
  return (
    <ProsePage
      title="Using Assentry with Claude"
      intro={
        <p>
          Connect Assentry to Claude and Claude can sign in to websites for you, sharing only the details you approve,
          for only as long as you allow. You stay in control from your Assentry dashboard, and you can stop it at any
          time.
        </p>
      }
    >
      <Section title="Set it up">
        <ol className="list-decimal space-y-3 pl-5 marker:text-slate-500">
          <li>
            <A href="/signup">Create your Assentry account</A>. Under Profile, add the details you&apos;re happy to share
            and set each one to Approved.
          </li>
          <li>
            In Claude, open Settings, then Connectors, and add Assentry. If you add it as a custom connector, use this
            address:{" "}
            <code className="break-all rounded bg-white/10 px-1.5 py-0.5 text-sm text-slate-100">{MCP_URL}</code>
          </li>
          <li>Sign in to Assentry when asked, check the details on screen, and approve the connection.</li>
          <li>
            Back in your Assentry dashboard, open Agents, choose Claude, and grant it permission: pick the details it may
            share and for how long.
          </li>
          <li>
            Ask Claude to sign in to a website that uses Assentry. The first time it uses a new site, you allow that site
            under Activity.
          </li>
        </ol>
      </Section>

      <Section title="What Claude can do">
        <p>Assentry gives Claude these tools, and nothing more:</p>
        <div className="divide-y divide-white/10 rounded-xl border border-white/10">
          {TOOLS.map(([title, name, what]) => (
            <div key={name} className="p-4">
              <p className="font-medium text-white">{title}</p>
              <p className="mt-1 text-sm text-slate-400">{what}</p>
            </div>
          ))}
        </div>
        <p>
          Claude never sees your password, never receives a detail you haven&apos;t approved, and can&apos;t give itself
          new permissions. Only you can, from your dashboard.
        </p>
      </Section>

      <Section title="Stop or disconnect">
        <List>
          <li>To pause Claude, revoke its permission on its page under Agents.</li>
          <li>To disconnect it completely, choose Revoke agent on its page, or remove Assentry from Claude&apos;s connectors.</li>
          <li>To sign it out of one website, end that sign-in or remove the site under Activity.</li>
        </List>
      </Section>

      <Section title="If something isn't working">
        <List>
          <li>
            <strong className="text-white">Claude says it has no permissions:</strong> open Claude under Agents in your
            dashboard and grant it permission.
          </li>
          <li>
            <strong className="text-white">Already connected:</strong> each AI can be connected once. To connect it
            again, revoke the existing connection under Agents first.
          </li>
          <li>
            <strong className="text-white">A site is waiting for you:</strong> open Activity and allow it, or decline it
            if you didn&apos;t expect it.
          </li>
        </List>
      </Section>

      <Section title="Help and source code">
        <p>
          Email <A href={`mailto:${CONTACT}`}>{CONTACT}</A> and we&apos;ll help. Assentry is open source, so you can also
          read the code and report problems on <A href={SOURCE_URL}>GitHub</A>. See our{" "}
          <A href="/privacy">privacy policy</A> and <A href="/terms">terms of use</A>.
        </p>
      </Section>
    </ProsePage>
  );
}
