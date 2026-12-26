import "./style.css";
import "./refinements.css";
import "./finishing.css";
import { initHomepageRefinements } from "./modules/homepage-refinements.js";
import { initOpportunityMap } from "./modules/opportunity-map.js";
import { initLeakEstimator } from "./modules/leak-estimator.js";

const arrow = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h15M13 5l7 7-7 7"/></svg>';
const pulse = '<svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><path d="M2 17h7l4-11 6 21 4-10h7"/></svg>';
const check = '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m3 10 5 5L17 5"/></svg>';

const frictionPoints = [
  { number:"01", title:"The enquiry sits too long", copy:"A prospect reaches out while the team is on a job. The message waits, the moment cools and another contractor replies first.", tag:"RESPONSE GAP", detail:"Make ownership, first response and next action visible — without expecting the owner to watch every inbox." },
  { number:"02", title:"The quote goes quiet", copy:"A site visit happens. A careful quote is sent. Nobody owns the next conversation, so a winnable opportunity fades out.", tag:"FOLLOW-UP GAP", detail:"Give every quotation a clear owner, next step and follow-up rhythm that feels professional rather than pushy." },
  { number:"03", title:"The customer is forgotten", copy:"A good contract finishes or a regular customer goes quiet. There is no simple prompt to check in, renew or ask what is next.", tag:"RETENTION GAP", detail:"Create practical check-ins and renewal moments that make repeat business easier to earn." },
  { number:"04", title:"The numbers stay invisible", copy:"The team is busy, but nobody can see which stage is slowing down or which small change would make the biggest difference.", tag:"VISIBILITY GAP", detail:"Track a small number of useful measures so decisions are based on what is happening, not guesswork." }
];

const stages = [
  { id:"enquiry", n:"01", label:"Enquiry", title:"A new opportunity arrives.", text:"A call, email, website form or referral creates a new opportunity. The first question is simple: who owns it, and what happens next?", risk:"No clear owner. No reliable record. A message buried in a busy inbox.", move:"Capture the enquiry and assign a next action." },
  { id:"response", n:"02", label:"Response", title:"The first reply sets the pace.", text:"A prompt, helpful response reassures the prospect that their request has been understood and gives the conversation somewhere to go.", risk:"Slow replies, missed calls and inconsistent handovers.", move:"Set a realistic response standard and a simple handoff." },
  { id:"survey", n:"03", label:"Site visit", title:"Understand the work before pricing it.", text:"For work that needs a survey, the visit should capture the information needed to prepare a clear, accurate quotation.", risk:"Missing details, unclear scope and quotes delayed by avoidable rework.", move:"Use a repeatable survey checklist and define who prepares the quote." },
  { id:"quote", n:"04", label:"Quotation", title:"A quote should never disappear into silence.", text:"The quotation is recorded with its value, date, owner and agreed next step. The team knows what is awaiting a decision.", risk:"Quotes sent without a follow-up date or a visible decision status.", move:"Record the quote and schedule the next conversation." },
  { id:"followup", n:"05", label:"Follow-up", title:"Make the next conversation easy.", text:"A thoughtful follow-up checks that the proposal arrived, answers questions and clarifies whether the prospect wants to proceed.", risk:"Nobody follows up, or the prospect receives a generic message at the wrong time.", move:"Use a considerate sequence with a clear stop point." },
  { id:"outcome", n:"06", label:"Outcome", title:"Learn from every decision.", text:"Record whether the opportunity was won, lost, deferred or is still open. Use the reason to improve the process.", risk:"No feedback loop. The same avoidable gaps repeat next month.", move:"Close the loop and review patterns regularly." }
];

document.querySelector("#app").innerHTML = `
  <div class="site-shell">
    <div class="topline"><span class="topline-mark">${pulse}</span><span>OPPORTUNITY CONTROL FOR UK CLEANING CONTRACTORS</span><span class="topline-right">PEOPLE · PROCESS · PERFORMANCE</span></div>
    <header class="header">
      <a class="brand" href="#top" aria-label="COVERT PULSE home">
        <span class="brand-symbol">${pulse}</span><span class="brand-name">COVERT<span>PULSE</span></span>
      </a>
      <button class="menu-toggle" type="button" aria-label="Open navigation" aria-controls="primary-navigation" aria-expanded="false"><span></span><span></span></button>
      <nav class="nav" id="primary-navigation" aria-label="Main navigation">
        <a href="#gaps">The gaps</a><a href="#system">The system</a><a href="#map">Opportunity map</a><a href="#diagnostic">Diagnostic</a>
        <a class="nav-cta" href="#diagnostic">Find your gaps ${arrow}</a>
      </nav>
    </header>

    <main id="top">
      <section class="hero section-wrap">
        <div class="hero-copy">
          <div class="eyebrow"><span class="eyebrow-square"></span> ENQUIRY RESPONSE / QUOTE FOLLOW-UP / CUSTOMER GROWTH</div>
          <h1>Make every enquiry <em>easier to move forward.</em></h1>
          <p class="hero-lede">Practical systems for independent cleaning contractors who want enquiries answered, quotations followed through and good customers looked after — without adding another layer of admin.</p>
          <div class="hero-actions">
            <a class="button button-primary" href="#map">Explore the six-stage journey ${arrow}</a>
            <a class="text-link" href="#gaps">See where work gets stuck <span>↓</span></a>
          </div>
          <div class="hero-audience"><span class="audience-pip"></span><span>FIRST FOCUS</span><strong>Independent UK cleaning contractors</strong><span class="audience-divider">/</span><span>Typically growing teams</span>
          </div>
        </div>
        <div class="hero-art" role="img" aria-label="Illustrative process diagram: capture a new enquiry, progress the response and survey, convert through quotation and follow-up, then record the outcome.">
          <div class="art-header"><span>OPPORTUNITY CONTROL / 001</span><span class="art-status"><i></i> PROCESS MODEL</span></div>
          <div class="art-title">A better way to<br><em>keep work moving.</em></div>
          <div class="pipeline">
            <div class="pipe-row"><span class="pipe-no">01</span><span class="pipe-dot"></span><div><small>CAPTURE</small><strong>New enquiry</strong></div><span class="pipe-state">RECEIVED</span></div>
            <div class="pipe-line"><span></span></div>
            <div class="pipe-row pipe-highlight"><span class="pipe-no">02</span><span class="pipe-dot"></span><div><small>PROGRESS</small><strong>Response & survey</strong></div><span class="pipe-state">OWNED</span></div>
            <div class="pipe-line"><span></span></div>
            <div class="pipe-row"><span class="pipe-no">03</span><span class="pipe-dot"></span><div><small>CONVERT</small><strong>Quote & follow-up</strong></div><span class="pipe-state">VISIBLE</span></div>
            <div class="pipe-line"><span></span></div>
            <div class="pipe-row pipe-outcome"><span class="pipe-no">04</span><span class="pipe-dot"></span><div><small>LEARN</small><strong>Won / lost / next</strong></div><span class="pipe-state">CLOSED LOOP</span></div>
          </div>
          <div class="art-footer"><span>LESS GUESSWORK.</span><span>MORE CONTROL.</span><span class="art-pulse">${pulse}</span></div>
          <div class="art-stamp">CP<br><small>FIELD NOTE<br>001</small></div>
          <p class="art-disclaimer">Illustrative process model · not live client data</p>
        </div>
        <div class="hero-index"><span>01 — THE OPPORTUNITY</span><span>MAKE EVERY ENQUIRY COUNT</span><span>SCROLL TO EXPLORE ↓</span></div>
      </section>

      <section class="ticker" aria-label="COVERT PULSE operating principles"><div><b>01</b> RESPOND WITH INTENT</div><i></i><div><b>02</b> OWN THE QUOTE</div><i></i><div><b>03</b> FOLLOW THROUGH</div><i></i><div><b>04</b> LEARN FROM OUTCOMES</div><i></i><div class="ticker-end">COVERT PULSE ${pulse}</div></section>

      <section class="section gaps-section" id="gaps">
        <div class="section-wrap">
          <div class="section-topline"><span>02 / WHERE OPPORTUNITIES STALL</span><span>FOUR COMMON POINTS OF FRICTION.</span></div>
          <div class="gaps-heading">
            <h2>More leads won't fix<br>what happens <em>after.</em></h2>
            <p>When the team is out on site, enquiries still arrive and quotations still need attention. The process should not depend on one person remembering every next step.</p>
          </div>
          <div class="friction-grid">
            ${frictionPoints.map((item,i)=>`<article class="friction-card"><div class="friction-top"><span>${item.number} / ${item.tag}</span><span class="friction-arrow">${arrow}</span></div><h3>${item.title}</h3><p>${item.copy}</p><button class="detail-toggle" type="button" aria-expanded="false" aria-controls="friction-detail-${i}">THE PRACTICAL FIX <span>+</span></button><div class="friction-detail" id="friction-detail-${i}" hidden>${item.detail}</div></article>`).join("")}
          </div>
        </div>
      </section>

      <section class="manifesto">
        <div class="section-wrap manifesto-inner"><span class="manifesto-mark">${pulse}</span><p>Before buying more attention,<br><em>make better use of the attention you already earn.</em></p><span class="manifesto-note">A SIMPLE PRINCIPLE<br>WITH COMMERCIAL CONSEQUENCES.</span></div>
      </section>

      <section class="section system-section" id="system">
        <div class="section-wrap">
          <div class="section-topline"><span>03 / THE COVERT PULSE METHOD</span><span>SMALLER GAPS. STRONGER SYSTEMS.</span></div>
          <div class="system-heading"><h2>Four moves.<br><em>One more dependable operation.</em></h2><p>No sprawling transformation programme. We start with the process you already have, identify what is getting in the way and prioritise changes your team can actually use.</p></div>
          <div class="system-grid">
            <article class="system-step"><span class="step-number">01</span><div class="step-icon">${pulse}</div><h3>See the whole journey</h3><p>Map where enquiries come from, who responds, how quotes move and what happens after the customer decides.</p><span class="step-caption">OBSERVE</span></article>
            <article class="system-step"><span class="step-number">02</span><div class="step-icon">${arrow}</div><h3>Find the friction</h3><p>Identify delays, unclear ownership, missing follow-up and unnecessary admin that slow the process down.</p><span class="step-caption">DIAGNOSE</span></article>
            <article class="system-step"><span class="step-number">03</span><div class="step-icon">${check}</div><h3>Make focused changes</h3><p>Prioritise practical fixes, simple automations and clear responsibilities. Keep what works; improve what does not.</p><span class="step-caption">IMPROVE</span></article>
            <article class="system-step"><span class="step-number">04</span><div class="step-icon">↗</div><h3>Check what changed</h3><p>Agree what to measure, review the result and keep refining the process based on real operating evidence.</p><span class="step-caption">VERIFY</span></article>
          </div>
        </div>
      </section>

      <section class="section map-section" id="map">
        <div class="section-wrap">
          <div class="section-topline"><span>04 / INTERACTIVE OPPORTUNITY MAP</span><span>SELECT A STAGE TO EXPLORE IT.</span></div>
          <div class="map-layout">
            <div class="map-intro"><div class="eyebrow"><span class="eyebrow-square"></span> FROM FIRST CONTACT TO CLEAR OUTCOME</div><h2>Every opportunity<br>has a <em>next step.</em></h2><p>Explore the journey a prospective cleaning customer takes. Each stage needs an owner, a useful action and a visible outcome.</p><div class="map-footnote">A WORKING MODEL FOR DISCUSSION<br>NOT A CLAIM ABOUT YOUR CURRENT PROCESS.</div></div>
            <div class="map-interface">
              <div class="map-interface-head"><span>THE OPPORTUNITY JOURNEY</span><span>SELECT 01—06</span></div>
              <div class="stage-list" role="group" aria-label="Opportunity journey stages">
                ${stages.map((s,i)=>`<button type="button" class="stage-button ${i===0?"is-active":""}" data-stage="${s.id}" aria-pressed="${i===0?"true":"false"}"><span class="stage-number">${s.n}</span><span class="stage-label">${s.label}</span><span class="stage-marker"></span></button>`).join("")}
              </div>
              <div class="stage-detail" aria-live="polite" aria-atomic="true">
                <div class="stage-detail-top"><span id="stage-kicker">STAGE 01 / ENQUIRY</span><span class="stage-detail-mark">${pulse}</span></div>
                <h3 id="stage-title">${stages[0].title}</h3>
                <p id="stage-text">${stages[0].text}</p>
                <div class="stage-insight"><div><small>WHERE IT CAN BREAK</small><p id="stage-risk">${stages[0].risk}</p></div><div><small>THE NEXT MOVE</small><p id="stage-move">${stages[0].move}</p></div></div>
              </div>
              <div class="map-interface-foot"><span>01 / 06</span><span>ONE CONTINUOUS CUSTOMER JOURNEY</span><span>CP—MAP</span></div>
            </div>
          </div>
        </div>
      </section>

      <section class="section diagnostic-section" id="diagnostic">
        <div class="section-wrap">
          <div class="section-topline"><span>05 / A FIRST LOOK AT THE NUMBERS</span><span>YOUR ASSUMPTIONS. YOUR SCENARIO.</span></div>
          <div class="diagnostic-layout">
            <div class="diagnostic-copy"><div class="eyebrow dark"><span class="eyebrow-square"></span> REVENUE LEAK EXPLORER</div><h2>Put a value on<br>the <em>follow-up gap.</em></h2><p>Enter your own figures to see the quoted value currently sitting without a planned follow-up, then test a scenario assumption. It is a conversation starter — not a forecast, benchmark or promise of recoverable revenue.</p><div class="diagnostic-note"><b>PRIVATE BY DESIGN</b><span>The calculation runs in this page. Your figures are not transmitted to COVERT PULSE or stored by this tool.</span></div></div>
            <div class="calculator">
              <div class="calculator-head"><span>SCENARIO BUILDER / CP—01</span><span class="calc-badge">LOCAL ONLY</span></div>
              <form id="leak-form" class="calc-form">
                <label for="quotes">Quotes sent in a typical month <span>01</span></label><div class="input-wrap"><input id="quotes" name="quotes" type="number" min="0" max="1000" step="1" value="12" required><span>QUOTES / MONTH</span></div>
                <label for="average">Average quote value <span>02</span></label><div class="input-wrap"><span class="currency">£</span><input id="average" name="average" type="number" min="0" max="1000000" step="50" value="850" required><span>GBP</span></div>
                <label for="unfollowed">Quotes without a planned follow-up <span>03</span></label><div class="input-wrap"><input id="unfollowed" name="unfollowed" type="number" min="0" max="1000" step="1" value="4" required><span>QUOTES</span></div>
                <label for="assumption">Illustrative share that might progress <span>04</span></label><div class="range-wrap"><input id="assumption" name="assumption" type="range" min="0" max="100" step="5" value="20"><output id="assumption-value" for="assumption">20%</output></div>
                <button class="button button-primary calc-submit" type="submit">Calculate my scenario ${arrow}</button>
              </form>
              <div class="calc-result" id="calc-result" aria-live="polite" hidden>
                <div class="result-kicker">ILLUSTRATIVE QUOTED VALUE WITHOUT A PLANNED FOLLOW-UP</div><div class="result-value" id="exposure-value">£3,400</div>
                <div class="result-divider"></div>
                <div class="result-potential"><span>Illustrative value at your selected assumption</span><strong id="potential-value">£680</strong></div>
                <p id="calc-explanation">This is a scenario based entirely on your inputs, not a prediction of what you will win.</p>
                <button type="button" class="result-reset" id="reset-calculator">EDIT MY FIGURES ↗</button>
              </div>
              <div class="calculator-foot"><span>NO BENCHMARKS OR INDUSTRY AVERAGES USED.</span><span>CP / TOOL 001</span></div>
            </div>
          </div>
          <div class="diagnostic-outputs">
            <div class="diagnostic-outputs-head"><span>PROPOSED DIAGNOSTIC OUTPUT / CP—02</span><h3>What the review is designed to make clear.</h3><p>The final scope and deliverables will be agreed in writing before the diagnostic is offered for purchase.</p></div>
            <div class="diagnostic-output-grid">
              <article><span>01 / MAP</span><h4>Your opportunity journey</h4><p>How enquiries enter, who owns each stage and where hand-offs or next actions become unclear.</p></article>
              <article><span>02 / IDENTIFY</span><h4>The friction points</h4><p>Specific process gaps across response, site survey, quotation, follow-up and customer retention.</p></article>
              <article><span>03 / PRIORITISE</span><h4>A practical action sequence</h4><p>Potential improvements ordered by relevance, effort and what the team can realistically adopt.</p></article>
              <article><span>04 / VERIFY</span><h4>A measurement plan</h4><p>Useful baseline measures, clear ownership and review points to understand whether changes help.</p></article>
            </div>
            <div class="diagnostic-commitment"><b>NO SURPRISE COMMITMENT</b><span>Before any paid work begins, scope, deliverables, timing, price and terms must be confirmed. Implementation support is separate and optional.</span><a href="#faq">Read the diagnostic answers ↗</a></div>
          </div>
        </div>
      </section>

      <section class="section audience-section" id="who-its-for">
        <div class="section-wrap audience-layout">
          <div><div class="section-topline"><span>06 / WHO WE START WITH</span><span>FOCUSED FIRST. BUILT TO TRAVEL.</span></div><h2>For cleaning contractors who are ready to <em>run a tighter operation.</em></h2><p>COVERT PULSE begins with independent UK cleaning contractors, especially owner-led teams of around 5–30 people where the owner is still close to enquiries, quoting and day-to-day delivery.</p><p>We focus on the realities of cleaning contracts first: site surveys, recurring work, mobilisation, quote decisions and customer retention. Any expansion into other sectors will be based on evidence, not assumption.</p></div>
          <div class="audience-card"><span class="audience-card-label">THIS MAY SOUND FAMILIAR</span><ul><li>${check} New enquiries arrive while everyone is out on jobs.</li><li>${check} Quotes are sent, but follow-up depends on memory.</li><li>${check} The owner is the system for too many things.</li><li>${check} You want more visibility without more admin.</li><li>${check} You are willing to test improvements and measure them.</li></ul><div class="audience-card-foot"><span>CP</span><div><strong>PEOPLE / PROCESS / PERFORMANCE</strong><small>BUILT AROUND THE REAL WORKING DAY.</small></div></div></div>
        </div>
      </section>

      <section class="faq-section section" id="faq"><div class="section-wrap faq-layout"><div><div class="eyebrow dark"><span class="eyebrow-square"></span> STRAIGHT ANSWERS</div><h2>Good questions.<br><em>Clear answers.</em></h2><p>No inflated promises. No mystery about what happens next.</p></div><div class="faq-list">
        <details class="faq-item" open><summary>Who is COVERT PULSE for?<span>+</span></summary><p>Our initial focus is independent and growing UK cleaning contractors. The underlying method is relevant to other service businesses with enquiry, quotation and retention processes.</p></details>
        <details class="faq-item"><summary>Do you replace our existing software?<span>+</span></summary><p>Not by default. We start with the tools and habits you already use, then look for practical improvements before recommending new software or subscriptions.</p></details>
        <details class="faq-item"><summary>Do you guarantee more sales?<span>+</span></summary><p>No. Results depend on your market, starting point and execution. We focus on identifying process improvements and agreeing how progress should be checked.</p></details>
        <details class="faq-item"><summary>What does the diagnostic include?<span>+</span></summary><p>The intended diagnostic examines enquiry handling, quotation follow-through, customer retention and referral processes, then prioritises practical next steps. Final scope, timing and price will be confirmed before the service is offered for purchase.</p></details>
        <details class="faq-item"><summary>Will you implement the changes too?<span>+</span></summary><p>Implementation support is a separate possible engagement. We will agree its scope and deliverables before any work begins.</p></details>
      </div></div></section>

      <section class="closing-section" id="contact"><div class="section-wrap closing-inner"><div class="closing-mark">${pulse}</div><div class="eyebrow"><span class="eyebrow-square"></span> THE NEXT MOVE</div><h2>Keep good work<br><em>moving forward.</em></h2><p>Start by understanding where your current process loses momentum. The best first improvement is usually the one your team can put into practice.</p><a class="button button-primary" href="#diagnostic">Explore your opportunity gaps ${arrow}</a><div class="contact-status"><span class="status-square"></span> Direct enquiry channel is being configured. This website does not currently collect personal information.</div></div></section>
    </main>

    <footer class="footer"><div class="section-wrap footer-main"><a class="brand footer-brand" href="#top"><span class="brand-symbol">${pulse}</span><span class="brand-name">COVERT<span>PULSE</span></span></a><p>Find the gap. Fix the process. Keep the work moving.</p><a href="#top">BACK TO TOP ↑</a></div><div class="section-wrap footer-bottom"><span>© ${new Date().getFullYear()} COVERT PULSE</span><span>BUILT ON CLARITY. IMPROVED BY EVIDENCE.</span><span>UK</span></div></footer>
  </div>
`;

const menuButton=document.querySelector(".menu-toggle");
const nav=document.querySelector(".nav");
menuButton.addEventListener("click",()=>{const open=menuButton.getAttribute("aria-expanded")==="true";menuButton.setAttribute("aria-expanded",String(!open));menuButton.setAttribute("aria-label",open?"Open navigation":"Close navigation");nav.classList.toggle("nav-open",!open);});
nav.querySelectorAll("a").forEach(link=>link.addEventListener("click",()=>{nav.classList.remove("nav-open");menuButton.setAttribute("aria-expanded","false");menuButton.setAttribute("aria-label","Open navigation");}));
document.querySelectorAll(".friction-card").forEach(card=>{const button=card.querySelector(".detail-toggle");const detail=card.querySelector(".friction-detail");button.addEventListener("click",()=>{const expanded=button.getAttribute("aria-expanded")==="true";button.setAttribute("aria-expanded",String(!expanded));detail.hidden=expanded;button.querySelector("span").textContent=expanded?"+":"−";});});
document.querySelectorAll(".faq-item").forEach(item=>item.addEventListener("toggle",()=>{if(item.open)document.querySelectorAll(".faq-item").forEach(other=>{if(other!==item)other.open=false;});}));
initOpportunityMap();
initHomepageRefinements();
initLeakEstimator();
