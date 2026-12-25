import "./style.css";

const icon = (name) => {
  const paths = {
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="m16 8 5-5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    chart: '<path d="M4 19V5M4 19h16M8 15l3-4 3 2 5-7"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>'
  };
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths[name] ?? paths.arrow}</svg>`;
};

const services = [
  {
    number: "01",
    title: "Enquiry response",
    copy: "Make it easier to respond quickly, consistently and professionally when a potential customer gets in touch."
  },
  {
    number: "02",
    title: "Quotation follow-through",
    copy: "Give every quote a clear next step, a sensible follow-up rhythm and an owner responsible for moving it forward."
  },
  {
    number: "03",
    title: "Customer retention",
    copy: "Create dependable check-ins and renewal conversations so good customers do not quietly drift away."
  },
  {
    number: "04",
    title: "Referral opportunities",
    copy: "Build a repeatable way to ask for introductions and turn positive customer experiences into new conversations."
  }
];

const steps = [
  ["01", "Map the journey", "We look at how enquiries arrive, how they are handled and what happens after a quote is sent."],
  ["02", "Find the friction", "We identify the points where delays, unclear ownership or inconsistent follow-up can cost you work."],
  ["03", "Prioritise the fixes", "You receive a practical, ordered action plan based on impact, effort and what your team can realistically adopt."]
];

const faqs = [
  ["Who is COVERT PULSE for?", "We are starting with owner-led cleaning contractors and other service businesses where enquiries, quotations and repeat work need a more dependable process."],
  ["Do you replace our existing software?", "Not by default. The first step is to understand the tools and habits you already use. We look for practical improvements before recommending new software or subscriptions."],
  ["Do you guarantee more sales?", "No responsible provider can promise a result without understanding your starting point, market and execution. We focus on identifying measurable process improvements and agreeing how progress will be checked."],
  ["What happens after the diagnostic?", "You receive prioritised findings and recommended next steps. If implementation support is useful, we can discuss a separate, clearly scoped piece of work. There is no obligation to proceed."],
  ["Do you only work with cleaning companies?", "No. Cleaning contractors are our initial focus, not our permanent limit. Our broader approach is designed for service businesses with similar sales and customer-management challenges."]
];

document.querySelector("#app").innerHTML = `
  <div class="site-shell">
    <div class="announcement"><span class="pulse-dot"></span><span>Practical commercial improvement for service businesses</span><span class="announcement-tag">UK · Initial focus: cleaning contractors</span></div>
    <header class="header">
      <a class="brand" href="#top" aria-label="COVERT PULSE home">
        <span class="brand-mark">${icon("pulse")}</span>
        <span class="brand-wordmark">COVERT<span>PULSE</span></span>
      </a>
      <button class="menu-toggle" aria-label="Open navigation" aria-expanded="false">${icon("menu")}</button>
      <nav class="nav" aria-label="Main navigation">
        <a href="#approach">Our approach</a>
        <a href="#what-we-fix">What we improve</a>
        <a href="#who-its-for">Who it's for</a>
        <a class="nav-cta" href="#diagnostic">Explore the diagnostic ${icon("arrow")}</a>
      </nav>
    </header>

    <main id="top">
      <section class="hero section-wrap">
        <div class="hero-copy">
          <div class="eyebrow"><span class="eyebrow-line"></span> REVENUE RECOVERY · SALES SYSTEMS · CUSTOMER GROWTH</div>
          <h1>Good work shouldn't get lost <em>between the enquiry and the yes.</em></h1>
          <p class="hero-lede">COVERT PULSE helps service businesses find the gaps in their enquiry, quotation and customer follow-up processes — then gives them a practical plan to close them.</p>
          <div class="hero-actions">
            <a class="button button-primary" href="#diagnostic">Explore the revenue diagnostic ${icon("arrow")}</a>
            <a class="text-link" href="#approach">See how it works <span>↓</span></a>
          </div>
          <div class="hero-proof">
            <div class="proof-icon">${icon("check")}</div>
            <p><strong>Built around your actual operation.</strong><br><span>No generic growth hacks. No unnecessary software for its own sake.</span></p>
          </div>
        </div>
        <div class="hero-visual" aria-label="Illustration of a business enquiry moving through a clear follow-up process">
          <div class="visual-grid"></div>
          <div class="visual-topline"><span>THE OPPORTUNITY FLOW</span><span class="live-indicator">PROCESS VIEW</span></div>
          <div class="flow-card flow-card-one">
            <span class="flow-icon">${icon("target")}</span><div><small>NEW OPPORTUNITY</small><strong>Enquiry received</strong></div><span class="flow-index">01</span>
          </div>
          <div class="flow-connector"><span></span></div>
          <div class="flow-card flow-card-two">
            <span class="flow-icon">${icon("clock")}</span><div><small>CONSISTENT ACTION</small><strong>Response & follow-up</strong></div><span class="flow-index">02</span>
          </div>
          <div class="flow-connector"><span></span></div>
          <div class="flow-card flow-card-three">
            <span class="flow-icon">${icon("chart")}</span><div><small>VISIBLE OUTCOME</small><strong>Decision & next step</strong></div><span class="flow-index">03</span>
          </div>
          <div class="visual-foot"><span class="visual-foot-mark">${icon("pulse")}</span><span>MAKE EVERY OPPORTUNITY VISIBLE.</span><span class="visual-foot-line"></span></div>
          <div class="orbit orbit-one"></div><div class="orbit orbit-two"></div>
        </div>
        <div class="hero-bottomline"><span>01 / THE OPPORTUNITY</span><span>TURN GOOD INTENTIONS INTO A REPEATABLE PROCESS</span><span>SCROLL TO EXPLORE ↓</span></div>
      </section>

      <section class="signal-strip" aria-label="COVERT PULSE principles">
        <div><span>01</span> FIND THE LEAKS</div><i></i><div><span>02</span> FIX THE PROCESS</div><i></i><div><span>03</span> VERIFY THE CHANGE</div><i></i><div><span>04</span> IMPROVE CONTINUOUSLY</div>
      </section>

      <section class="section section-light" id="approach">
        <div class="section-wrap split-section">
          <div class="section-intro">
            <div class="eyebrow dark"><span class="eyebrow-line"></span> THE REAL PROBLEM</div>
            <h2>It isn't always a shortage of leads. Sometimes it's what happens <em>next.</em></h2>
          </div>
          <div class="section-body">
            <p class="body-lede">A new enquiry comes in. The team is busy. A quote goes out. The customer says they'll think about it. Then the day moves on.</p>
            <p>Small gaps in everyday processes can add up: a slow response here, an untracked quote there, a customer nobody remembered to call. COVERT PULSE helps make those gaps visible and gives your team a workable way to address them.</p>
            <div class="insight-note"><span class="note-symbol">${icon("pulse")}</span><p><strong>Clarity before complexity.</strong><br>We start by understanding the process you have — not selling you a pile of tools you may not need.</p></div>
          </div>
        </div>
      </section>

      <section class="section section-dark" id="what-we-fix">
        <div class="section-wrap">
          <div class="section-heading">
            <div><div class="eyebrow"><span class="eyebrow-line"></span> WHERE WE LOOK</div><h2>Four places to make<br><em>good work go further.</em></h2></div>
            <p>We focus on the moments that connect a first conversation to a lasting customer relationship.</p>
          </div>
          <div class="service-grid">
            ${services.map(item => `<article class="service-card"><div class="service-card-top"><span>${item.number}</span><span class="service-icon">${icon("arrow")}</span></div><h3>${item.title}</h3><p>${item.copy}</p><div class="card-rule"></div><span class="card-caption">PRACTICAL PROCESS IMPROVEMENT</span></article>`).join("")}
          </div>
        </div>
      </section>

      <section class="section section-paper" id="who-its-for">
        <div class="section-wrap audience-layout">
          <div class="audience-main">
            <div class="eyebrow dark"><span class="eyebrow-line"></span> OUR STARTING POINT</div>
            <h2>Built for service businesses where <em>the details matter.</em></h2>
            <p>Our first specialist focus is independent and growing cleaning contractors — especially teams that are winning enquiries but need a more reliable way to respond, quote, follow up and retain customers.</p>
            <p>The underlying method can also support other service sectors. We will expand by proving the process, not by pretending every industry is identical.</p>
            <a class="button button-dark" href="#diagnostic">See the diagnostic ${icon("arrow")}</a>
          </div>
          <div class="audience-side">
            <div class="audience-label">A GOOD FIT IF…</div>
            <ul class="fit-list">
              <li>${icon("check")} New enquiries are handled inconsistently.</li>
              <li>${icon("check")} Quotes go out but follow-up is irregular.</li>
              <li>${icon("check")} Too much depends on one busy person remembering.</li>
              <li>${icon("check")} You want clearer visibility without adding needless admin.</li>
              <li>${icon("check")} You are willing to test changes and measure what happens.</li>
            </ul>
            <div class="audience-stamp"><span>CP</span><div><strong>FOCUSED ON THE FUNDAMENTALS</strong><small>PEOPLE · PROCESS · PERFORMANCE</small></div></div>
          </div>
        </div>
      </section>

      <section class="section section-light" id="method">
        <div class="section-wrap">
          <div class="section-heading method-heading">
            <div><div class="eyebrow dark"><span class="eyebrow-line"></span> A CLEAR WAY FORWARD</div><h2>Understand it.<br><em>Improve it.</em></h2></div>
            <p>No sprawling transformation project. Just a structured look at what is happening and what is worth fixing first.</p>
          </div>
          <div class="steps-grid">
            ${steps.map(([number, title, copy]) => `<article class="step-card"><span class="step-number">${number}</span><div class="step-line"></div><h3>${title}</h3><p>${copy}</p></article>`).join("")}
          </div>
        </div>
      </section>

      <section class="diagnostic-section" id="diagnostic">
        <div class="section-wrap diagnostic-layout">
          <div>
            <div class="eyebrow"><span class="eyebrow-line"></span> START WITH CLARITY</div>
            <h2>Find out where<br>your process is<br><em>letting you down.</em></h2>
            <p class="diagnostic-copy">The COVERT PULSE Revenue Leak Diagnostic is designed to give you an outside-in view of how your business handles enquiries, quotations and customer follow-up.</p>
            <a class="button button-primary" href="#contact">Discuss a diagnostic ${icon("arrow")}</a>
            <span class="micro-copy">Clear scope. Practical findings. No obligation to buy implementation support.</span>
          </div>
          <div class="diagnostic-panel">
            <div class="panel-head"><span>DIAGNOSTIC / OVERVIEW</span><span class="panel-status"><i></i> STRUCTURED REVIEW</span></div>
            <div class="panel-body">
              <div class="panel-question">What we aim to make clear</div>
              <div class="diagnostic-row"><span>01</span><div><strong>Where enquiries enter</strong><small>Channels, ownership and first response</small></div>${icon("check")}</div>
              <div class="diagnostic-row"><span>02</span><div><strong>What happens to quotations</strong><small>Visibility, follow-up and decision points</small></div>${icon("check")}</div>
              <div class="diagnostic-row"><span>03</span><div><strong>How customers are retained</strong><small>Check-ins, renewals and referrals</small></div>${icon("check")}</div>
              <div class="diagnostic-row"><span>04</span><div><strong>What to improve first</strong><small>Priorities ranked by impact and effort</small></div>${icon("check")}</div>
              <div class="panel-foot"><span class="panel-foot-mark">${icon("pulse")}</span><p><strong>THE OUTPUT</strong><br>A practical picture of the process, its weak points and the next actions to consider.</p></div>
            </div>
          </div>
        </div>
      </section>

      <section class="section section-paper faq-section">
        <div class="section-wrap faq-layout">
          <div><div class="eyebrow dark"><span class="eyebrow-line"></span> GOOD QUESTIONS</div><h2>Before we<br><em>get to work.</em></h2><p>Clear expectations make better working relationships.</p></div>
          <div class="faq-list">
            ${faqs.map(([q, a], i) => `<details class="faq-item" ${i === 0 ? "open" : ""}><summary><span>${q}</span><span class="faq-plus">${icon("plus")}</span></summary><p>${a}</p></details>`).join("")}
          </div>
        </div>
      </section>

      <section class="contact-section" id="contact">
        <div class="section-wrap contact-inner">
          <div class="eyebrow"><span class="eyebrow-line"></span> TAKE THE FIRST STEP</div>
          <h2>Make the next opportunity<br><em>count.</em></h2>
          <p>Tell us a little about the process you want to improve. We'll use that context to shape a sensible first conversation.</p>
          <div class="contact-notice"><span class="notice-icon">i</span><span>Our direct enquiry channel is being configured. We are not collecting or transmitting personal information through this page yet.</span></div>
          <a class="button button-outline" href="#top">Back to the top ${icon("arrow")}</a>
        </div>
      </section>
    </main>

    <footer class="footer">
      <div class="section-wrap footer-top">
        <a class="brand footer-brand" href="#top"><span class="brand-mark">${icon("pulse")}</span><span class="brand-wordmark">COVERT<span>PULSE</span></span></a>
        <p>Make every opportunity visible.</p>
        <a href="#top" class="back-top">BACK TO TOP ↑</a>
      </div>
      <div class="section-wrap footer-bottom"><span>© ${new Date().getFullYear()} COVERT PULSE. ALL RIGHTS RESERVED.</span><span>BUILT ON CLARITY. IMPROVED BY EVIDENCE.</span><span>UK</span></div>
    </footer>
  </div>
`;

const menuButton = document.querySelector(".menu-toggle");
const nav = document.querySelector(".nav");
menuButton.addEventListener("click", () => {
  const isOpen = menuButton.getAttribute("aria-expanded") === "true";
  menuButton.setAttribute("aria-expanded", String(!isOpen));
  menuButton.setAttribute("aria-label", isOpen ? "Open navigation" : "Close navigation");
  menuButton.innerHTML = icon(isOpen ? "menu" : "close");
  nav.classList.toggle("nav-open", !isOpen);
});
nav.querySelectorAll("a").forEach(link => link.addEventListener("click", () => {
  nav.classList.remove("nav-open");
  menuButton.setAttribute("aria-expanded", "false");
  menuButton.setAttribute("aria-label", "Open navigation");
  menuButton.innerHTML = icon("menu");
}));

document.querySelectorAll(".faq-item").forEach(item => {
  item.addEventListener("toggle", () => {
    if (item.open) {
      document.querySelectorAll(".faq-item").forEach(other => {
        if (other !== item) other.open = false;
      });
    }
  });
});
