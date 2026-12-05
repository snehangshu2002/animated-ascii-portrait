// Home screen UI: the ASCII decode text animation and the glass top bar.
// Plain script, no libraries, so it also runs when the page is opened from disk.
(() => {
  "use strict";

  const welcome = document.getElementById("welcome");
  if (!welcome) return;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const GLYPHS = "!<>-_\\/[]{}=+*^?#%@$&01";     // same set the portrait's ASCII mode scrambles with
  const glyph = () => GLYPHS[(Math.random() * GLYPHS.length) | 0];

  // ---------- ASCII decode ----------
  // Every letter of a [data-decode] heading flickers through code characters, then settles,
  // left to right, like the portrait decoding. Letters are wrapped once; words are kept whole
  // so lines still wrap normally, and nested tags (the italic <em>) are preserved.
  function prepare(el) {
    if (el._decode) return el._decode;
    el.setAttribute("aria-label", el.textContent.replace(/\s+/g, " ").trim());
    const chars = [];
    const walk = (node) => {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === Node.ELEMENT_NODE) { walk(child); continue; }
        if (child.nodeType !== Node.TEXT_NODE) continue;
        const frag = document.createDocumentFragment();
        for (const part of child.textContent.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
          const word = document.createElement("span");
          word.className = "dc-word";
          word.setAttribute("aria-hidden", "true");
          for (const ch of part) {
            const c = document.createElement("span");
            c.className = "dc-char";
            c.textContent = ch;
            c.dataset.ch = ch;
            word.appendChild(c);
            chars.push(c);
          }
          frag.appendChild(word);
        }
        child.replaceWith(frag);
      }
    };
    walk(el);
    el._decode = { chars, raf: 0, running: false };
    return el._decode;
  }

  function decode(el) {
    if (reduceMotion || !el) return;
    const d = prepare(el);
    cancelAnimationFrame(d.raf);
    const { chars } = d;
    const step = Math.min(34, 1000 / chars.length);   // ms between letters; long lines finish in ~1s
    const hold = 300;                                  // ms each letter scrambles before settling

    // Lock each letter's width first, so swapping in narrower code glyphs never reflows the line.
    for (const c of chars) { c.textContent = c.dataset.ch; c.classList.remove("is-scrambling", "is-waiting"); c.style.width = ""; }
    const widths = chars.map((c) => c.getBoundingClientRect().width);
    chars.forEach((c, i) => { c.style.width = `${widths[i]}px`; c.classList.add("is-scrambling", "is-waiting"); c.textContent = glyph(); });

    d.running = true;
    const t0 = performance.now();
    let lastSwap = 0;
    const tick = (now) => {
      const t = now - t0;
      const swap = now - lastSwap > 50;
      if (swap) lastSwap = now;
      let done = true;
      for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        if (!c.classList.contains("is-scrambling")) continue;
        const start = i * step;
        if (t >= start + hold) {
          c.textContent = c.dataset.ch;
          c.classList.remove("is-scrambling", "is-waiting");
          c.style.width = "";
          continue;
        }
        done = false;
        if (t >= start) c.classList.remove("is-waiting");
        if (swap) c.textContent = glyph();
      }
      if (done) { d.running = false; return; }
      d.raf = requestAnimationFrame(tick);
    };
    d.raf = requestAnimationFrame(tick);
  }

  const decoders = [...welcome.querySelectorAll("[data-decode]")];
  const headline = welcome.querySelector("h1[data-decode]");
  const brand = welcome.querySelector(".brand-name[data-decode]");

  // Measure with the real fonts, or the locked widths would be wrong once they load.
  const fontsReady = document.fonts && document.fonts.ready
    ? Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))])
    : Promise.resolve();

  fontsReady.then(() => {
    decoders.forEach(prepare);
    if (!welcome.hidden) {
      decode(brand);
      setTimeout(() => decode(headline), 180);
    }

    // Section headings decode each time they scroll into view.
    const inView = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting && !e.target._seen) { e.target._seen = true; decode(e.target); }
        if (!e.isIntersecting) e.target._seen = false;
      }
    }, { root: welcome, threshold: 0.6 });
    decoders.filter((el) => el !== headline && el !== brand).forEach((el) => inView.observe(el));

    // Hovering the headline or the name replays it.
    for (const el of [headline, brand]) {
      if (!el) continue;
      const host = el.closest("a") || el;
      host.addEventListener("pointerenter", () => { if (!el._decode.running) decode(el); });
    }
  });

  // ---------- Glass top bar ----------
  const topbar = document.getElementById("topbar");
  if (!topbar) return;
  let queued = false;
  const update = () => {
    queued = false;
    const max = welcome.scrollHeight - welcome.clientHeight;
    const p = max > 0 ? welcome.scrollTop / max : 0;
    topbar.style.setProperty("--progress", p.toFixed(4));
    topbar.classList.toggle("is-scrolled", welcome.scrollTop > 8);
  };
  welcome.addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(update); } }, { passive: true });
  window.addEventListener("resize", update);
  update();

  // Highlight the link of the screen in the middle of the viewport.
  const links = [...topbar.querySelectorAll(".topnav a[data-section]")];
  const setActive = (id) => links.forEach((a) => {
    if (a.dataset.section === id) a.setAttribute("aria-current", "true");
    else a.removeAttribute("aria-current");
  });
  const sectionSpy = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) setActive(e.target.id);
  }, { root: welcome, rootMargin: "-45% 0px -50% 0px" });
  for (const a of links) {
    const target = document.getElementById(a.dataset.section);
    if (target) sectionSpy.observe(target);
  }
  setActive("hero");
})();
