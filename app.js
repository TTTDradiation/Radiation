const tg=window.Telegram?.WebApp;
if(tg){tg.ready();tg.expand();tg.setHeaderColor("#17182b");tg.setBackgroundColor("#17182b");}
const initData=tg?.initData||"";
const $=id=>document.getElementById(id);
let state=null, mineBusy=false;
async function api(url,method="GET",body=null){
  const res=await fetch(url,{method,headers:{"Content-Type":"application/json","X-Telegram-Init-Data":initData},body:body?JSON.stringify(body):undefined});
  const data=await res.json();if(!res.ok)throw new Error(data.error||"Ошибка");return data;
}
function render(data){
  state=data.player||data;
  $("coins").textContent=state.coins;
  $("player").textContent=state.first_name||"Игрок";
  $("level").textContent=state.level;
  $("power").textContent=state.upgrade_power;
  $("upgrade-cost").textContent=state.upgrade_power*25;
  if(data.inventory)renderInventory(data.inventory);
}
function renderInventory(items){
  const names={noobini:"🟢 Noobini",cappuccino:"☕ Cappuccino",shark:"🦈 Pixel Shark",dragon:"🐉 Tiny Dragon"};
  $("inventory").innerHTML=items.length?items.map(x=>`<div class="item"><span>${names[x.brainrot_key]||x.brainrot_key}</span><b>× ${x.quantity}</b></div>`).join(""):"Пока пусто — открой первый кейс!";
}
async function refresh(){try{const d=await api("/api/state");render(d);}catch(e){$("notice").textContent=e.message+" (Запускать нужно из Telegram.)";}}
document.querySelectorAll(".tab").forEach(btn=>btn.addEventListener("click",()=>{
  document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===btn));
  document.querySelectorAll(".view").forEach(x=>x.classList.toggle("hidden",x.id!==btn.dataset.tab));
}));
$("earn").onclick=async()=>{try{const d=await api("/api/earn","POST",{});render(d);$("notice").textContent=`+${d.earned} монет`; }catch(e){$("notice").textContent=e.message;}};
$("upgrade-btn").onclick=async()=>{try{const d=await api("/api/upgrade","POST",{});render({player:d.player});$("notice").textContent=d.message;}catch(e){$("notice").textContent=e.message;}};
$("open-case").onclick=async()=>{try{const d=await api("/api/case","POST",{});render({player:d.player,inventory:d.inventory});$("case-result").textContent=`Получен персонаж: ${d.reward.name} (${d.reward.rarity}) · бонус ${d.reward.coins} монет`;}catch(e){$("case-result").textContent=e.message;}};
function drawMineGrid(){
  $("mine-grid").innerHTML="";
  for(let i=0;i<10;i++){const b=document.createElement("button");b.className="mine-cell";b.textContent="❔";b.onclick=()=>pickMine(i,b);$("mine-grid").appendChild(b);}
}
async function pickMine(cell,button){
  if(mineBusy||button.classList.contains("open"))return;mineBusy=true;
  try{
    const d=await api("/api/mine","POST",{cell});
    button.classList.add("open");button.textContent=d.hitMine?"💣":"💎";
    $("mine-status").textContent=d.message;
    if(d.player)render({player:d.player});
    if(d.cleared||d.hitMine){setTimeout(drawMineGrid,900);}
  }catch(e){$("mine-status").textContent=e.message;}
  finally{mineBusy=false;}
}
drawMineGrid();refresh();