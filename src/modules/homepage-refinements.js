const outcomes = [
  { number: "01", label: "ENQUIRY OWNERSHIP", title: "Nothing important lives only in someone's memory.", body: "A clear owner and a recorded next action make it easier to see who is responding and what needs attention.", result: "A visible next action" },
  { number: "02", label: "QUOTATION FOLLOW-THROUGH", title: "Every quote has somewhere to go.", body: "Record when a proposal was sent, who is responsible and when a considerate follow-up is due.", result: "A managed decision" },
  { number: "03", label: "OPERATIONAL VISIBILITY", title: "Busy is not the same as in control.", body: "Review a small set of useful measures to understand where work slows down and which change deserves attention.", result: "A clearer operating picture" }
];

export function initHomepageRefinements() {
  const manifesto = document.querySelector(".manifesto");
  if (!manifesto || document.querySelector("#operating-difference")) return;

  manifesto.insertAdjacentHTML("afterend", `
    <section class="operating-difference" id="operating-difference" aria-labelledby="operating-difference-title">
      <div class="section-wrap">
        <div class="section-topline"><span>02A / WHAT CHANGES IN PRACTICE</span><span>THREE CONTROL POINTS. NO THEATRE.</span></div>
        <div class="difference-heading">
          <div><div class="eyebrow"><span class="eyebrow-square"></span> THE PRACTICAL DIFFERENCE</div><h2 id="operating-difference-title">Make the next step<br><em>visible to everyone.</em></h2></div>
          <p>Good processes do not need to be complicated. They need to make responsibility, follow-through and outcomes easier to see — especially when the team is busy delivering the work.</p>
        </div>
        <div class="difference-grid">
          ${outcomes.map(item => `
            <article class="difference-card">
              <div class="difference-card-top"><span>${item.number} / ${item.label}</span><span class="difference-signal" aria-hidden="true"></span></div>
              <h3>${item.title}</h3>
              <p>${item.body}</p>
              <div class="difference-result"><span>THE AIM</span><strong>${item.result}</strong></div>
            </article>
          `).join("")}
        </div>
        <div class="difference-foot"><span>PEOPLE / PROCESS / VISIBILITY</span><a href="#map">Explore the six-stage journey <span aria-hidden="true">↗</span></a></div>
      </div>
    </section>
  `);

  const map = document.querySelector(".map-interface");
  const stageButtons = [...document.querySelectorAll(".stage-button")];
  const updateProgress = (button) => {
    const index = stageButtons.indexOf(button);
    if (map && index >= 0) map.style.setProperty("--journey-progress", `${Math.round(((index + 1) / stageButtons.length) * 1000) / 10}%`);
  };
  if (stageButtons.length) {
    updateProgress(stageButtons.find(button => button.getAttribute("aria-pressed") === "true") || stageButtons[0]);
    stageButtons.forEach(button => button.addEventListener("click", () => updateProgress(button)));
  }
}
