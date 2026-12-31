(function(){
"use strict";
// Browser-only protocol; never sends keys, food names, raw activities or health details.
const MARKER='sikdan-fit-link-v1';
const validNumber=(x,max)=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=max;
const validDate=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'));
const seoulDay=t=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
const isoTime=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(x)&&Number.isFinite(Date.parse(x));
function normalizeIntake(x,date,sentAt,entries){
 if(!x||!isoTime(x.at)||seoulDay(Date.parse(x.at))!==date||Date.parse(x.at)>Date.parse(sentAt)||!['kcal','carb','protein','fat'].every(k=>validNumber(x[k],100000))||!Number.isInteger(x.entries)||x.entries<1||x.entries>entries)return null;
 return {at:x.at,kcal:x.kcal,carb:x.carb,protein:x.protein,fat:x.fat,entries:x.entries};
}
function normalizeIntervals(x,date,sentAt,activities){
 if(!Array.isArray(x)||x.length>Math.min(24,activities))return [];
 return x.filter(t=>t&&isoTime(t.startAt)&&isoTime(t.endAt)&&seoulDay(Date.parse(t.startAt))===date&&Date.parse(t.startAt)<=Date.parse(sentAt)&&Date.parse(t.endAt)>Date.parse(t.startAt)&&Date.parse(t.endAt)-Date.parse(t.startAt)<=86400000&&Date.parse(t.endAt)<=Date.parse(sentAt)+5*60000).map(t=>({startAt:t.startAt,endAt:t.endAt}));
}
function normalizeFitSummary(input,role){
 if(!input||input.role!==role||input.version!==1||!Array.isArray(input.days)||input.days.length>95||typeof input.sentAt!=='string'||!Number.isFinite(Date.parse(input.sentAt))||Math.abs(Date.now()-Date.parse(input.sentAt))>366*86400000)return null;
 const days=[],seen=new Set();
 for(const x of input.days){
  if(!x||!validDate(x.date)||seen.has(x.date))return null;
  seen.add(x.date);
  if(role==='diet'){
   if(!['kcal','protein','carb','fat'].every(k=>validNumber(x[k],100000))||!Number.isInteger(x.entries)||!validNumber(x.entries,1000)||!x.entries)return null;
   const timedEntries=Number.isInteger(x.timedEntries)&&validNumber(x.timedEntries,x.entries)?x.timedEntries:0;
   const lastIntake=timedEntries?normalizeIntake(x.lastIntake,x.date,input.sentAt,timedEntries):null;
   days.push({date:x.date,kcal:x.kcal,protein:x.protein,carb:x.carb,fat:x.fat,entries:x.entries,lastLoggedAt:typeof x.lastLoggedAt==='string'&&Number.isFinite(Date.parse(x.lastLoggedAt))?x.lastLoggedAt:null,timedEntries:lastIntake?timedEntries:0,lastIntake});
  }else if(role==='workout'){
   if(!validNumber(x.minutes,1440)||!validNumber(x.distance,1000)||!(x.kcal===null||validNumber(x.kcal,20000))||!Number.isInteger(x.activities)||!validNumber(x.activities,1000)||!x.activities||!['garmin','csv','manual'].includes(x.source)||!Number.isInteger(x.kcalKnown)||!validNumber(x.kcalKnown,x.activities))return null;
   days.push({date:x.date,minutes:x.minutes,distance:x.distance,kcal:x.kcal,activities:x.activities,source:x.source,kcalKnown:x.kcalKnown,intervals:normalizeIntervals(x.intervals,x.date,input.sentAt,x.activities)});
  }else return null;
 }
 return {role,version:1,sentAt:input.sentAt,days};
}
function makeFitLink({role,remoteURL,snapshot,onRemote,onStatus}){
 const url=new URL(remoteURL),origin=url.origin,remote=role==='diet'?'workout':'diet';
 let peer=null,nonce='',timer=null,started=0,lastReceived=0,lastPayload='',disposed=false;
 const status=(state)=>{if(!disposed)onStatus(state)};
 function send(type,payload){if(!peer||!nonce)return;try{peer.postMessage({marker:MARKER,nonce,role,type,...(payload?{payload}:{})},origin)}catch{}}
 function disconnect(notify=true){if(notify)send('bye');peer=null;nonce='';lastReceived=0;lastPayload='';if(timer)clearInterval(timer);timer=null;status('idle')}
 function push(force=false){
  if(!peer||!nonce)return;
  try{if(peer.closed){disconnect(false);status('closed');return}}catch{}
  if(!lastReceived){if(Date.now()-started>90000){disconnect(false);status('timeout');return}send('hello');return}
  if(Date.now()-lastReceived>60000)status('waiting');
  const data=normalizeFitSummary(snapshot(),role);if(!data)return;
  const serialized=JSON.stringify(data.days);
  if(force||serialized!==lastPayload){lastPayload=serialized;send('data',data)}
  else send('hello');
 }
 function setup(w,n){if(peer&&peer!==w)send('bye');if(timer)clearInterval(timer);peer=w;nonce=n;started=Date.now();lastReceived=0;lastPayload='';status('waiting');timer=setInterval(()=>push(),4000);push()}
 function receive(e){
  const m=e.data;if(!peer||e.origin!==origin||e.source!==peer||!m||m.marker!==MARKER||m.nonce!==nonce||m.role!==remote)return;
  if(m.type==='bye'){disconnect(false);status('closed');return}
  if(m.type==='hello'){const was=!lastReceived;lastReceived=Date.now();const data=normalizeFitSummary(snapshot(),role);if(data){lastPayload=JSON.stringify(data.days);send('data',data)}if(was)status('waiting');return}
  if(m.type==='data'){
   const data=normalizeFitSummary(m.payload,remote);if(!data)return;
   const first=!lastReceived;lastReceived=Date.now();onRemote(data);status('linked');if(first)push(true)
  }
 }
 function open(){
  if(disposed)return;
  if(peer){try{if(!peer.closed){peer.focus();push(true);return}}catch{}}
  const n=crypto.randomUUID(),dest=new URL(remoteURL);dest.hash='fitlink='+n;
  const child=window.open(dest.toString(),'_blank');
  if(!child){status('blocked');return}
  setup(child,n)
 }
 const wake=()=>push(true);
 window.addEventListener('message',receive);window.addEventListener('focus',wake);window.addEventListener('storage',wake);document.addEventListener('visibilitychange',wake);
 const hash=new URLSearchParams(window.location.hash.slice(1)),incoming=hash.get('fitlink');
 if(incoming&&/^[a-f\d-]{36}$/i.test(incoming)){
  // The random challenge is only a session identifier. Never put data or credentials in a URL.
  history.replaceState(null,'',window.location.pathname+window.location.search);
  if(window.opener)setup(window.opener,incoming);else status('blocked');
 }
 return {open,push,disconnect:()=>disconnect(true),dispose:()=>{disconnect(false);disposed=true;window.removeEventListener('message',receive);window.removeEventListener('focus',wake);window.removeEventListener('storage',wake);document.removeEventListener('visibilitychange',wake)}};
}

const CACHE='sikdan_workout_summary_v1', REMOTE='https://nae-undong-jaeho.adoredsiren8193.chatgpt.site/';
const labels={idle:'연결 전',waiting:'연결 중 · 운동 앱을 열어 주세요',linked:'운동 앱 연결됨',closed:'운동 창 닫힘 · 마지막 요약 표시',timeout:'연결되지 않음 · 다시 시도',blocked:'새 창 연결 실패 · 팝업 허용 또는 운동 앱에서 연결'};
let summary=null,status='idle';
try{summary=normalizeFitSummary(JSON.parse(localStorage.getItem(CACHE)||'null'),'workout')}catch{}
const el=id=>document.getElementById(id), round=n=>Math.round(n*10)/10;
function snapshot(){
 const now=new Date(),today=koreaToday(now),cut=new Date(now.getTime()-89*86400000);
 let saved=store;try{const v=JSON.parse(localStorage.getItem(SKEY)||'null');if(v&&v.days)saved=v}catch{}
 const days=[];
 for(const [date,list] of Object.entries(saved.days||{})){
  if(!Array.isArray(list)||!list.length||date<koreaToday(cut)||date>today||!validDate(date))continue;
  const sums={kcal:0,carb:0,protein:0,fat:0};
  for(const item of list)for(const k of Object.keys(sums)){const v=Number(item[k]);if(Number.isFinite(v)&&v>=0)sums[k]+=v}
  for(const k of Object.keys(sums))sums[k]=round(sums[k]);
  const timed=list.map(item=>({item,at:eatenMillis(date,item.eatenTime)})).filter(row=>row.at!==null&&row.at<=now.getTime());
  const latest=timed.length?Math.max(...timed.map(row=>row.at)):null;
  let lastIntake=null;
  if(latest!==null){const group=timed.filter(row=>row.at===latest);const values={kcal:0,carb:0,protein:0,fat:0};for(const row of group)for(const k of Object.keys(values)){const v=Number(row.item[k]);if(Number.isFinite(v)&&v>=0)values[k]+=v;}for(const k of Object.keys(values))values[k]=round(values[k]);lastIntake={at:new Date(latest).toISOString(),...values,entries:group.length};}
  days.push({date,...sums,entries:list.length,lastLoggedAt:null,timedEntries:timed.length,lastIntake});
 }
 return {role:'diet',version:1,sentAt:now.toISOString(),days:days.sort((a,b)=>a.date.localeCompare(b.date))};
}
function timeLabel(ms){return new Date(ms).toLocaleTimeString('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});}
function gapLabel(ms){const min=Math.round(ms/60000);return (min>=60?Math.floor(min/60)+'시간 '+(min%60?min%60+'분':''):min+'분').trim();}
function compareWorkoutFood(record){
 const host=el('fitTiming');if(!host)return;
 host.replaceChildren();host.hidden=!record;if(!record)return;
 const head=document.createElement('b');head.textContent='운동 전후 섭취 기록';host.appendChild(head);
 const hint=document.createElement('p');hint.style.color='var(--muted)';
 const intervals=record.intervals||[];
 if(!intervals.length){hint.textContent='운동 시작·종료 시각이 있는 가민 기록을 동기화하면 시간 간격을 비교해요.';host.appendChild(hint);return;}
 const times=[];
 for(const [date,items] of Object.entries(store.days||{})){if(!Array.isArray(items))continue;for(const item of items){const at=eatenMillis(date,item.eatenTime);if(at!==null&&at<=Date.now())times.push(at);}}
 const sorted=intervals.slice().sort((a,b)=>Date.parse(b.startAt)-Date.parse(a.startAt));
 for(const s of sorted.slice(0,6)){
  const start=Date.parse(s.startAt),end=Date.parse(s.endAt);
  const before=times.filter(t=>t<=start&&start-t<=86400000).sort((a,b)=>b-a)[0];
  const after=times.filter(t=>t>=end&&t-end<=86400000).sort((a,b)=>a-b)[0];
  const row=document.createElement('div');row.className='fit-timing-row';
  const title=document.createElement('b');title.textContent=timeLabel(start)+'–'+timeLabel(end)+' 운동 (종료 추정)';
  const detail=document.createElement('div');detail.textContent='운동 전 '+(before!==undefined?timeLabel(before)+' · '+gapLabel(start-before)+' 전':'시각 기록 없음')+' / 운동 후 '+(after!==undefined?timeLabel(after)+' · '+gapLabel(after-end)+' 후':'시각 기록 없음');
  row.append(title,detail);host.appendChild(row);
 }
 hint.textContent='기록된 음식 중 24시간 이내의 가장 가까운 시각 기준 · 미기록 음식은 비교할 수 없어요.'+(sorted.length>6?' 최근 운동 6건만 표시.':'');host.appendChild(hint);
}
function renderWorkout(){
 const record=summary?.days.find(d=>d.date===view);
 const stamp=summary?new Date(summary.sentAt).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Seoul'}):'';
 el('fitStatus').textContent=labels[status]+(stamp?' · '+stamp:'');
 el('fitKcal').textContent=record&&record.kcal!==null?Math.round(record.kcal).toLocaleString('ko-KR'):'—';
 el('fitMinutes').textContent=record?round(record.minutes).toLocaleString('ko-KR'):'—';
 el('fitDistance').textContent=record?round(record.distance).toLocaleString('ko-KR'):'—';
 const source=record?({garmin:'Garmin 우선 통합',csv:'CSV 우선 통합',manual:'수동 운동'})[record.source]:'';
 el('fitNote').textContent=record?source+' 기록 '+record.activities+'건 · '+(record.kcalKnown<record.activities?'소모량 일부 또는 미기록 · ':'소모량은 추정값 · ')+'중복 합산 제외. 섭취 목표는 자동 변경하지 않아요.':summary?'이 날짜의 연동된 운동 기록이 없어요. 새 운동은 운동 앱에서 동기화하세요.':'가민과 운동 앱의 기록을 날짜별로 표시합니다. 섭취 목표에서 운동 칼로리를 자동 차감하지 않아요.';
 compareWorkoutFood(record);
}
function accept(data){summary=data;try{localStorage.setItem(CACHE,JSON.stringify(data))}catch{}renderWorkout()}
const link=makeFitLink({role:'diet',remoteURL:REMOTE,snapshot,onRemote:accept,onStatus:s=>{status=s;renderWorkout()}});
window.sikdanFitLink=link;window.renderSikdanWorkout=renderWorkout;
el('fitConnect').onclick=()=>link.open();el('fitDisconnect').onclick=()=>link.disconnect();
el('fitClear').onclick=()=>{if(confirm('가져온 운동 요약만 지울까요? 원래 운동 기록에는 영향이 없습니다.')){link.disconnect();summary=null;try{localStorage.removeItem(CACHE)}catch{}renderWorkout()}};
el('fitExport').onclick=()=>{const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(snapshot(),null,2)],{type:'application/json'}));a.href=url;a.download='식단연동-'+koreaToday()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
el('fitImport').onclick=()=>el('fitFile').click();
el('fitFile').onchange=async e=>{const f=e.target.files?.[0];if(!f)return;try{const data=normalizeFitSummary(JSON.parse(await f.text()),'workout');if(!data)throw Error('');accept(data);toast()}catch{alert('운동 요약 파일을 확인해 주세요.')}finally{e.target.value=''}};
window.addEventListener('storage',e=>{if(e.key===CACHE){try{summary=normalizeFitSummary(JSON.parse(localStorage.getItem(CACHE)||'null'),'workout')}catch{}renderWorkout()}});
renderWorkout();
})();