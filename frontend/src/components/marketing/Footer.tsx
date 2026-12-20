import Link from "next/link";
import { Logo } from "../Logo";

export function Footer() {
  return (
    <footer className="border-t border-white/5 px-6 py-10">
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-6 sm:flex-row">
        <Logo tagline />
        <nav className="flex flex-wrap items-center justify-center gap-6 text-sm text-slate-400">
          <a href="/how-it-works" className="hover:text-white">
            How It Works
          </a>
          <a href="/signup" className="hover:text-white">
            End Users
          </a>
          <a href="/developers" className="hover:text-white">
            Developers
          </a>
          <a href="/claude" className="hover:text-white">
            Use with Claude
          </a>
        </nav>
        <Link href="/signup" className="text-sm font-medium text-neutral-300 hover:text-neutral-200">
          Get Early Access →
        </Link>
      </div>
      <div className="mx-auto mt-8 flex max-w-7xl flex-col items-center gap-3 text-xs text-slate-500 sm:flex-row sm:justify-between">
        <p>
          © {new Date().getFullYear()} Assentry. Open source under the{" "}
          <a
            href="https://github.com/assentry/assentry/blob/main/LICENSE"
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-white/20 underline-offset-2 hover:text-slate-300"
          >
            MIT licence
          </a>
          .
        </p>
        <nav className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
          <a href="/privacy" className="hover:text-slate-300">
            Privacy
          </a>
          <a href="/terms" className="hover:text-slate-300">
            Terms
          </a>
          <a href="https://github.com/assentry/assentry" target="_blank" rel="noopener noreferrer" className="hover:text-slate-300">
            GitHub
          </a>
          <a href="mailto:info@assentry.io" className="hover:text-slate-300">
            info@assentry.io
          </a>
        </nav>
      </div>
    </footer>
  );
}
