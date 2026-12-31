import Link from "next/link";

// The Assentry logo (the double A mark with "ssentry"), white on the dark
// site, from the brand files. The tagline sits underneath where there's room for it.
export const LOGO_FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
export const TAGLINE = "open source delegated sign-in for AI agents";

/**
 * On public pages the wordmark goes to the home page. Inside the dashboard and
 * the developer console it goes to that area's own start instead: pass
 * `onClick` (an in-page view change) or `href`.
 */
export function Logo({
  className = "",
  tagline = false,
  href = "/",
  onClick,
  label = "Assentry home",
}: {
  className?: string;
  tagline?: boolean;
  href?: string;
  onClick?: () => void;
  label?: string;
}) {
  const classes = `inline-flex flex-col transition-opacity hover:opacity-80 ${tagline ? "items-center sm:items-start" : ""} ${className}`;
  const content = (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small fixed logo, nothing to optimise */}
      <img src="/brand/assentry-wordmark.png" alt="Assentry" width={1655} height={423} className="h-7 w-auto" />
      {tagline && (
        <span className="mt-1.5 text-xs text-slate-400" style={{ fontFamily: LOGO_FONT }}>
          {TAGLINE}
        </span>
      )}
    </>
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} aria-label={label} className={classes}>
        {content}
      </button>
    );
  }
  return (
    <Link href={href} aria-label={label} className={classes}>
      {content}
    </Link>
  );
}
