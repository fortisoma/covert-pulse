import "../community.css";

const app = document.querySelector("#app");
const faq = document.querySelector("#faq");
const navigation = document.querySelector("#primary-navigation");

if (app && faq && !document.querySelector("#community")) {
  const section = document.createElement("section");
  section.className = "section community-section";
  section.id = "community";
  section.setAttribute("aria-labelledby", "community-title");
  section.innerHTML = `
    <div class="section-wrap">
      <div class="section-topline">
        <span>07 / THE CONTRACTOR GROWTH NETWORK</span>
        <span>BETTER OPERATIONS. SHARED EXPERIENCE.</span>
      </div>
      <div class="community-layout">
        <div class="community-copy">
          <div class="eyebrow"><span class="eyebrow-square"></span> BUILT AROUND THE REAL WORK OF RUNNING A CLEANING BUSINESS</div>
          <h2 id="community-title">You don't have to <em>work it all out alone.</em></h2>
          <p class="community-lede">A focused network for independent cleaning contractors to exchange practical experience, sharpen how they run their businesses and make better-informed decisions.</p>
          <p class="community-support">We're shaping the first community pilot around the challenges contractors tell us matter most. The format and launch will follow real demand — not the other way around.</p>
          <a class="button button-primary community-cta" href="#diagnostic">Explore your growth opportunities <span aria-hidden="true">↗</span></a>
          <span class="community-cta-note">Start with your own opportunity journey. No membership or platform commitment.</span>
        </div>
        <div class="community-panel">
          <div class="community-panel-head"><span>NETWORK / FIELD NOTES</span><span class="community-status"><i></i> PILOT IN DEVELOPMENT</span></div>
          <div class="community-principles">
            <article class="community-principle">
              <span class="community-number">01</span>
              <div><h3>Real contractor conversations</h3><p>Compare approaches to quoting, contracts, staffing, customer retention and the day-to-day decisions behind sustainable growth.</p></div>
            </article>
            <article class="community-principle">
              <span class="community-number">02</span>
              <div><h3>Practical resources</h3><p>Work through useful checklists, operating ideas and field-tested questions — not generic motivation or noise.</p></div>
            </article>
            <article class="community-principle">
              <span class="community-number">03</span>
              <div><h3>Structured learning</h3><p>Potential workshops and focused sessions shaped by member priorities, experience and shared challenges.</p></div>
            </article>
          </div>
          <div class="community-panel-foot"><span>PEER EXPERIENCE</span><span>SHARED LEARNING</span><span>BETTER DECISIONS</span></div>
        </div>
      </div>
      <div class="community-boundary"><strong>BUILT WITH CONTRACTORS, NOT ASSUMPTIONS.</strong><span>No public membership is open yet. We'll only introduce a community platform when the audience, format and value are clear.</span></div>
    </div>
  `;
  faq.parentNode.insertBefore(section, faq);

  if (navigation && !navigation.querySelector('a[href="#community"]')) {
    const link = document.createElement("a");
    link.href = "#community";
    link.textContent = "Community";
    const primaryCta = navigation.querySelector(".nav-cta");
    navigation.insertBefore(link, primaryCta || null);
  }
}
