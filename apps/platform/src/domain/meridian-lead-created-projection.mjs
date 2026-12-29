// Projection only: never copy COVERT PULSE contact data into MERIDIAN's event ledger.
// This does not construct a full event envelope or invoke a MERIDIAN transport.
const REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const SERVICE_INTERESTS = new Set([
  "lead_response", "quotation_recovery", "referral_system",
  "acquisition_diagnostic", "commercial_automation", "other"
]);
const NEXT_STEPS = new Set(["diagnostic", "callback", "resource", "unspecified"]);
const CONSENT_STATES = new Set(["granted", "not_required", "unknown", "withdrawn"]);
const ALLOWED_KEYS = new Set([
  "leadRef", "accountRef", "contactRef", "sourceRef",
  "serviceInterest", "requestedNextStep", "consentState", "consentEvidenceRef"
]);

function fail() {
  const error = new TypeError("MERIDIAN_LEAD_PROJECTION_INVALID");
  error.code = "MERIDIAN_LEAD_PROJECTION_INVALID";
  throw error;
}

function readOwnData(input) {
  if (!input || typeof input !== "object" ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) ||
      Reflect.ownKeys(input).some(key => typeof key !== "string" || !ALLOWED_KEYS.has(key))) {
    fail();
  }
  const descriptors = Object.getOwnPropertyDescriptors(input);
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(descriptors)) {
    const descriptor = descriptors[key];
    if (!Object.prototype.hasOwnProperty.call(descriptor, "value") ||
        descriptor.get || descriptor.set || !descriptor.enumerable) fail();
    result[key] = descriptor.value;
  }
  return result;
}

function requiredRef(value) {
  if (typeof value !== "string" || !REF.test(value)) fail();
  return value;
}

/**
 * Maps explicit opaque references and controlled values to the currently
 * proposed MERIDIAN lead.created payload. Callers must obtain these references
 * from their authorised systems; this function never derives them from PII.
 */
export function projectMeridianLeadCreatedPayload(input) {
  const value = readOwnData(input);
  const payload = {
    leadRef: requiredRef(value.leadRef),
    accountRef: requiredRef(value.accountRef),
    contactRef: requiredRef(value.contactRef),
    sourceRef: requiredRef(value.sourceRef)
  };
  if (!SERVICE_INTERESTS.has(value.serviceInterest) ||
      !NEXT_STEPS.has(value.requestedNextStep) ||
      !CONSENT_STATES.has(value.consentState)) fail();
  payload.serviceInterest = value.serviceInterest;
  payload.requestedNextStep = value.requestedNextStep;
  payload.consentState = value.consentState;
  if (value.consentEvidenceRef !== undefined) {
    payload.consentEvidenceRef = requiredRef(value.consentEvidenceRef);
  }
  if (value.consentState === "granted" && !payload.consentEvidenceRef) fail();
  return Object.freeze(payload);
}
