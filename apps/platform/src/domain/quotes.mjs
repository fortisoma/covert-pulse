import { DomainError } from "./enquiries.mjs";
const READ=new Set(["tenant_owner","administrator","manager","team_member","read_only"]);
const WRITE=new Set(["tenant_owner","administrator","manager","team_member"]);
const STATUSES=["draft","issued","accepted","rejected","expired","withdrawn","superseded"];
const TERMINAL_ENQUIRY_STATUSES=new Set(["won","lost","deferred","disqualified"]);
async function requireOpenEnquiry(tx,enquiryId){const enquiry=await tx.getEnquiry(enquiryId,{forUpdate:true});if(!enquiry)throw new DomainError("NOT_FOUND","Enquiry not found.",404);if(TERMINAL_ENQUIRY_STATUSES.has(enquiry.status))throw new DomainError("ENQUIRY_TERMINAL","A quotation cannot be created or progressed after its enquiry is closed.",409);return enquiry;}
function principal(p,roles){if(!p||typeof p.userId!=="string"||typeof p.tenantId!=="string"||typeof p.role!=="string")throw new DomainError("AUTHENTICATION_REQUIRED","A verified tenant principal is required.",401);if(!roles.has(p.role))throw new DomainError("FORBIDDEN","Your role cannot perform this action.",403);}
function text(v,f,n){if(typeof v!=="string"||!v.trim()||v.trim().length>n)throw new DomainError("VALIDATION_ERROR",f+" must contain 1 to "+n+" characters.");return v.trim();}
function date(v,f){if(v==null||v==="")return null;if(typeof v!=="string"||!/(Z|[+-][0-9]{2}:[0-9]{2})$/.test(v)||Number.isNaN(new Date(v).valueOf()))throw new DomainError("VALIDATION_ERROR",f+" must be an ISO date-time with timezone.");return new Date(v).toISOString();}
const frozen=x=>Object.freeze({...x});
export function createQuoteService({repository,clock=()=>new Date(),idFactory}={}){if(typeof repository?.withTenantTransaction!=="function"||typeof idFactory!=="function")throw new TypeError("A tenant repository and idFactory are required.");return Object.freeze({
async create(p,input={}){principal(p,WRITE);const enquiryId=text(input.enquiryId,"enquiryId",128),reference=text(input.reference,"reference",64),description=text(input.description,"description",2000);if(!Number.isSafeInteger(input.amountMinor)||input.amountMinor<1||input.amountMinor>999999999999)throw new DomainError("VALIDATION_ERROR","amountMinor must be a positive integer in pence.");const expiresAt=date(input.expiresAt,"expiresAt"),now=clock().toISOString(),q={id:idFactory(),tenantId:p.tenantId,enquiryId,reference,description,amountMinor:input.amountMinor,currency:"GBP",status:"draft",issuedAt:null,expiresAt,decidedAt:null,supersededAt:null,createdBy:p.userId,createdAt:now,updatedAt:now,version:1};return repository.withTenantTransaction(p,async tx=>{await requireOpenEnquiry(tx,enquiryId);await tx.insertQuote(q);await tx.appendActivity({id:idFactory(),enquiryId,eventType:"quote.created",summary:"Draft quotation created",occurredAt:now,metadata:{quoteId:q.id,amountMinor:q.amountMinor,currency:"GBP"}});await tx.appendAudit({id:idFactory(),entityType:"quote",entityId:q.id,action:"quote.created",occurredAt:now,metadata:{enquiryId,amountMinor:q.amountMinor,currency:"GBP"}});return frozen(q);});},
async list(p,{enquiryId,status,limit=50}={}){principal(p,READ);if(status!==undefined&&!STATUSES.includes(status))throw new DomainError("VALIDATION_ERROR","Quote status is not recognised.");if(!Number.isInteger(limit)||limit<1||limit>100)throw new DomainError("VALIDATION_ERROR","limit must be from 1 to 100.");const eid=enquiryId==null?null:text(enquiryId,"enquiryId",128);return repository.withTenantTransaction(p,async tx=>{if(eid&&!await tx.getEnquiry(eid))throw new DomainError("NOT_FOUND","Enquiry not found.",404);return(await tx.listQuotes({enquiryId:eid,status,limit})).map(frozen);});},
async get(p,quoteId){principal(p,READ);const id=text(quoteId,"quoteId",128);return repository.withTenantTransaction(p,async tx=>{const q=await tx.getQuote(id);if(!q)throw new DomainError("NOT_FOUND","Quotation not found.",404);return frozen(q);});},
async issue(p,{quoteId,expectedVersion}={}){principal(p,WRITE);const id=text(quoteId,"quoteId",128);if(!Number.isInteger(expectedVersion)||expectedVersion<1)throw new DomainError("VERSION_REQUIRED","expectedVersion is required.");return repository.withTenantTransaction(p,async tx=>{const q=await tx.getQuote(id);if(!q)throw new DomainError("NOT_FOUND","Quotation not found.",404);if(q.version!==expectedVersion)throw new DomainError("VERSION_CONFLICT","Quotation changed; refresh before retrying.",409);if(q.status!=="draft")throw new DomainError("INVALID_QUOTE_TRANSITION","Only draft quotations can be issued.");await requireOpenEnquiry(tx,q.enquiryId);const now=clock().toISOString();if(q.expiresAt&&new Date(q.expiresAt)<=new Date(now))throw new DomainError("QUOTE_EXPIRED","An already-expired quotation cannot be issued.");const u=await tx.updateQuote(id,expectedVersion,{status:"issued",issuedAt:now,decidedAt:null,supersededAt:null,updatedAt:now,version:expectedVersion+1});if(!u)throw new DomainError("VERSION_CONFLICT","Quotation changed; refresh before retrying.",409);await tx.appendActivity({id:idFactory(),enquiryId:q.enquiryId,eventType:"quote.issued",summary:"Quotation issued",occurredAt:now,metadata:{quoteId:id,amountMinor:q.amountMinor,currency:"GBP",version:u.version}});await tx.appendAudit({id:idFactory(),entityType:"quote",entityId:id,action:"quote.issued",occurredAt:now,metadata:{enquiryId:q.enquiryId,version:u.version}});return frozen(u);});},
async decide(p,{quoteId,expectedVersion,decision}={}){principal(p,WRITE);const id=text(quoteId,"quoteId",128);if(!["accepted","rejected"].includes(decision))throw new DomainError("VALIDATION_ERROR","Decision must be accepted or rejected.");if(!Number.isInteger(expectedVersion)||expectedVersion<1)throw new DomainError("VERSION_REQUIRED","expectedVersion is required.");return repository.withTenantTransaction(p,async tx=>{const q=await tx.getQuote(id);if(!q)throw new DomainError("NOT_FOUND","Quotation not found.",404);if(q.version!==expectedVersion)throw new DomainError("VERSION_CONFLICT","Quotation changed; refresh before retrying.",409);if(q.status!=="issued")throw new DomainError("INVALID_QUOTE_TRANSITION","Only issued quotations can receive a customer decision.");await requireOpenEnquiry(tx,q.enquiryId);const now=clock().toISOString();if(q.expiresAt&&new Date(q.expiresAt)<=new Date(now))throw new DomainError("QUOTE_EXPIRED","Expired quotations cannot receive a decision.");const u=await tx.updateQuote(id,expectedVersion,{status:decision,issuedAt:q.issuedAt,decidedAt:now,supersededAt:null,updatedAt:now,version:expectedVersion+1});if(!u)throw new DomainError("VERSION_CONFLICT","Quotation changed; refresh before retrying.",409);await tx.appendActivity({id:idFactory(),enquiryId:q.enquiryId,eventType:"quote."+decision,summary:"Quotation decision recorded",occurredAt:now,metadata:{quoteId:id,amountMinor:q.amountMinor,currency:"GBP",version:u.version}});await tx.appendAudit({id:idFactory(),entityType:"quote",entityId:id,action:"quote."+decision,occurredAt:now,metadata:{enquiryId:q.enquiryId,version:u.version}});return frozen(u);});}
,
async withdraw(p,{quoteId,expectedVersion}={}) {
  principal(p,WRITE);
  const id=text(quoteId,"quoteId",128);
  if(!Number.isInteger(expectedVersion)||expectedVersion<1) throw new DomainError("VERSION_REQUIRED","expectedVersion is required.");
  return repository.withTenantTransaction(p,async tx=>{
    const q=await tx.getQuote(id);
    if(!q) throw new DomainError("NOT_FOUND","Quotation not found.",404);
    if(q.version!==expectedVersion) throw new DomainError("VERSION_CONFLICT","Quotation changed; refresh before retrying.",409);
    if(q.status!=="issued") throw new DomainError("INVALID_QUOTE_TRANSITION","Only issued quotations can be withdrawn.");
    const now=clock().toISOString();
    if(q.expiresAt&&new Date(q.expiresAt)<=new Date(now)) throw new DomainError("QUOTE_EXPIRED","An expired quotation cannot be withdrawn.");
    const u=await tx.updateQuote(id,expectedVersion,{status:"withdrawn",issuedAt:q.issuedAt,decidedAt:null,supersededAt:null,updatedAt:now,version:expectedVersion+1});
    if(!u) throw new DomainError("VERSION_CONFLICT","Quotation changed; refresh before retrying.",409);
    await tx.appendActivity({id:idFactory(),enquiryId:q.enquiryId,eventType:"quote.withdrawn",summary:"Quotation withdrawn",occurredAt:now,metadata:{quoteId:id,version:u.version}});
    await tx.appendAudit({id:idFactory(),entityType:"quote",entityId:id,action:"quote.withdrawn",occurredAt:now,metadata:{enquiryId:q.enquiryId,version:u.version}});
    return frozen(u);
  });
},
async supersede(p,{quoteId,expectedVersion}={}) {
  principal(p,WRITE);
  const id=text(quoteId,"quoteId",128);
  if(!Number.isInteger(expectedVersion)||expectedVersion<1) throw new DomainError("VERSION_REQUIRED","expectedVersion is required.");
  return repository.withTenantTransaction(p,async tx=>{
    const q=await tx.getQuote(id);
    if(!q) throw new DomainError("NOT_FOUND","Quotation not found.",404);
    if(q.version!==expectedVersion) throw new DomainError("VERSION_CONFLICT","Quotation changed; refresh before retrying.",409);
    if(!["draft","issued"].includes(q.status)) throw new DomainError("INVALID_QUOTE_TRANSITION","Only draft or issued quotations can be superseded.");
    const now=clock().toISOString();
    const u=await tx.updateQuote(id,expectedVersion,{status:"superseded",issuedAt:q.issuedAt,decidedAt:null,supersededAt:now,updatedAt:now,version:expectedVersion+1});
    if(!u) throw new DomainError("VERSION_CONFLICT","Quotation changed; refresh before retrying.",409);
    await tx.appendActivity({id:idFactory(),enquiryId:q.enquiryId,eventType:"quote.superseded",summary:"Quotation superseded",occurredAt:now,metadata:{quoteId:id,version:u.version}});
    await tx.appendAudit({id:idFactory(),entityType:"quote",entityId:id,action:"quote.superseded",occurredAt:now,metadata:{enquiryId:q.enquiryId,version:u.version}});
    return frozen(u);
  });
},
async expireDue(p,{limit=50}={}) {
  principal(p,WRITE);
  if(!Number.isInteger(limit)||limit<1||limit>100) throw new DomainError("VALIDATION_ERROR","limit must be from 1 to 100.");
  return repository.withTenantTransaction(p,async tx=>{
    const now=clock().toISOString();
    const due=await tx.listDueQuotes({asOf:now,limit});
    const expired=[];
    for(const q of due) {
      if(q.status!=="issued"||!q.expiresAt||new Date(q.expiresAt)>new Date(now)) continue;
      const u=await tx.updateQuote(q.id,q.version,{status:"expired",issuedAt:q.issuedAt,decidedAt:null,supersededAt:null,updatedAt:now,version:q.version+1});
      if(!u) throw new DomainError("VERSION_CONFLICT","A quotation changed during expiry processing; retry the batch.",409);
      await tx.appendActivity({id:idFactory(),enquiryId:q.enquiryId,eventType:"quote.expired",summary:"Quotation expired",occurredAt:now,metadata:{quoteId:q.id,version:u.version}});
      await tx.appendAudit({id:idFactory(),entityType:"quote",entityId:q.id,action:"quote.expired",occurredAt:now,metadata:{enquiryId:q.enquiryId,version:u.version}});
      expired.push(frozen(u));
    }
    return expired;
  });
}
});}
