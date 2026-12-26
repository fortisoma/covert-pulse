import Link from "next/link";

const stages = [
  { number: "01", name: "Enquiry", detail: "Capture and assign every opportunity." },
  { number: "02", name: "Response", detail: "Record contact and the next action." },
  { number: "03", name: "Survey", detail: "Gather site requirements when needed." },
  { number: "04", name: "Quotation", detail: "Prepare, issue and track proposals." },
  { number: "05", name: "Follow-up", detail: "Make outstanding actions visible." },
  { number: "06", name: "Outcome", detail: "Record wins, losses and reasons." }
];

export default function PlatformHome() {
  return (
    <main className="shell">
      <header className="topbar">
        <Link className="wordmark" href="/" aria-label="COVERT PULSE home">
          <span className="wordmark-mark">CP</span>
          <span>COVERT PULSE</span>
        </Link>
        <span className="topbar-label">CONTRACTOR GROWTH PLATFORM</span>
      </header>

      <section className="hero" aria-labelledby="hero-title">
        <div className="eyebrow"><span className="pulse-dot" /> OPPORTUNITY CONTROL</div>
        <h1 id="hero-title">Every opportunity.<br /><em>Under control.</em></h1>
        <p className="hero-copy">
          A practical operating workspace for cleaning contractors to capture enquiries,
          keep follow-up moving and understand what turns into revenue.
        </p>
        <div className="environment" role="status">
          <span className="environment-icon">i</span>
          <div>
            <strong>Platform foundation environment</strong>
            <p>Secure workspace access is not enabled yet. Authentication and tenant provisioning are the next implementation gates. This environment does not accept or store customer data.</p>
          </div>
        </div>
      </section>

      <section className="journey" aria-labelledby="journey-title">
        <div className="section-heading">
          <div>
            <span className="section-kicker">THE OPERATING FLOW</span>
            <h2 id="journey-title">From first enquiry to clear outcome.</h2>
          </div>
          <span className="section-count">06 STAGES</span>
        </div>
        <ol className="stage-grid">
          {stages.map((stage) => (
            <li className="stage" key={stage.number}>
              <span className="stage-number">{stage.number}</span>
              <h3>{stage.name}</h3>
              <p>{stage.detail}</p>
            </li>
          ))}
        </ol>
      </section>

      <footer className="footer">
        <span>COVERT PULSE</span>
        <span>CONTROL THE PROCESS. SEE THE OUTCOME.</span>
      </footer>
    </main>
  );
}
