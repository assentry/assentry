import { A, CONTACT, List, ProsePage, Section, SDK_URL, SOURCE_URL } from "../../../components/marketing/Prose";

export const metadata = { title: "Terms of use · Assentry" };

export default function TermsPage() {
  return (
    <ProsePage
      title="Terms of use"
      updated="20 December 2026"
      intro={
        <p>
          These terms cover using the Assentry service at assentry.io, as a person whose agents sign in for them or as a
          developer whose site accepts them. By creating an account or connecting an agent, you agree to them.
        </p>
      }
    >
      <Section title="Open source">
        <p>
          Assentry&apos;s code is open source under the MIT licence: <A href={SOURCE_URL}>the service and website</A>{" "}
          and <A href={SDK_URL}>the SDK for websites</A>. The licence governs what you may do with the code, including
          running your own copy. These terms govern only the service we run.
        </p>
      </Section>

      <Section title="Your account">
        <List>
          <li>You must be old enough to agree to these terms where you live.</li>
          <li>Keep your password to yourself. You are responsible for what happens under your account.</li>
          <li>
            Tell us at <A href={`mailto:${CONTACT}`}>{CONTACT}</A> if you think someone else has used it. You can also
            sign out on every device from your dashboard.
          </li>
        </List>
      </Section>

      <Section title="Your details are yours to declare">
        <p>
          You add your own details and decide which ones may be shared. Assentry confirms that an agent is acting for
          you, with your permission. It does not check that the details you add are true, so websites should treat them
          as what you told them, just as they would on their own sign-up form.
        </p>
      </Section>

      <Section title="Agents act for you">
        <p>
          When you grant an agent a permission, it can sign in to websites and share the approved details you chose,
          until the permission ends. You are responsible for the agents you connect and the permissions you grant. You
          can revoke any permission, agent, sign-in or site at any time, and it takes effect at once.
        </p>
      </Section>

      <Section title="If you run a website">
        <List>
          <li>Use Assentry only for the web address you registered, and keep your API keys secret.</li>
          <li>
            Use the details people share only for the purpose they shared them, and handle them under your own privacy
            policy and the law that applies to you.
          </li>
          <li>Don&apos;t ask for details you don&apos;t need.</li>
        </List>
      </Section>

      <Section title="Fair use">
        <p>Don&apos;t use Assentry to:</p>
        <List>
          <li>break the law, or help anyone else break it;</li>
          <li>pretend to be someone else, or act for someone without their permission;</li>
          <li>disrupt the service, or get around its limits and protections.</li>
        </List>
        <p>
          Security research is welcome. If you find a problem, tell us at <A href={`mailto:${CONTACT}`}>{CONTACT}</A>{" "}
          and give us a fair chance to fix it before making it public.
        </p>
      </Section>

      <Section title="The service">
        <p>
          We work hard to keep Assentry available and secure, but it is provided as it is, without guarantees, to the
          extent the law allows. To the same extent, we aren&apos;t liable for losses that come from using it, or from
          what websites and AI apps do on their side. Nothing in these terms removes rights you have by law.
        </p>
        <p>
          We may suspend an account that breaks these terms or puts other people at risk. You can stop using Assentry at
          any time, and ask us to delete your account at <A href={`mailto:${CONTACT}`}>{CONTACT}</A>.
        </p>
      </Section>

      <Section title="Changes and contact">
        <p>
          If we change these terms, we&apos;ll update the date at the top, and for significant changes we&apos;ll tell
          you by email. Questions are welcome at <A href={`mailto:${CONTACT}`}>{CONTACT}</A>. See also our{" "}
          <A href="/privacy">privacy policy</A>.
        </p>
      </Section>
    </ProsePage>
  );
}
