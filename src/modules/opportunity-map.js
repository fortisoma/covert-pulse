const stages = [
  {id:"enquiry",label:"Enquiry",title:"A new opportunity arrives.",text:"A call, email, website form or referral creates a new opportunity. The first question is simple: who owns it, and what happens next?",risk:"No clear owner. No reliable record. A message buried in a busy inbox.",move:"Capture the enquiry and assign a next action."},
  {id:"response",label:"Response",title:"The first reply sets the pace.",text:"A prompt, helpful response reassures the prospect that their request has been understood and gives the conversation somewhere to go.",risk:"Slow replies, missed calls and inconsistent handovers.",move:"Set a realistic response standard and a simple handoff."},
  {id:"survey",label:"Site visit",title:"Understand the work before pricing it.",text:"For work that needs a survey, the visit should capture the information needed to prepare a clear, accurate quotation.",risk:"Missing details, unclear scope and quotes delayed by avoidable rework.",move:"Use a repeatable survey checklist and define who prepares the quote."},
  {id:"quote",label:"Quotation",title:"A quote should never disappear into silence.",text:"The quotation is recorded with its value, date, owner and agreed next step. The team knows what is awaiting a decision.",risk:"Quotes sent without a follow-up date or a visible decision status.",move:"Record the quote and schedule the next conversation."},
  {id:"followup",label:"Follow-up",title:"Make the next conversation easy.",text:"A thoughtful follow-up checks that the proposal arrived, answers questions and clarifies whether the prospect wants to proceed.",risk:"Nobody follows up, or the prospect receives a generic message at the wrong time.",move:"Use a considerate sequence with a clear stop point."},
  {id:"outcome",label:"Outcome",title:"Learn from every decision.",text:"Record whether the opportunity was won, lost, deferred or is still open. Use the reason to improve the process.",risk:"No feedback loop. The same avoidable gaps repeat next month.",move:"Close the loop and review patterns regularly."}
];
export function initOpportunityMap(){
  const buttons=[...document.querySelectorAll("[data-stage]")];
  const fields={kicker:document.querySelector("#stage-kicker"),title:document.querySelector("#stage-title"),text:document.querySelector("#stage-text"),risk:document.querySelector("#stage-risk"),move:document.querySelector("#stage-move")};
  if(!buttons.length||!fields.title)return;
  buttons.forEach((button,index)=>button.addEventListener("click",()=>{
    const stage=stages.find(item=>item.id===button.dataset.stage);if(!stage)return;
    buttons.forEach(item=>{const active=item===button;item.classList.toggle("is-active",active);item.setAttribute("aria-pressed",String(active));});
    fields.kicker.textContent=`STAGE ${stage.id==="enquiry"?"01":String(index+1).padStart(2,"0")} / ${stage.label.toUpperCase()}`;
    fields.title.textContent=stage.title;fields.text.textContent=stage.text;fields.risk.textContent=stage.risk;fields.move.textContent=stage.move;
    const foot=document.querySelector(".map-interface-foot span:first-child");if(foot)foot.textContent=`${String(index+1).padStart(2,"0")} / 06`;
  }));
}
