/* Demo datasets for the browser edition: 12 months of made-up visits for three small businesses,
   ending today, so the demo always looks current. (Generator shared with the Axtion website demo.) */
(function () {
"use strict";
const dayKey=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
function rng(seed){return function(){seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
function pick(r,items){let tot=items.reduce((s,i)=>s+i[1],0),x=r()*tot;for(const i of items){if((x-=i[1])<=0)return i[0]}return items[items.length-1][0]}
function days(n){const out=[],t=new Date();t.setHours(0,0,0,0);for(let i=n-1;i>=0;i--){const d=new Date(t);d.setDate(t.getDate()-i);out.push(d)}return out}
function gen(kind){
  const r=rng(kind==='barber'?11:kind==='clinic'?22:33),rows=[];const all=days(365);
  all.forEach((d,idx)=>{
    const dow=d.getDay(),growth=1+idx/365*0.35,season=1+0.12*Math.sin((d.getMonth()+1)/12*Math.PI*2);
    if(kind==='barber'){
      if(dow===1)return;
      const base=[0,0,14,15,19,26,32][dow]*growth*(d.getMonth()===11?1.15:1);
      const n=Math.max(0,Math.round(base*(0.8+r()*0.4)));
      for(let i=0;i<n;i++){
        const svc=pick(r,[['Haircut',34],['Skin fade',28],['Haircut + beard',18],['Beard trim',10],['Kids cut',7],['Hot towel shave',3]]);
        const price={'Haircut':35,'Skin fade':40,'Haircut + beard':50,'Beard trim':20,'Kids cut':25,'Hot towel shave':35}[svc];
        const tip=Math.round(price*(r()<0.6?0.15:r()<0.5?0.1:0));
        const hr=dow===0?10+Math.floor(r()*6):dow===6?9+Math.floor(r()*9):10+Math.floor(r()*10);
        rows.push({Date:dayKey(d)+' '+String(hr).padStart(2,'0')+':'+(r()<0.5?'00':'30'),Service:svc,Barber:pick(r,[['Marco',38],['Jay',34],['Priya',28]]),Channel:pick(r,[['Online booking',45+idx/365*20],['Walk-in',35],['Phone',20-idx/365*8]]),Client:r()<0.27?'New':'Returning',Revenue:price,Tip:tip});
      }
    }else if(kind==='clinic'){
      if(dow===0)return;
      const base=[0,22,24,23,25,21,9][dow]*growth;
      const n=Math.max(0,Math.round(base*(0.85+r()*0.3)));
      for(let i=0;i<n;i++){
        const svc=pick(r,[['Physio follow-up',44],['Physio assessment',16],['Massage therapy',24],['Sports rehab',10],['Orthotics fitting',6]]);
        const price={'Physio follow-up':95,'Physio assessment':120,'Massage therapy':110,'Sports rehab':105,'Orthotics fitting':180}[svc];
        const status=pick(r,[['Attended',88],['No-show',5+(d.getMonth()===0?3:0)],['Cancelled',7]]);
        rows.push({Date:dayKey(d)+' '+String(8+Math.floor(r()*11)).padStart(2,'0')+':00',Service:svc,Practitioner:pick(r,[['Dr. Lee (PT)',35],['Sara (PT)',33],['Omar (RMT)',32]]),Payer:pick(r,[['Insurance',62],['Direct pay',30],['WSIB/MVA',8]]),Status:status,Revenue:status==='Attended'?price:(status==='No-show'?40:0)});
      }
    }else{
      const winter=[11,0,1,2].includes(d.getMonth()),summer=[5,6,7].includes(d.getMonth());
      const base=(dow===0?2:dow===6?4:9)*(winter?1.5:summer?1.25:0.85)*growth;
      const n=Math.max(0,Math.round(base*(0.7+r()*0.6)));
      for(let i=0;i<n;i++){
        const type=winter?pick(r,[['Furnace repair',40],['Furnace install',8],['Maintenance',22],['Water heater',15],['Duct cleaning',8],['AC repair',2],['AC install',1]]):summer?pick(r,[['AC repair',36],['AC install',12],['Maintenance',20],['Water heater',12],['Duct cleaning',10],['Furnace repair',6]]):pick(r,[['Maintenance',32],['Furnace repair',16],['AC repair',12],['Water heater',16],['Duct cleaning',14],['Furnace install',5],['AC install',5]]);
        const val={'Furnace repair':[280,520],'Furnace install':[4200,6800],'Maintenance':[129,189],'Water heater':[350,2400],'Duct cleaning':[349,499],'AC repair':[260,480],'AC install':[3800,6200]}[type];
        rows.push({Date:dayKey(d)+' '+String(7+Math.floor(r()*12)).padStart(2,'0')+':00',Job:type,Technician:pick(r,[['Dave',30],['Luis',28],['Amir',24],['Kevin',18]]),Area:pick(r,[['Mississauga',28],['Brampton',22],['Etobicoke',18],['Oakville',16],['Vaughan',16]]),'Lead source':pick(r,[['Google',40],['Referral',25],['Repeat customer',20],['Phone call',15]]),Revenue:Math.round(val[0]+r()*(val[1]-val[0]))});
      }
    }
  });
  return rows;
}
const toCSV = (rows) => {
  const cols = Object.keys(rows[0]);
  const q = (v) => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  return [cols.join(","), ...rows.map((r) => cols.map((c) => q(r[c])).join(","))].join("\n");
};
const withId = (rows, label, start) => rows.map((r, i) => ({ [label]: start + i, ...r }));
window.DATALENS_SAMPLES = () => [
  { name: "Demo Barbershop", filename: "barbershop-visits.csv", text: toCSV(withId(gen("barber"), "Booking ID", 100001)) },
  { name: "Demo Clinic", filename: "clinic-appointments.csv", text: toCSV(withId(gen("clinic"), "Appointment ID", 500001)) },
  { name: "Demo HVAC", filename: "hvac-jobs.csv", text: toCSV(withId(gen("hvac"), "Job ID", 70001)) },
];
})();
