/**
 * The three small pages the OAuth flow needs. Better Auth has no built-in UI,
 * so mcp() redirects here:
 *   /sign-in         loginPage: sign in, or create an account (email + password)
 *   /select-company  postLogin page: pick the company this connection acts for
 *   /consent         consentPage: allow or deny the AI app
 *   /accept-invitation  (step 07, Phase E) accept an invitation from invite_member
 *   /plans, /billing/done  (step 20) the plans, and the page after a Stripe payment
 *
 * Plain HTML + fetch, no framework. The pages are static: nothing from the URL
 * is put into the HTML on the server. The browser script shows query values with
 * textContent only, so nothing in the query can run as HTML.
 *
 * Each page forwards Better Auth's signed OAuth query ("oauth_query") with its
 * request, the same thing Better Auth's oauthProviderClient does: the server
 * checks the signature, then continues the authorization and answers with the
 * next URL to open.
 */
import { PLAN_IDS, PLANS } from "./plans";

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1f2328; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin-top: .8rem; font-size: .9rem; }
  input { width: 100%; padding: .5rem; font-size: 1rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .55rem 1rem; font-size: 1rem; cursor: pointer; }
  .muted { color: #59636e; font-size: .9rem; }
  .error { color: #b42318; min-height: 1.2rem; }
  .company { display: block; width: 100%; text-align: left; }
`;

// Shared browser helpers: keep only the signed parameters (like Better Auth's
// buildSignedOAuthQuery), POST JSON with the session cookie, follow the URL the
// server returns.
const SCRIPT_HELPERS = `
  function oauthQuery() {
    const params = new URLSearchParams(location.search);
    if (!params.has("sig")) return undefined;
    const signed = new Set(params.getAll("ba_param"));
    if (signed.size === 0) return undefined;
    const out = new URLSearchParams();
    for (const [k, v] of params.entries()) {
      if (k === "sig" || k === "ba_param" || signed.has(k)) out.append(k, v);
    }
    return out.toString();
  }
  async function post(path, body) {
    const q = oauthQuery();
    const res = await fetch(path, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(q ? { ...body, oauth_query: q } : body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error_description || data.error || ("HTTP " + res.status));
    return data;
  }
  function follow(data, fallbackText) {
    const next = data && (data.url || data.redirect_uri || data.redirectURI);
    if (next) { location.href = next; return; }
    document.getElementById("error").textContent = fallbackText;
  }
  function showError(e) { document.getElementById("error").textContent = e.message; }
`;


function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom</title>
<style>${STYLE}</style>
</head>
<body>
${body}
<p id="error" class="error" role="alert"></p>
<script>${SCRIPT_HELPERS}${script}</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Don't let other sites frame these pages (clickjacking on consent).
      "x-frame-options": "DENY",
      "content-security-policy": "frame-ancestors 'none'",
      "cache-control": "no-store",
    },
  });
}

function signInPage(): Response {
  return page(
    "Sign in",
    `<h1>Sign in to Stockroom</h1>
<form id="signin">
  <label>Email <input name="email" type="email" required autocomplete="email"></label>
  <label>Password <input name="password" type="password" required minlength="8" autocomplete="current-password"></label>
  <button type="submit">Sign in</button>
</form>
<h1 style="margin-top:2rem">New here? Create an account</h1>
<form id="signup">
  <label>Name <input name="name" required maxlength="100" autocomplete="name"></label>
  <label>Email <input name="email" type="email" required autocomplete="email"></label>
  <label>Password (8+ characters) <input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
  <button type="submit">Create account</button>
</form>
<p class="muted">A new account gets its own personal company, with you as its admin.</p>`,
    `
  for (const [id, path] of [["signin", "/api/auth/sign-in/email"], ["signup", "/api/auth/sign-up/email"]]) {
    document.getElementById(id).addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const form = Object.fromEntries(new FormData(ev.target));
      try { follow(await post(path, form), "Signed in. You can close this tab."); }
      catch (e) { showError(e); }
    });
  }`,
  );
}

function selectCompanyPage(): Response {
  return page(
    "Choose a company",
    `<h1>Which company is this connection for?</h1>
<p class="muted">The AI app will only see this company's data. To switch later, reconnect.</p>
<div id="companies">Loading…</div>`,
    `
  (async () => {
    const box = document.getElementById("companies");
    try {
      const res = await fetch("/api/auth/organization/list", { credentials: "include" });
      if (!res.ok) throw new Error("Could not load your companies (HTTP " + res.status + ")");
      const orgs = await res.json();
      box.textContent = "";
      for (const org of orgs) {
        const b = document.createElement("button");
        b.className = "company";
        b.textContent = org.name;
        b.addEventListener("click", async () => {
          try {
            await post("/api/auth/organization/set-active", { organizationId: org.id });
            follow(await post("/api/auth/oauth2/continue", { postLogin: true }), "Company chosen.");
          } catch (e) { showError(e); }
        });
        box.appendChild(b);
      }
    } catch (e) { box.textContent = ""; showError(e); }
  })();`,
  );
}

function consentPage(): Response {
  return page(
    "Allow access",
    `<h1>Allow this app to use Stockroom?</h1>
<p>App: <strong id="client"></strong></p>
<p>It asks for: <span id="scope"></span></p>
<p class="muted">It will act as you, inside the company you chose, and only with the tools this server offers.</p>
<button id="allow">Allow</button> <button id="deny">Deny</button>`,
    `
  const q = new URLSearchParams(location.search);
  document.getElementById("client").textContent = q.get("client_id") || "unknown app";
  document.getElementById("scope").textContent = q.get("scope") || "(none)";
  for (const [id, accept] of [["allow", true], ["deny", false]]) {
    document.getElementById(id).addEventListener("click", async () => {
      try { follow(await post("/api/auth/oauth2/consent", { accept }), "Done. You can close this tab."); }
      catch (e) { showError(e); }
    });
  }`,
  );
}

/**
 * Step 07, Phase E: where an invited person accepts (invite_member returns
 * /accept-invitation?id=<invitation id>). The page only calls Better Auth's own
 * endpoint with the person's session; Better Auth decides:
 *   - signed in, and the session email equals the invitation's email;
 *   - that email is VERIFIED (requireEmailVerificationOnInvitation in src/auth.ts);
 *   - the invitation is still pending and not expired, and it works once;
 *   - the person joins only the invitation's own company.
 * Not signed in? The page shows a sign-in form, then tries again.
 */
function acceptInvitationPage(): Response {
  return page(
    "Accept invitation",
    `<h1>Join a company on Stockroom</h1>
<p class="muted">You were invited to a company. Sign in with the email the invitation was sent to (it must be verified), then accept.</p>
<button id="accept">Accept invitation</button>
<form id="signin" hidden>
  <h1 style="margin-top:2rem">Sign in first</h1>
  <label>Email <input name="email" type="email" required autocomplete="email"></label>
  <label>Password <input name="password" type="password" required minlength="8" autocomplete="current-password"></label>
  <button type="submit">Sign in and accept</button>
</form>
<p id="done" hidden></p>`,
    `
  const invitationId = new URLSearchParams(location.search).get("id");
  async function accept() {
    document.getElementById("error").textContent = "";
    if (!invitationId) { document.getElementById("error").textContent = "This link has no invitation id."; return; }
    const res = await fetch("/api/auth/organization/accept-invitation", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ invitationId }),
    });
    if (res.status === 401) { document.getElementById("signin").hidden = false; return; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || ("HTTP " + res.status));
    document.getElementById("accept").hidden = true;
    document.getElementById("signin").hidden = true;
    const done = document.getElementById("done");
    done.textContent = "You joined the company. Now reconnect the app (Claude or ChatGPT) and pick this company.";
    done.hidden = false;
  }
  document.getElementById("accept").addEventListener("click", () => accept().catch(showError));
  document.getElementById("signin").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      await post("/api/auth/sign-in/email", Object.fromEntries(new FormData(ev.target)));
      await accept();
    } catch (e) { showError(e); }
  });`,
  );
}

/**
 * Step 20: the public plans page that limit and plan answers link to (book
 * lesson 17.9: "answer unpaid customers with a link to the plans page"). It
 * only describes the plans, built from src/plans.ts; it has no checkout and
 * no sign-in. Buying happens from the AI app (upgrade_plan opens Stripe for
 * the signed-in company), never from a page anyone can open.
 */
function plansPage(): Response {
  const rows = PLAN_IDS.map((id) => {
    const p = PLANS[id];
    const price = p.priceUsd === 0 ? "Free" : `$${p.priceUsd} / month`;
    return `<tr><td>${p.name}</td><td>${price}</td><td>${p.monthlyUnits.toLocaleString("en-US")}</td><td>${p.backgroundWork ? "Yes" : "No"}</td></tr>`;
  }).join("");
  return page(
    "Plans",
    `<h1>Stockroom plans</h1>
<p>Every company starts on Free. Usage is counted in units per calendar month (UTC): an ordinary request is 1 unit, a search by meaning 3, a bulk import 5 per 100 rows, and a sales report 10 per month it covers.</p>
<table><thead><tr><th>Plan</th><th>Price</th><th>Units per month</th><th>Imports and reports</th></tr></thead><tbody>${rows}</tbody></table>
<p>To upgrade, a company owner or admin asks the assistant to upgrade the plan. Payment happens on Stripe's own page, never inside the chat.</p>
<p class="muted">Test mode: no real money moves on this bootcamp server.</p>`,
    "",
  );
}

/** Where Stripe sends the person after paying. The plan changes only when Stripe's webhook confirms it. */
function billingDonePage(): Response {
  return page(
    "Payment received",
    `<h1>Thank you</h1>
<p>Stripe has your payment. Your company's plan changes as soon as Stripe confirms it to Stockroom, usually within a few seconds.</p>
<p>Go back to your AI app and ask for your plan (get_my_plan) to see it.</p>`,
    "",
  );
}

/** Returns the page for a path, or undefined if the path is not one of ours. */
export function renderPage(pathname: string): Response | undefined {
  switch (pathname) {
    case "/accept-invitation":
      return acceptInvitationPage();
    case "/sign-in":
      return signInPage();
    case "/select-company":
      return selectCompanyPage();
    case "/consent":
      return consentPage();
    case "/plans":
      return plansPage();
    case "/billing/done":
      return billingDonePage();
    default:
      return undefined;
  }
}
