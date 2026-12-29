// In-page navigation intentionally uses native anchor behaviour.
// This preserves fragment URLs, browser history, keyboard activation and deep links.
// Reduced-motion-aware scrolling is handled by the page stylesheet.

// The enquiry form is a non-submitting preview until the approved CRM integration,
// privacy notice and consent handling are verified. Prevent native GET/POST submission
// even if the disabled submit control is bypassed or accidentally enabled.
const enquiryForm = document.querySelector("#enquiry-form");
enquiryForm?.addEventListener("submit", (event) => {
  event.preventDefault();
});
