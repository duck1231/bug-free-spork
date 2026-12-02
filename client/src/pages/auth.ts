import { api, chooseComputer, inAndroidApp, shellServer, signIn, signInWithProvider } from "../api";
import type { Page } from "../components";
import { h } from "../ui";

function loadScript(src: string): Promise<void> {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => res();
    s.onerror = () => rej(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

export function authPage(onDone: () => void): Page {
  let mode: "login" | "register" = "login";
  const err = h("div", { class: "error", role: "alert" });
  const email = h("input", { type: "email", autocomplete: "email", required: true, placeholder: "you@example.com" });
  const password = h("input", { type: "password", autocomplete: "current-password", required: true, minLength: 10 });
  const name = h("input", { type: "text", autocomplete: "nickname", placeholder: "Optional" });
  const nameField = h("label", { class: "field", style: { display: "none" } }, h("span", null, "Display name"), name);
  const submit = h("button", { class: "btn primary big", type: "submit", style: { width: "100%" } }, "Sign in");
  const switchBtn = h("button", { class: "btn", type: "button", style: { width: "100%" } }, "Create an account");
  const providers = h("div", { class: "stack" });

  const setMode = (m: typeof mode) => {
    mode = m;
    submit.textContent = m === "login" ? "Sign in" : "Create account";
    switchBtn.textContent = m === "login" ? "Create an account" : "I already have an account";
    nameField.style.display = m === "register" ? "" : "none";
    password.autocomplete = m === "login" ? "current-password" : "new-password";
    err.textContent = "";
  };
  switchBtn.onclick = () => setMode(mode === "login" ? "register" : "login");

  const form = h("form", { class: "stack", onsubmit: async (e: Event) => {
    e.preventDefault();
    err.textContent = "";
    submit.disabled = true;
    try {
      await signIn(mode, email.value.trim(), password.value, name.value.trim() || undefined);
      onDone();
    } catch (x: any) {
      err.textContent = x.message;
    } finally {
      submit.disabled = false;
    }
  } },
    h("label", { class: "field" }, h("span", null, "Email"), email),
    h("label", { class: "field" }, h("span", null, "Password"), password),
    nameField, err, submit);

  // Google / Apple buttons appear only when the server has client IDs configured.
  api("GET", "/api/config").then(async (cfg) => {
    if (cfg.googleClientId) {
      try {
        await loadScript("https://accounts.google.com/gsi/client");
        const g = (window as any).google;
        g.accounts.id.initialize({
          client_id: cfg.googleClientId,
          callback: async (r: any) => {
            try { await signInWithProvider("google", r.credential); onDone(); } catch (x: any) { err.textContent = x.message; }
          },
        });
        const slot = h("div", { style: { display: "flex", justifyContent: "center" } });
        providers.appendChild(slot);
        g.accounts.id.renderButton(slot, { theme: "filled_black", size: "large", shape: "pill", width: 320, text: "continue_with" });
      } catch { /* blocked by an extension or offline */ }
    }
    if (cfg.appleClientId) {
      providers.appendChild(h("button", { class: "btn big", type: "button", style: { width: "100%", background: "#000" }, onclick: async () => {
        try {
          await loadScript("https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js");
          const A = (window as any).AppleID;
          A.auth.init({ clientId: cfg.appleClientId, scope: "name email", redirectURI: location.origin + "/", usePopup: true });
          const r = await A.auth.signIn();
          await signInWithProvider("apple", r.authorization.id_token);
          onDone();
        } catch (x: any) {
          if (x?.error !== "popup_closed_by_user") err.textContent = x?.message ?? "Apple sign-in failed";
        }
      } }, " Continue with Apple"));
    }
    if (cfg.googleClientId || cfg.appleClientId) providers.prepend(h("div", { class: "small muted", style: { textAlign: "center" } }, "or"));
  }).catch(() => {});

  return {
    el: h("div", { class: "auth fade-in" },
      h("div", { class: "logo" }, h("img", { src: "/icon.svg", alt: "" }), h("b", null, "GameBridge")),
      h("p", { class: "muted" }, "Play the games on your PC from your phone, tablet, TV or browser — at home or on the go."),
      h("div", { class: "card stack" }, form, switchBtn, providers),
      inAndroidApp ? h("p", { class: "small muted", style: { textAlign: "center" } }, `Connected to ${(shellServer || location.origin).replace(/^https?:\/\//, "")} · `,
        h("a", { href: "#", onclick: (e: Event) => { e.preventDefault(); chooseComputer(); } }, "change")) : null),
  };
}
