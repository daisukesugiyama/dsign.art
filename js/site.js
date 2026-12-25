/* D.sign — Site Shell (2-language JP/EN, scroll state, mobile drawer, viewer surface toggle, legacy SW cleanup) */
(function () {
  "use strict";

  const LANGS = ["ja", "en"];

  function setLang(lang) {
    if (!LANGS.includes(lang)) lang = "ja";
    const root = document.documentElement;
    root.dataset.lang = lang;
    root.lang = lang;
    try {
      localStorage.setItem("dsign-lang", lang);
    } catch (_e) {}

    document.querySelectorAll(".lang-switch button[data-set]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.set === lang));
    });

    const titleAttr = root.getAttribute("data-title-" + lang);
    if (titleAttr) document.title = titleAttr;

    document.querySelectorAll("[data-label-" + lang + "]").forEach((el) => {
      const val = el.getAttribute("data-label-" + lang);
      if (val) el.setAttribute("aria-label", val);
    });

    document.dispatchEvent(new CustomEvent("dsign:lang", { detail: { lang } }));
  }

  function initLang() {
    const initial = document.documentElement.dataset.lang || "ja";
    setLang(initial);
    document.querySelectorAll(".lang-switch button[data-set]").forEach((btn) => {
      btn.addEventListener("click", () => setLang(btn.dataset.set));
    });
  }

  function initScrollState() {
    const update = () => {
      const scrolled = window.scrollY > Math.min(window.innerHeight * 0.38, 320);
      document.body.classList.toggle("is-scrolled", scrolled);
    };
    window.addEventListener("scroll", update, { passive: true });
    update();
  }

  function initMobileDrawer() {
    const btn = document.getElementById("menu-btn");
    const drawer = document.getElementById("mobile-drawer");
    if (!btn || !drawer) return;

    const close = () => {
      document.body.classList.remove("menu-open");
      btn.setAttribute("aria-expanded", "false");
    };
    const toggle = () => {
      const open = !document.body.classList.contains("menu-open");
      document.body.classList.toggle("menu-open", open);
      btn.setAttribute("aria-expanded", String(open));
    };

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggle();
    });
    drawer.querySelectorAll("a").forEach((a) => a.addEventListener("click", close));
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
    });
  }

  function initSurfaceToggle() {
    const viewer = document.querySelector("[data-viewer]");
    const btn = document.querySelector("[data-surface-toggle]");
    if (!viewer || !btn) return;
    const label = btn.querySelector("[data-surface-label]");

    btn.addEventListener("click", () => {
      const paper = !viewer.classList.contains("is-paper");
      viewer.classList.toggle("is-paper", paper);
      btn.setAttribute("aria-pressed", String(paper));
      if (label) {
        label.textContent = paper ? "BG: PAPER" : "BG: DARK";
      }
    });
  }

  function cleanupLegacyServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        regs.forEach((reg) => {
          if (reg.active && reg.active.scriptURL && reg.active.scriptURL.includes("sw.js")) {
            reg.unregister().catch(() => {});
          }
        });
      })
      .catch(() => {});
  }

  document.addEventListener("DOMContentLoaded", () => {
    initLang();
    initScrollState();
    initMobileDrawer();
    initSurfaceToggle();
    cleanupLegacyServiceWorker();
  });
})();
