const links = document.querySelectorAll('a[href^="#"]');
for (const link of links) {
  link.addEventListener("click", (event) => {
    const target = document.querySelector(link.getAttribute("href"));
    if (!target) return;

    event.preventDefault();

    // Keep native fragment navigation semantics (deep links, history and URL state)
    // while retaining the page's reduced-motion-aware scroll treatment.
    window.history.pushState(null, "", link.getAttribute("href"));
    target.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "start"
    });
  });
}

// This page intentionally has no data-collection form or analytics. The enquiry channel
// remains unconfigured; do not collect or transmit personal information until approved.
