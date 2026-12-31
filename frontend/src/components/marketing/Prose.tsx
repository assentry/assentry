import type { ReactNode } from "react";
import { Footer } from "./Footer";

/** A plain reading page (privacy, terms, help): one column, readable on a phone. */
export function ProsePage({ title, intro, updated, children }: { title: string; intro?: ReactNode; updated?: string; children: ReactNode }) {
  return (
    <div className="relative min-h-screen bg-navy-950">
      <article className="mx-auto w-full max-w-3xl px-5 pb-20 pt-12 sm:px-6 sm:pt-16">
        <h1 className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">{title}</h1>
        {updated && <p className="mt-2 text-sm text-slate-500">Last updated {updated}</p>}
        {intro && <div className="mt-6 text-base leading-relaxed text-slate-300">{intro}</div>}
        <div className="prose-assentry mt-10 space-y-10">{children}</div>
      </article>
      <Footer />
    </div>
  );
}

export function Section({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      <h2 className="text-xl font-semibold text-white">{title}</h2>
      <div className="mt-3 space-y-3 text-[15px] leading-relaxed text-slate-300">{children}</div>
    </section>
  );
}

export function List({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-2 pl-5 marker:text-slate-500">{children}</ul>;
}

export function A({ href, children }: { href: string; children: ReactNode }) {
  const external = href.startsWith("http") || href.startsWith("mailto:");
  return (
    <a
      href={href}
      className="text-white underline decoration-white/30 underline-offset-2 hover:decoration-white"
      {...(external && !href.startsWith("mailto:") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {children}
    </a>
  );
}

export const CONTACT = "info@assentry.io";
export const SOURCE_URL = "https://github.com/assentry/assentry";
export const SDK_URL = "https://github.com/assentry/assentry-sdk";
