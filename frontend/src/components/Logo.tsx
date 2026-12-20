import Link from "next/link";

// The Assentry wordmark: bold Helvetica/Arial lettering, white on the dark
// site. The tagline sits underneath where there's room for it.
export const LOGO_FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
export const TAGLINE = "open source delegated sign-in for AI agents";

export function Logo({ className = "", tagline = false }: { className?: string; tagline?: boolean }) {
  return (
    <Link
      href="/"
      aria-label="Assentry home"
      className={`inline-flex flex-col transition-opacity hover:opacity-80 ${tagline ? "items-center sm:items-start" : ""} ${className}`}
    >
      <span className="text-2xl font-bold leading-none text-white" style={{ fontFamily: LOGO_FONT, letterSpacing: "-0.01em" }}>
        Assentry
      </span>
      {tagline && (
        <span className="mt-1.5 text-xs text-slate-400" style={{ fontFamily: LOGO_FONT }}>
          {TAGLINE}
        </span>
      )}
    </Link>
  );
}
