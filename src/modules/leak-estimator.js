const currency=new Intl.NumberFormat("en-GB",{style:"currency",currency:"GBP",maximumFractionDigits:0});
export function initLeakEstimator(){
  const form=document.querySelector("#leak-form");if(!form)return;
  const quotes=form.elements.quotes,average=form.elements.average,unfollowed=form.elements.unfollowed,assumption=form.elements.assumption;
  const result=document.querySelector("#calc-result"),value=document.querySelector("#exposure-value"),potential=document.querySelector("#potential-value"),explanation=document.querySelector("#calc-explanation"),rangeOutput=document.querySelector("#assumption-value");
  const updateRange=()=>{rangeOutput.value=`${assumption.value}%`;rangeOutput.textContent=`${assumption.value}%`;};
  assumption.addEventListener("input",updateRange);updateRange();
  form.addEventListener("submit",event=>{
    event.preventDefault();
    result.hidden=true;
    const q=Number(quotes.value),avg=Number(average.value),u=Number(unfollowed.value),share=Number(assumption.value);
    if(!form.reportValidity())return;
    if(u>q){unfollowed.setCustomValidity("This cannot exceed the number of quotes sent in a month.");unfollowed.reportValidity();unfollowed.setCustomValidity("");return;}
    const exposed=u*avg,scenario=exposed*(share/100);
    value.textContent=currency.format(exposed);potential.textContent=currency.format(scenario);
    explanation.textContent=`Based on ${u} quote(s) without a planned follow-up at an average value of ${currency.format(avg)}, using your own ${share}% scenario assumption. It is not a prediction of what you will win.`;
    result.hidden=false;result.scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"nearest"});
  });
  document.querySelector("#reset-calculator").addEventListener("click",()=>{result.hidden=true;form.scrollIntoView({behavior:"smooth",block:"nearest"});});
}
