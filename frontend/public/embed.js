/*!
 * Plan To Travel — "Plan with AI" website launcher.
 *
 * Add to any page on your travel agency's website:
 *
 *   <script src="https://YOUR-PLANNER-HOST/embed.js"
 *           data-agency="your-agency-slug"
 *           data-color="#d6136c"
 *           data-label="Plan with AI"
 *           data-position="right" async></script>
 *
 * It adds a floating button that opens your branded AI trip planner (with
 * the Flights / Hotels / Packages tabs) in a panel — no other setup needed.
 * data-agency identifies your agency; it is safe to publish. Newly-copied
 * embeds use your agency's readable URL slug (e.g. "sunshine") — an older
 * embed using the old public_key form (starts with "pk_") still works
 * unchanged, detected automatically below.
 */
(function () {
  "use strict";
  var script = document.currentScript;
  if (!script || window.__planToTravelLauncher) return;
  window.__planToTravelLauncher = true;

  var agency = script.getAttribute("data-agency");
  if (!agency) {
    console.warn("[Plan To Travel] embed.js: missing data-agency attribute.");
    return;
  }
  // The old form (a public_key, always prefixed "pk_") used ?agency=;
  // the newer, human-readable slug form uses ?agy= — both resolve to the
  // same agency server-side (see routers/public.py's /context).
  var isLegacyKey = agency.slice(0, 3) === "pk_";
  var color = /^#[0-9a-f]{6}$/i.test(script.getAttribute("data-color") || "")
    ? script.getAttribute("data-color")
    : "#d6136c";
  var label = script.getAttribute("data-label") || "Plan with AI";
  var side = script.getAttribute("data-position") === "left" ? "left" : "right";
  var origin;
  try {
    origin = new URL(script.src).origin;
  } catch (e) {
    return;
  }
  var plannerUrl = origin + "/?" + (isLegacyKey ? "agency" : "agy") + "=" + encodeURIComponent(agency);

  var css =
    ".ptt-launcher{position:fixed;bottom:20px;" + side + ":20px;z-index:2147483000;display:flex;align-items:center;gap:8px;" +
    "padding:12px 18px;border:0;border-radius:999px;background:" + color + ";color:#fff;font:600 14px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;" +
    "box-shadow:0 10px 30px rgba(0,0,0,.22);cursor:pointer;transition:transform .15s ease,box-shadow .15s ease}" +
    ".ptt-launcher:hover{transform:translateY(-2px);box-shadow:0 14px 34px rgba(0,0,0,.28)}" +
    ".ptt-launcher svg{width:18px;height:18px}" +
    ".ptt-panel{position:fixed;bottom:84px;" + side + ":20px;z-index:2147483001;width:420px;height:min(720px,calc(100vh - 110px));" +
    "background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.3);opacity:0;transform:translateY(12px) scale(.98);" +
    "pointer-events:none;transition:opacity .18s ease,transform .18s ease}" +
    ".ptt-panel.ptt-open{opacity:1;transform:none;pointer-events:auto}" +
    ".ptt-panel iframe{width:100%;height:100%;border:0;display:block}" +
    ".ptt-close{position:absolute;top:10px;right:10px;z-index:2;width:30px;height:30px;border:0;border-radius:999px;" +
    "background:rgba(0,0,0,.55);color:#fff;font:600 16px/30px system-ui,sans-serif;cursor:pointer}" +
    "@media (max-width:640px){.ptt-panel{inset:0;width:auto;height:auto;border-radius:0;bottom:0;" + side + ":0}}";

  var style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  var button = document.createElement("button");
  button.type = "button";
  button.className = "ptt-launcher";
  button.setAttribute("aria-expanded", "false");
  button.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/></svg>';
  var text = document.createElement("span");
  text.textContent = label;
  button.appendChild(text);

  var panel = null;

  function open() {
    if (!panel) {
      panel = document.createElement("div");
      panel.className = "ptt-panel";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", label);
      var close = document.createElement("button");
      close.type = "button";
      close.className = "ptt-close";
      close.setAttribute("aria-label", "Close planner");
      close.textContent = "×";
      close.addEventListener("click", hide);
      var frame = document.createElement("iframe");
      frame.src = plannerUrl;
      frame.title = label;
      frame.allow = "clipboard-write";
      panel.appendChild(close);
      panel.appendChild(frame);
      document.body.appendChild(panel);
      // next frame so the CSS transition runs
      requestAnimationFrame(function () {
        panel.classList.add("ptt-open");
      });
    } else {
      panel.classList.add("ptt-open");
    }
    button.setAttribute("aria-expanded", "true");
  }

  function hide() {
    if (panel) panel.classList.remove("ptt-open");
    button.setAttribute("aria-expanded", "false");
  }

  button.addEventListener("click", function () {
    if (panel && panel.classList.contains("ptt-open")) hide();
    else open();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") hide();
  });

  function mount() {
    document.body.appendChild(button);
  }
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount);
})();
