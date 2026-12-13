/* Optional motion and status layer. The app remains usable if CDNs are offline. */
"use strict";
(() => {
  const $ = selector => document.querySelector(selector);
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const apiRoot = "";

  const actions = $(".top-actions");
  if (actions && $("#view-desk") && !$(".about-link")) {
    const link = document.createElement("a");
    link.href = "about.html";
    link.className = "about-link";
    link.textContent = "About";
    actions.prepend(link);
  }

  fetch(`${apiRoot}/api/health`).then(response => {
    if (!response.ok) throw new Error("Backend is not available");
    return response.json();
  }).then(status => {
    const badge = $("#modeBadge");
    if (badge) badge.textContent = status.mode === "live" ? "Live AI" : "Demo mode";
    const note = $("#view-mentor .fine");
    if (note && status.mode === "live") {
      note.textContent = "AI suggestions can be wrong. Review explanations and test code yourself.";
    }
  }).catch(() => {
    const badge = $("#modeBadge");
    if (badge) badge.textContent = "Demo mode · start Flask";
  });

  if (reducedMotion) return;

  const loadScript = src => new Promise(resolve => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.append(script);
  });
  const addStyle = href => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.append(link);
  };
  addStyle("https://cdnjs.cloudflare.com/ajax/libs/animate.css/4.1.1/animate.min.css");

  Promise.all([
    loadScript("https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js"),
    loadScript("https://cdn.jsdelivr.net/npm/rough-notation@0.5.1/lib/rough-notation.iife.js"),
    loadScript("https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/dist/confetti.browser.js"),
  ]).then(async () => {
    const bar = document.createElement("div");
    bar.className = "progress-pen";
    const dot = document.createElement("div");
    dot.className = "pen-cursor";
    document.body.append(bar, dot);
    const updateProgress = () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      bar.style.transform = `scaleX(${max > 0 ? scrollY / max : 0})`;
    };
    addEventListener("scroll", updateProgress, { passive: true });
    addEventListener("pointermove", event => {
      dot.style.translate = `${event.clientX}px ${event.clientY}px`;
    }, { passive: true });

    const rise = (nodes, extra = {}) => {
      if (window.gsap && nodes.length) {
        window.gsap.from(nodes, { y: 14, autoAlpha: 0, duration: .4, stagger: .05, ease: "power2.out", clearProps: "all", ...extra });
      } else {
        nodes.forEach((node, index) => {
          node.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "translateY(0)" }], { duration: 260, delay: index * 35, easing: "ease-out" });
        });
      }
    };
    const celebrate = () => window.confetti && window.confetti({
      particleCount: 90, spread: 70, origin: { y: .68 }, colors: ["#2447d6", "#d3232f", "#ffe34d"],
    });
    const observeChildren = (selector, callback) => {
      const node = $(selector);
      if (node) new MutationObserver(() => callback(node)).observe(node, { childList: true });
    };

    if (document.fonts) await document.fonts.ready;
    const heading = $("#view-desk h1, .about h1");
    if (window.RoughNotation && heading && heading.offsetParent) {
      const span = document.createElement("span");
      span.textContent = heading.textContent;
      heading.replaceChildren(span);
      window.RoughNotation.annotate(span, { type: "underline", color: "#d3232f", strokeWidth: 3, multiline: true }).show();
    }

    document.querySelectorAll(".view").forEach(view => {
      new MutationObserver(() => {
        if (!view.hidden) rise([...view.children].filter(child => !child.hidden));
      }).observe(view, { attributes: true, attributeFilter: ["hidden"] });
    });
    rise([...document.querySelectorAll(".view:not([hidden]) .stuck li")]);
    observeChildren("#grade", node => {
      const score = node.querySelector("strong");
      if (!score) return;
      const target = Number(score.textContent);
      if (window.gsap) {
        const value = { count: 0 };
        window.gsap.to(value, { count: target, duration: .7, onUpdate: () => { score.textContent = Math.round(value.count); } });
      }
      if (target === 100) celebrate();
    });
    observeChildren("#pane-marked", node => rise([...node.children], { x: -18, y: 0 }));
    observeChildren("#explanation", node => rise([...node.children]));
    observeChildren("#chat", node => {
      node.querySelectorAll(".msg:not([data-animated])").forEach(message => {
        message.dataset.animated = "true";
        message.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "translateY(0)" }], { duration: 260, easing: "ease-out" });
      });
    });
    observeChildren("#history", node => rise([...node.children]));
    observeChildren("#quiz", node => {
      rise([...node.querySelectorAll("h2, pre, .option")]);
      const score = node.querySelector("h2")?.textContent.match(/You got (\d+) of (\d+)/);
      if (score && score[1] === score[2]) celebrate();
    });
    const sections = document.querySelectorAll(".about section");
    if (sections.length && "IntersectionObserver" in window) {
      const observer = new IntersectionObserver(entries => entries.forEach(entry => {
        if (entry.isIntersecting) { rise([...entry.target.children]); observer.unobserve(entry.target); }
      }), { threshold: .25 });
      sections.forEach(section => observer.observe(section));
    }
  });
})();
