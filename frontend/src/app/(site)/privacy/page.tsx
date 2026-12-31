import { A, CONTACT, List, ProsePage, Section, SOURCE_URL } from "../../../components/marketing/Prose";

export const metadata = { title: "Privacy policy · Assentry" };

export default function PrivacyPage() {
  return (
    <ProsePage
      title="Privacy policy"
      updated="20 December 2026"
      intro={
        <>
          <p>
            Assentry lets AI agents sign in to websites for you, sharing only the details you approve, for only as long
            as you allow. This policy explains what the Assentry service at assentry.io keeps about you, why, and what
            you can do about it.
          </p>
          <p className="mt-4">
            Assentry is open source under the MIT licence. You can read exactly how it handles your data in{" "}
            <A href={SOURCE_URL}>its source code</A>. This policy covers the service we run. If you run your own copy of
            Assentry, you are responsible for how that copy handles data.
          </p>
        </>
      }
    >
      <Section title="What we keep">
        <List>
          <li>
            <strong className="text-white">Your account:</strong> your email address, your name, and your password,
            which we store only as a one-way hash we can&apos;t read back.
          </li>
          <li>
            <strong className="text-white">Details you add:</strong> anything you put in your profile, such as your
            phone number or address, and files you upload. You declare these yourself. Each one stays Not approved, and
            is never shared, until you set it to Approved.
          </li>
          <li>
            <strong className="text-white">Your agents and permissions:</strong> the AI apps you connect, the name you
            give each connection, and the permissions you grant: which details, and until when.
          </li>
          <li>
            <strong className="text-white">Sites and sign-ins:</strong> the sites you allow, each time one of your agents
            signs in to a site, and a history of what happened, so you can see and end anything you don&apos;t
            recognise.
          </li>
          <li>
            <strong className="text-white">Developers:</strong> if you have a developer account, your email address,
            your apps and their web addresses. API keys are stored only as one-way hashes.
          </li>
          <li>
            <strong className="text-white">Security records:</strong> the email address and IP address of failed
            sign-in and sign-up attempts, kept briefly to slow down anyone trying to guess passwords or create accounts
            in bulk.
          </li>
        </List>
      </Section>

      <Section title="When your details are shared">
        <p>A website receives one of your details only when all of these are true:</p>
        <List>
          <li>you have set that detail to Approved in your profile;</li>
          <li>you have given your agent a permission that includes it, and the permission hasn&apos;t expired or been revoked;</li>
          <li>you have allowed that website.</li>
        </List>
        <p>
          The website gets only the details it asks for and you allowed, nothing else. We don&apos;t sell your data,
          and we don&apos;t use it for advertising.
        </p>
      </Section>

      <Section title="AI apps you connect">
        <p>
          When you connect an AI app such as Claude, it can see what Assentry tells it: the permissions you granted it,
          and which details a site has asked for. It can suggest a detail for your profile, which stays a suggestion
          until you confirm it. It never sees your password, and it never receives a detail you haven&apos;t approved.
        </p>
        <p>
          The AI app itself is run by its own company, under that company&apos;s own privacy policy. Your conversations
          with it are covered by that policy, not this one.
        </p>
      </Section>

      <Section title="Cookies and browser storage">
        <p>
          Assentry uses no advertising or analytics cookies. Your signed-in session is kept in your browser&apos;s own
          storage. Assentry&apos;s sign-in and connect pages set one security cookie that protects their forms from
          being submitted by other websites.
        </p>
      </Section>

      <Section title="Service providers">
        <p>
          We use providers to host the service, store its data and send its emails. They handle your data only to run
          Assentry for you, and for no other purpose.
        </p>
      </Section>

      <Section title="Your choices">
        <List>
          <li>Change or delete any detail in your profile, or set it back to Not approved, at any time.</li>
          <li>Revoke a permission, revoke an agent, end a sign-in or remove a site at any time. It takes effect at once.</li>
          <li>Delete agents you have revoked, along with their permissions and sign-ins.</li>
          <li>
            To get a copy of your data, or to delete your account and everything in it, email{" "}
            <A href={`mailto:${CONTACT}`}>{CONTACT}</A>.
          </li>
        </List>
        <p>We keep your data for as long as your account exists, so your history stays complete and useful to you.</p>
      </Section>

      <Section title="Security">
        <p>
          Passwords and keys are stored as one-way hashes. The credential a site receives is signed, works only for
          that site, and stops working the moment you revoke it. If you find a security problem, please tell us at{" "}
          <A href={`mailto:${CONTACT}`}>{CONTACT}</A> before making it public.
        </p>
      </Section>

      <Section title="Changes and contact">
        <p>
          If we change this policy, we&apos;ll update the date at the top, and for significant changes we&apos;ll tell
          you by email. Questions are welcome at <A href={`mailto:${CONTACT}`}>{CONTACT}</A>.
        </p>
      </Section>
    </ProsePage>
  );
}
