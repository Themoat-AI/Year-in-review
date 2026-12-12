// Optional accounts: sign in to keep your name and your offices. Nothing in the app requires it.
import { $, avatar, dialog, esc, session, setMe, toast } from "./lib.js";

const announce = () => window.dispatchEvent(new Event("session"));

// Close the account menu on any click outside it.
document.addEventListener("click", (e) => {
  const menu = $("#acct-menu");
  if (menu && !menu.hidden && !e.target.closest?.(".acct")) {
    menu.hidden = true;
    $("#acct-btn")?.setAttribute("aria-expanded", "false");
  }
});

export async function loadSession() {
  try {
    const r = await fetch("/api/auth/me");
    const d = await r.json();
    session.user = d.user || null;
    session.offices = d.offices || [];
    if (session.user) setMe(session.user.name);
  } catch {
    /* stay signed out */
  }
  paintAccount();
  announce();
}

export function paintAccount() {
  const box = $("#account");
  if (!box) return;
  const u = session.user;
  if (!u) {
    box.innerHTML = `<button class="btn ghost" id="signin">Sign in</button>`;
    $("#signin").onclick = () => openAuth("signin");
    return;
  }
  box.innerHTML = `<div class="acct">
      <button class="acct-btn" id="acct-btn" aria-haspopup="menu" aria-expanded="false">${avatar(u.name, { size: 28 })}<span>${esc(u.name)}</span></button>
      <div class="acct-menu glass" id="acct-menu" role="menu" hidden>
        <p class="muted small">${esc(u.email)}</p>
        ${session.offices.slice(0, 6).map((o) => `<a role="menuitem" href="/w/${esc(o.id)}" data-link>🏢 ${esc(o.name)}</a>`).join("")}
        <a role="menuitem" href="/" data-link>＋ New office</a>
        <button role="menuitem" id="signout">Sign out</button>
      </div>
    </div>`;
  const btn = $("#acct-btn"), menu = $("#acct-menu");
  const toggle = (open) => {
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
  };
  btn.onclick = (e) => {
    e.stopPropagation();
    toggle(menu.hidden);
  };
  menu.onclick = () => toggle(false);
  $("#signout").onclick = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    session.user = null;
    session.offices = [];
    paintAccount();
    announce();
    toast("Signed out. Everything still works without an account.");
  };
}

/** Sign in / create account. Pass the current office id so signing up also gives you a desk there. */
export function openAuth(mode = "signin") {
  const office = location.pathname.match(/^\/w\/([a-z0-9-]+)/)?.[1];
  const d = dialog(`
    <form class="dlg-form" id="auth-form" novalidate>
      <div class="seg auth-seg" role="tablist">
        <button type="button" data-m="signin" role="tab">Sign in</button>
        <button type="button" data-m="signup" role="tab">Create account</button>
      </div>
      <h2 id="auth-title"></h2>
      <p class="muted small" id="auth-sub"></p>
      <label data-only="signup">Your name<input name="name" maxlength="40" autocomplete="name" /></label>
      <label>Email<input name="email" type="email" maxlength="200" autocomplete="email" required /></label>
      <label>Password<input name="password" type="password" minlength="8" maxlength="200" required /></label>
      <p class="bad-text small" id="auth-err" hidden></p>
      <div class="dlg-actions">
        <button type="button" class="btn ghost" id="auth-cancel">Not now</button>
        <button class="btn primary" id="auth-go"></button>
      </div>
    </form>`);
  const form = $("#auth-form", d);
  const set = (m) => {
    mode = m;
    d.querySelectorAll(".auth-seg button").forEach((b) => {
      b.classList.toggle("on", b.dataset.m === m);
      b.setAttribute("aria-selected", String(b.dataset.m === m));
    });
    d.querySelectorAll("[data-only]").forEach((el) => (el.hidden = el.dataset.only !== m));
    $("#auth-title", d).textContent = m === "signin" ? "Welcome back" : "Keep your desk";
    $("#auth-sub", d).textContent = m === "signin"
      ? "Your offices and name follow you to any device."
      : "Optional: the office works without an account. One gives you a saved identity and a list of your offices.";
    $("#auth-go", d).textContent = m === "signin" ? "Sign in" : "Create account";
    form.password.autocomplete = m === "signin" ? "current-password" : "new-password";
    $("#auth-err", d).hidden = true;
  };
  d.querySelectorAll(".auth-seg button").forEach((b) => (b.onclick = () => set(b.dataset.m)));
  $("#auth-cancel", d).onclick = () => d.close();
  set(mode);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    const go = $("#auth-go", d);
    go.disabled = true;
    try {
      const r = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, workspace: office }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "That didn't work. Try again.");
      session.user = data.user;
      session.offices = data.offices || [];
      setMe(data.user.name);
      d.close();
      paintAccount();
      announce();
      toast(mode === "signin" ? `Welcome back, ${data.user.name}.` : `Account created. Hi, ${data.user.name}!`);
    } catch (err) {
      const el = $("#auth-err", d);
      el.textContent = err.message;
      el.hidden = false;
      go.disabled = false;
    }
  };
}
