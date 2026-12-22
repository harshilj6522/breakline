/* Breakline page motion (GSAP 3.12.5 + ScrollTrigger, loaded before this file).
   1. the logo's switch closes on hover and springs open again
   2. the load-profile chart draws itself once as it comes into view (subtle)
   3. the busbar heat map plays one cycle: a cursor sweeps the 17 minutes and the
      cross-sections take the colour and temperature of that moment, then rest on the hottest point
   Under prefers-reduced-motion nothing runs and the page keeps its finished picture. */
(function () {
  if (!window.gsap) return;
  gsap.registerPlugin(ScrollTrigger);
  const mm = gsap.matchMedia();

  mm.add("(prefers-reduced-motion: no-preference)", () => {
    /* 1. logo switch: rotate the lever about its left terminal until it touches the right one */
    document.querySelectorAll(".nav__logo, .brand").forEach((logo) => {
      const lever = logo.querySelector("svg path");
      if (!lever) return;
      const close = gsap.to(lever, { rotation: 34.6, svgOrigin: "4.5 15.5", duration: 0.28, ease: "back.out(2.2)", paused: true });
      logo.addEventListener("mouseenter", () => close.timeScale(1).play());
      logo.addEventListener("mouseleave", () => close.timeScale(0.6).reverse());
      logo.addEventListener("focus", () => close.play());
      logo.addEventListener("blur", () => close.reverse());
    });

    /* hero circuit: current runs along the wires for a few seconds on load, again on hover */
    const cx = document.querySelector(".cx");
    if (cx) {
      const flow = gsap.fromTo(cx.querySelectorAll(".cx__flow"), { strokeDashoffset: 0 },
        { strokeDashoffset: -240, duration: 6, ease: "power1.inOut" });
      const replay = () => { if (!flow.isActive()) flow.restart(); };
      cx.addEventListener("mouseenter", replay);
      cx.addEventListener("click", replay);   // phones: a tap runs the current again
      new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) replay(); }), { threshold: 0.6 }).observe(cx);
    }

    /* 2. load profile: the line draws, then the over-limit pulses light up. The verdict rows are text and
       never wait on the animation: they are visible from the start, whatever the scroll trigger does */
    const prof = document.querySelector(".prof");
    if (prof) {
      const line = prof.querySelector(".prof__line");
      const len = line.getTotalLength();
      const tl = gsap.timeline({ paused: true });
      tl.fromTo(line, { strokeDasharray: len, strokeDashoffset: len, fillOpacity: 0 },
                      { strokeDashoffset: 0, duration: 1.1, ease: "power2.out", immediateRender: false })
        .to(line, { fillOpacity: 1, duration: 0.3 }, "-=0.2")
        .fromTo(prof.querySelectorAll(".prof__over"), { opacity: 0 }, { opacity: 1, duration: 0.3, stagger: 0.1, immediateRender: false }, "-=0.1");
      ScrollTrigger.create({ trigger: prof, start: "top 90%", once: true, onEnter: () => tl.play(0) });
    }

    /* 3. busbar heat map */
    const bb = document.querySelector(".bb");
    const dataEl = document.getElementById("bb-data");
    if (bb && dataEl) {
      const data = JSON.parse(dataEl.textContent);
      const stops = [[0, [43, 89, 195]], [0.3, [111, 177, 214]], [0.55, [242, 230, 167]], [0.78, [240, 138, 75]], [1, [195, 39, 43]]];
      const LO = 75, HI = 155;
      const colour = (T) => {
        const x = gsap.utils.clamp(0, 1, (T - LO) / (HI - LO));
        for (let i = 1; i < stops.length; i++) {
          const [a, ca] = stops[i - 1], [b, cb] = stops[i];
          if (x <= b) { const f = (x - a) / (b - a); return `rgb(${ca.map((v, k) => Math.round(v + (cb[k] - v) * f)).join(",")})`; }
        }
        return "rgb(195,39,43)";
      };
      /* the cross-sections: bars 1 to 3 are one rect each, the last is a pair */
      const rects = [...bb.querySelectorAll(".bb__xs rect")];
      const groups = [[rects[0]], [rects[1]], [rects[2]], [rects[3], rects[4]]];
      const labels = [...bb.querySelectorAll(".bb__pk")];
      const sub = bb.querySelector(".bb__sub");
      const subText = sub.textContent;
      /* the cursor over the map: x from 84 to 560 in the map's own units, over the four rows */
      const map = bb.querySelector(".bb__map");
      const NS = "http://www.w3.org/2000/svg";
      const cursor = document.createElementNS(NS, "path");
      cursor.setAttribute("d", "M84 -3V117");
      cursor.setAttribute("class", "bb__cursor");
      cursor.style.opacity = 0;
      map.appendChild(cursor);
      const n = data[0].s.length;
      const state = { p: 0 };
      const render = () => {
        const i = Math.min(n - 1, Math.round(state.p * (n - 1)));
        data.forEach((bar, k) => {
          const T = bar.s[i];
          groups[k].forEach((r) => r && r.setAttribute("fill", colour(T)));
          if (labels[k]) labels[k].textContent = `${Math.round(T)} °C`;
        });
        gsap.set(cursor, { x: state.p * 476 });
        sub.textContent = `Cross-section to scale, at ${Math.round(state.p * 17)} min of the cycle`;
      };
      /* the finished picture as the page draws it, restored exactly after each play */
      const restFill = rects.map((r) => r.getAttribute("fill"));
      const restText = labels.map((l) => l.textContent);
      const rest = () => {
        rects.forEach((r, i) => r.setAttribute("fill", restFill[i]));
        labels.forEach((l, i) => { l.textContent = restText[i]; });
        sub.textContent = subText;
        gsap.to(cursor, { opacity: 0, duration: 0.3 });
      };
      const play = gsap.timeline({ paused: true, onComplete: rest })
        .set(cursor, { opacity: 1 })
        .fromTo(state, { p: 0 }, { p: 1, duration: 4.5, ease: "none", onUpdate: render });
      ScrollTrigger.create({ trigger: bb, start: "top 70%", once: true, onEnter: () => play.restart() });
      bb.addEventListener("mouseenter", () => { if (!play.isActive()) play.restart(); });
      return () => { rest(); cursor.remove(); };
    }
  });
})();
