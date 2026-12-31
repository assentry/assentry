// Shared shell for every server-rendered, human-facing page in the OAuth
// and account-linking flows, these have to survive a plain browser
// redirect/form-post, so they're not part of the React app.
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Where the website (privacy, terms, help) lives. A self-hosted copy sets its own.
const WEB = (process.env.WEB_BASE_URL || "https://assentry.io").replace(/\/+$/, "");

export function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><title>${escapeHtml(title)} · Assentry</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html { background: #000; }
  body {
    margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; align-items: center; justify-content: center;
    padding: 32px 16px; background: #000; color: #f1f5f9; overflow-x: hidden;
    font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased;
  }
  body::before {
    content: ""; position: fixed; inset: 0; pointer-events: none; opacity: 0.4;
    background-image: linear-gradient(rgb(255 255 255 / 0.05) 1px, transparent 1px), linear-gradient(90deg, rgb(255 255 255 / 0.05) 1px, transparent 1px);
    background-size: 48px 48px;
    -webkit-mask-image: radial-gradient(ellipse at center, #000 30%, transparent 75%); mask-image: radial-gradient(ellipse at center, #000 30%, transparent 75%);
  }
  body::after {
    content: ""; position: fixed; left: 50%; top: 30%; width: 20rem; height: 20rem; transform: translate(-50%, -50%);
    border-radius: 50%; background: rgb(255 255 255 / 0.12); filter: blur(64px); pointer-events: none;
  }
  main { position: relative; z-index: 1; width: 100%; max-width: 24rem; }
  .brand { text-align: center; margin-bottom: 24px; font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; }
  .brand .name { display: block; font-size: 1.75rem; font-weight: 700; line-height: 1; letter-spacing: -0.01em; color: #fff; }
  .brand .tagline { display: block; margin-top: 8px; font-size: 0.8125rem; color: #94a3b8; }
  .card {
    background: rgb(255 255 255 / 0.04); border: 1px solid rgb(255 255 255 / 0.08); border-radius: 16px; padding: 28px;
    backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); box-shadow: 0 25px 50px -12px rgb(0 0 0 / 0.4);
  }
  h1 { margin: 0; font-size: 1.25rem; font-weight: 600; letter-spacing: -0.01em; color: #fff; }
  p { margin: 8px 0 0; font-size: 0.875rem; line-height: 1.55; color: #cbd5e1; }
  p.hint, .muted { color: #94a3b8; }
  strong { color: #fff; font-weight: 600; }
  form { margin: 0; }
  form:first-of-type { margin-top: 8px; }
  label { display: block; margin: 16px 0 6px; font-size: 0.75rem; font-weight: 500; color: #94a3b8; }
  input, select {
    width: 100%; padding: 11px 12px; font: inherit; font-size: 1rem; color: #f1f5f9;
    background-color: rgb(255 255 255 / 0.05); border: 1px solid rgb(255 255 255 / 0.15); border-radius: 8px; outline: none;
  }
  select { background-color: #0a0a0a; }
  option { background: #0a0a0a; color: #f1f5f9; }
  option:disabled { color: #64748b; }
  input::placeholder { color: #64748b; }
  input:focus, select:focus { border-color: #a3a3a3; box-shadow: 0 0 0 1px #a3a3a3; }
  button {
    display: block; width: 100%; min-height: 44px; margin-top: 10px; padding: 10px 16px; border-radius: 8px;
    font: inherit; font-size: 0.9375rem; font-weight: 500; cursor: pointer; transition: filter 0.15s, background-color 0.15s, color 0.15s;
  }
  button.approve { margin-top: 24px; border: 0; color: #000; background: linear-gradient(135deg, #fff, #a3a3a3); box-shadow: 0 1px 2px rgb(0 0 0 / 0.4); }
  button.approve:hover { filter: brightness(1.05); }
  button.deny { border: 1px solid rgb(255 255 255 / 0.15); background: rgb(255 255 255 / 0.05); color: #e2e8f0; }
  button.deny:hover { background: rgb(255 255 255 / 0.1); }
  button.link { min-height: 40px; margin-top: 6px; border: 0; background: none; color: #94a3b8; font-size: 0.8125rem; }
  button.link:hover { color: #fff; }
  button:focus-visible { outline: 2px solid #a3a3a3; outline-offset: 2px; }
  .error { margin-top: 16px; padding: 10px 12px; border-radius: 8px; background: rgb(244 63 94 / 0.1); border: 1px solid rgb(251 113 133 / 0.3); color: #fda4af; font-size: 0.875rem; }
  .facts { margin-top: 16px; padding: 12px 14px; border-radius: 10px; background: rgb(255 255 255 / 0.03); border: 1px solid rgb(255 255 255 / 0.08); }
  .facts p { margin: 0; font-size: 0.8125rem; color: #94a3b8; overflow-wrap: anywhere; }
  .facts p + p { margin-top: 6px; }
  label.choice { display: flex; gap: 8px; align-items: flex-start; margin-top: 10px; font-size: 0.875rem; color: #e2e8f0; }
  label.choice input { width: auto; margin-top: 3px; }
  .legal { display: flex; justify-content: center; gap: 20px; margin-top: 20px; font-size: 0.8125rem; }
  .legal a { color: #64748b; text-decoration: none; padding: 6px 2px; }
  .legal a:hover { color: #cbd5e1; }
  @media (max-width: 420px) { body { padding: 24px 16px; } .card { padding: 22px; } }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style></head>
<body><main>
  <div class="brand"><span class="name">Assentry</span><span class="tagline">open source delegated sign-in for AI agents</span></div>
  <div class="card"><h1>${escapeHtml(title)}</h1>${body}</div>
  <nav class="legal"><a href="${WEB}/privacy">Privacy</a><a href="${WEB}/terms">Terms</a><a href="${WEB}/claude">Help</a></nav>
</main></body></html>`;
}
