/* Accounts, corrective actions, notifications and phone push. Loaded after ui.js. */
const CA_LABEL={reported:"Reported – waiting for admin",open:"Open – correction needed",submitted:"Correction sent – waiting for admin",closed:"Closed",declined:"Declined"};
const CA_SHORT={reported:"Reported",open:"Open",submitted:"Review",closed:"Closed",declined:"Declined"};
const BADC=["Fair","Needs Repair","Out of Service","Missing"];
const caOf=n=>CAS.find(c=>c.n==n&&["reported","open","submitted"].includes(c.status));
const itemOf=n=>ITEMS.find(i=>i.n==n);
const when=t=>{try{return new Date(t).toLocaleString([], {dateStyle:"medium",timeStyle:"short"})}catch(e){return t}};
const isMine=i=>ME&&ME.role=="team"&&i.own==ME.team;
// ---------- IndexedDB (lets the service worker read the sign-in token) ----------
const idb=(m,k,v)=>new Promise(ok=>{try{const r=indexedDB.open("hse",1);r.onupgradeneeded=()=>r.result.createObjectStore("kv");r.onsuccess=()=>{const tx=r.result.transaction("kv","readwrite");m=="set"?tx.objectStore("kv").put(v,k):tx.objectStore("kv").delete(k);tx.oncomplete=()=>ok()};r.onerror=()=>ok()}catch(e){ok()}});
// ---------- photos ----------
const askFile=(cb,cam)=>{const f=document.createElement("input");f.type="file";f.accept="image/*";if(cam)f.setAttribute("capture","environment");f.onchange=()=>f.files[0]&&cb(f.files[0]);f.click()};
const takePhoto=cb=>{if(matchMedia("(pointer:coarse)").matches||!navigator.mediaDevices?.getUserMedia)askFile(cb,true);else{camCb=cb;cm.showModal();startCam()}};
function photoWidget(root,label){root.innerHTML=`<span class="pl">${label}</span><div class="pv"><span>No photo yet</span></div><div class="pbtn"><button type="button" class="btn" data-w="cam">📷 Take photo</button><button type="button" class="btn s" data-w="file">🖼 Choose file</button></div>`;
 let file=null;const set=f=>{file=f;root.querySelector(".pv").innerHTML=`<img src="${URL.createObjectURL(f)}" alt="">`};
 root.querySelector("[data-w=cam]").onclick=()=>takePhoto(set);root.querySelector("[data-w=file]").onclick=()=>askFile(set,false);return{get:()=>file}}
const upPhoto=async f=>(await API("POST","/api/photo",{dataUrl:await shrink(f)})).url;
const imgs=(a)=>a.filter(x=>x[1]).map(([t,u])=>`<figure class="cf"><div class="ph big" data-z="${esc(u)}" data-t="${esc(t)}"><img src="${esc(u)}" alt=""><span class="zm">⤢</span></div><figcaption>${esc(t)}</figcaption></figure>`).join("");
// ---------- generic dialog ----------
const cad=document.createElement("dialog");cad.id="cad";document.body.appendChild(cad);
const dlgOpen=h=>{cad.innerHTML=`<div class="fm">${h}</div>`;if(!cad.open)cad.showModal();cad.querySelectorAll("[data-x]").forEach(b=>b.onclick=()=>cad.close())};
async function busy(btn,fn){btn.disabled=true;try{await fn()}catch(e){toast(e.message||"Failed")}finally{btn.disabled=false}}
const itemHead=i=>`<div class="ih"><b>${esc(i.type)}</b> · ${esc(i.loc||"no location")} <span class="note">#${i.n}</span><br>${pill(i.cond)} <span class="note">Responsible: ${esc(TEAMS[i.own]||"")}</span></div>`;
// ---------- item card buttons ----------
const _ih=itemHTML;itemHTML=function(i,btn=true){let h=_ih(i,btn);if(!ME)return h;const c=caOf(i.n);let b="";
 if(c)b=`<span class="pill ca-${c.status}">${CA_LABEL[c.status]}</span> <button class="btn s" data-ca="view:${c.id}">Details</button>`+(isMine(i)&&c.status=="open"?` <button class="btn" data-ca="fix:${c.id}">Send correction</button>`:"");
 else if(isMine(i))b=`<button class="btn s" data-ca="report:${i.n}">⚠ Report issue</button>`;
 else if(ME.role=="admin")b=`<button class="btn s" data-ca="open:${i.n}">Open corrective action</button>`;
 return h.replace(/<\/div><\/div>$/,`<div class="cab">${b}</div></div></div>`)};
document.addEventListener("click",e=>{const b=e.target.closest("[data-ca]");if(!b)return;e.stopPropagation();e.preventDefault();const[a,id]=b.dataset.ca.split(":");({report:caReport,open:caOpen,fix:caFix,view:caDetail})[a](+id)},true);
// ---------- team: report an issue ----------
function caReport(n){const i=itemOf(n);dlgOpen(`<h3>Report issue</h3>${itemHead(i)}<label>Condition<select id="rc">${BADC.map(c=>`<option>${c}</option>`).join("")}</select></label><label>What is wrong?<textarea id="rn" rows="3"></textarea></label><div class="phb" id="rp"></div><div class="row2"><button class="btn s" data-x>Cancel</button><button class="btn" id="rs">Send to admin</button></div>`);
 const w=photoWidget($("#rp"),"Photo of the problem (optional)");$("#rs").onclick=function(){busy(this,async()=>{const f=w.get();await API("POST","/api/ca/report",{n,cond:$("#rc").value,note:$("#rn").value,photo:f?await upPhoto(f):""});cad.close();toast("Sent to admin");await load()})}}
// ---------- team: send the correction ----------
function caFix(id){const c=CAS.find(x=>x.id==id),i=itemOf(c.n);dlgOpen(`<h3>Send correction</h3>${itemHead(i)}${c.status=="open"&&c.ev.at(-1).act=="rejected"?`<p class="rej">Rejected: ${esc(c.ev.at(-1).note)}</p>`:""}<label>What was done?<textarea id="fn" rows="3"></textarea></label><div class="phb" id="fp"></div><div class="row2"><button class="btn s" data-x>Cancel</button><button class="btn" id="fs">Send to admin</button></div>`);
 const w=photoWidget($("#fp"),"Photo after correction (required)");$("#fs").onclick=function(){busy(this,async()=>{const f=w.get();if(!f)throw{message:"Attach the correction photo"};await API("POST","/api/ca/submit",{id,note:$("#fn").value,photo:await upPhoto(f)});cad.close();toast("Correction sent");await load()})}}
// ---------- admin: open a corrective action ----------
function caOpen(n){const i=itemOf(n);dlgOpen(`<h3>Open corrective action</h3>${itemHead(i)}<label>Condition<select id="oc">${BADC.map(c=>`<option ${c==(i.cond=="Good"?"Needs Repair":i.cond)?"selected":""}>${c}</option>`).join("")}</select></label><label>Instructions for ${esc(TEAMS[i.own]||"the team")}<textarea id="on" rows="3"></textarea></label><div class="row2"><button class="btn s" data-x>Cancel</button><button class="btn" id="os">Send to team</button></div>`);
 $("#os").onclick=function(){busy(this,async()=>{await API("POST","/api/ca/open",{n,cond:$("#oc").value,note:$("#on").value});cad.close();toast("Team notified");await load()})}}
// ---------- details + admin decision ----------
function caDetail(id){const c=CAS.find(x=>x.id==id);if(!c)return;const i=itemOf(c.n)||{n:c.n,type:"Item",loc:"",cond:c.cond,own:c.team};
 const evs=c.ev.map(e=>`<li><b>${esc(e.act)}</b> · ${esc(e.by)} <span class="note">${when(e.t)}</span>${e.note?`<br>${esc(e.note)}`:""}${e.photo?`<br><span class="thumb" data-z="${esc(e.photo)}" data-t="${esc(e.act)}"><img src="${esc(e.photo)}" alt="" loading="lazy"></span>`:""}</li>`).reverse().join("");
 const dec=ME.role=="admin"&&["reported","submitted"].includes(c.status),fix=isMine(i)&&c.status=="open";
 dlgOpen(`<h3>Corrective action #${c.id}</h3>${itemHead(i)}<p><span class="pill ca-${c.status}">${CA_LABEL[c.status]}</span> ${pill(c.cond)}</p>${c.note?`<p>${esc(c.note)}</p>`:""}<div class="cfs">${imgs([["Item photo",photo(i)],["Problem",c.photo],["Correction",c.fix_photo]])}</div>${dec?`<label>${c.status=="reported"?"Note / reason":"Note / reason (required to reject)"}<textarea id="dn" rows="2"></textarea></label><div class="row2"><button class="btn bad" id="dr">Reject</button><button class="btn" id="da">Accept</button></div>`:""}${fix?`<button class="btn" id="df">Send correction</button>`:""}<details class="hist"><summary>History (${c.ev.length})</summary><ul>${evs}</ul></details><button class="btn s" data-x>Close</button>`);
 const d=(accept)=>function(){busy(this,async()=>{await API("POST","/api/ca/decide",{id,accept,note:$("#dn").value});cad.close();toast(accept?"Accepted":"Rejected");await load()})};
 if(dec){$("#da").onclick=d(true);$("#dr").onclick=d(false)}if(fix)$("#df").onclick=()=>caFix(id)}
// ---------- Actions tab ----------
function caView(){const f=$("#caf").value,list=CAS.filter(c=>f=="all"||["reported","open","submitted"].includes(c.status));
 const w=ME&&ME.role=="admin"?list.filter(c=>["reported","submitted"].includes(c.status)).length:0;
 $("#cal").innerHTML=(w?`<div class="wait">${w} waiting for your decision</div>`:"")+(list.map(c=>{const i=itemOf(c.n)||{type:"Item",loc:"",n:c.n},p=photo(i);return `<div class="cac" data-ca="view:${c.id}"><div class="ph"${p?` style="background-image:url('${esc(p)}')"`:""}></div><div><b>${esc(i.type)}</b> · ${esc(i.loc)} <span class="note">#${c.n}</span><br><span class="pill ca-${c.status}">${CA_SHORT[c.status]}</span> ${pill(c.cond)}${ME.role=="admin"?` <span class="note">${esc(TEAMS[c.team]||"")}</span>`:""}<br><span class="note">${when(c.updated)}</span>${c.note?`<br>${esc(c.note.slice(0,100))}`:""}</div></div>`}).join("")||"<p class=\"empty\">Nothing here.</p>")}
// ---------- header: bell, accounts, tabs ----------
function caApplyRole(){const on=!!ME;$("#bell").style.display=on?"":"none";$("#acc").style.display=ME&&ME.role=="admin"?"":"none";document.querySelector("nav [data-v=ca]").style.display=on?"":"none";
 const n=on?UNREAD:0;$("#bc").textContent=n?n:"";$("#bell").classList.toggle("has",!!n);const ac=on?CAS.filter(c=>ME.role=="admin"?["reported","submitted"].includes(c.status):c.status=="open").length:0;const t=document.querySelector("nav [data-v=ca] i");if(t)t.textContent=ac?ac:"";
 if(!on&&view=="ca"){view="map";document.querySelector("nav [data-v=map]").click()}}
$("#caf").onchange=caView;
async function markRead(ids){await API("POST","/api/notifs/read",ids?{ids}:{all:true}).catch(()=>{})}
function bellOpen(){const row=n=>`<div class="nr${n.read?"":" un"}" data-nid="${n.id}" data-nca="${n.ca}"><div>${esc(n.text)}</div><span class="note">${when(n.created)}</span></div>`;
 dlgOpen(`<h3>Notifications</h3><div class="pushrow" id="pr"></div><div class="nl">${NOTIFS.map(row).join("")||'<p class="empty">No notifications.</p>'}</div><div class="row2"><button class="btn s" id="nall">Mark all read</button><button class="btn s" data-x>Close</button></div>`);
 cad.querySelectorAll("[data-nid]").forEach(el=>el.onclick=async()=>{const id=+el.dataset.nid,ca=+el.dataset.nca;await markRead([id]);const n=NOTIFS.find(x=>x.id==id);if(n&&!n.read){n.read=1;UNREAD=Math.max(0,UNREAD-1);caApplyRole()}if(ca&&CAS.find(c=>c.id==ca)){cad.close();caDetail(ca)}else el.classList.remove("un")});
 $("#nall").onclick=async()=>{await markRead();NOTIFS.forEach(n=>n.read=1);UNREAD=0;caApplyRole();cad.querySelectorAll(".un").forEach(e=>e.classList.remove("un"))};pushRow()}
$("#bell").onclick=bellOpen;
// ---------- phone push ----------
const u8=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
const standalone=()=>matchMedia("(display-mode: standalone)").matches||navigator.standalone===true;
async function pushSub(){const reg=await navigator.serviceWorker.ready,key=(await API("GET","/api/push/key")).key;let s=await reg.pushManager.getSubscription();if(!s)s=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:u8(key)});await API("POST","/api/push/subscribe",s.toJSON());return s}
async function pushRow(){const el=$("#pr");if(!el)return;const ios=/iphone|ipad|ipod/i.test(navigator.userAgent);
 if(!("serviceWorker" in navigator)||!("PushManager" in window)||!window.Notification){el.innerHTML=`<p class="note">${ios&&!standalone()?"To get phone notifications on iPhone: Share ⎙ → Add to Home Screen, then open the app from the Home Screen.":"This browser does not support phone notifications."}</p>`;return}
 if(Notification.permission=="granted"){el.innerHTML=`<p class="note ok">🔔 Phone notifications are on for this device.</p>`;pushSync();return}
 if(Notification.permission=="denied"){el.innerHTML=`<p class="note">Notifications are blocked for this site. Allow them in the browser/phone settings.</p>`;return}
 el.innerHTML=`<button class="btn" id="pe">🔔 Enable phone notifications</button>`;$("#pe").onclick=async()=>{try{if(await Notification.requestPermission()=="granted"){await pushSub();toast("Notifications enabled")}pushRow()}catch(e){toast("Could not enable: "+(e.message||e))}}}
async function pushSync(){try{if(ME&&"PushManager" in window&&Notification.permission=="granted")await pushSub()}catch(e){}}
// ---------- sign-in / out ----------
window.caAfterLogin=()=>{if(PW)idb("set","token",PW);pushSync()};
async function caLogout(){try{const reg=await navigator.serviceWorker.ready,s=await reg.pushManager.getSubscription();if(s)await API("DELETE","/api/push/subscribe",{endpoint:s.endpoint})}catch(e){}await idb("del","token");PW="";LS.del("sep_pw");await login("")}
if(PW)idb("set","token",PW);
navigator.serviceWorker&&navigator.serviceWorker.addEventListener("message",e=>{if(e.data&&e.data.type=="open-notifs"){load().then(()=>ME&&bellOpen())}});
if(/[?&]n=1/.test(location.search))setTimeout(()=>{ME&&bellOpen()},1500);
// ---------- accounts (admin) ----------
async function accOpen(){const r=await API("GET","/api/users"),T=r.teams,tn=Object.entries(T);
 const row=u=>`<tr class="${u.active?"":"off"}"><td><b>${esc(u.username)}</b><br><span class="note">${esc(u.name)}</span></td><td>${u.role=="admin"?"Admin":esc(u.teamName)}</td><td class="act">${u.username=="admin"?"":`<button class="btn s" data-u="pw:${u.id}">Password</button> <button class="btn s" data-u="tg:${u.id}:${u.active?0:1}">${u.active?"Disable":"Enable"}</button> <button class="btn s bad" data-u="del:${u.id}">Delete</button>`}</td></tr>`;
 dlgOpen(`<h3>Accounts</h3><div class="tw"><table class="ut">${r.users.map(row).join("")}</table></div><details class="hist" open><summary>Add account</summary><div class="fm2"><label>Username<input id="nu" autocapitalize="none" placeholder="e.g. night-shift"></label><label>Display name<input id="nn"></label><label>Password<input id="np" placeholder="min 4 characters"></label><label>Type<select id="nr"><option value="team">Team account</option><option value="admin">Admin</option></select></label><label id="ntl">Team<select id="nt">${tn.map(([k,v])=>`<option value="${k}">${esc(v)}</option>`).join("")}</select></label><button class="btn" id="na">Create account</button></div></details><p class="note">The main <b>admin</b> password is the ADMIN_PASSWORD secret in Cloudflare.</p><button class="btn s" data-x>Close</button>`);
 $("#nr").onchange=()=>$("#ntl").style.display=$("#nr").value=="admin"?"none":"";
 $("#na").onclick=function(){busy(this,async()=>{await API("POST","/api/users",{username:$("#nu").value,name:$("#nn").value,password:$("#np").value,role:$("#nr").value,team:$("#nt").value});toast("Account created");accOpen()})};
 cad.querySelectorAll("[data-u]").forEach(b=>b.onclick=async()=>{const[a,id,v]=b.dataset.u.split(":");try{
  if(a=="pw"){const p=prompt("New password (min 4 characters):");if(!p)return;await API("PATCH","/api/users/"+id,{password:p});toast("Password changed")}
  else if(a=="tg"){await API("PATCH","/api/users/"+id,{active:v=="1"})}
  else if(a=="del"){if(!confirm("Delete this account?"))return;await API("DELETE","/api/users/"+id)}
  accOpen()}catch(e){toast(e.message||"Failed")}})}
$("#acc").onclick=accOpen;
caApplyRole();
