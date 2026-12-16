// 고객 알림함 /me (2026-11-05). 결제한 사람만: 활성화 코드로 들어와 ① 이 폰에서 알림 켜기 ② 받은 리포트를 날짜별로 보기.
// 사용자 경험 원칙: 결제한 사람이 "다음에 뭘 하지?"에서 멈추지 않게 지금 상황(기기·브라우저·권한)에 맞는 한 가지 할 일만 크게 보여 준다.
//  - 안드로이드 크롬: '알림 켜기' 한 번.
//  - 아이폰 사파리: 홈 화면에 추가해야 알림을 받는다(애플 규칙). 코드는 주소창·매니페스트 시작 주소에 실어 설치된 앱으로 자동으로 넘긴다.
//  - 카카오톡·인스타그램 등 앱 안 브라우저: 웹 푸시가 안 된다 → 바깥 브라우저로 열기(안드로이드 카카오톡은 바로 넘긴다).
//  - 알림 거절: 설정에서 다시 켜는 법.
// 주의: 클라이언트 코드는 String.raw 안이라 템플릿 리터럴(백틱·${})을 쓰지 않는다.
import { INSTALL_JS, ORDERS_JS, REFUND_CONSENT, SHELL_HEAD } from "./buy.js";

/**
 * 알림함. ops=true 면 운영자 앱(/ops/app, 2026-11-06 사용자 결정): 홈 화면에 손님 앱과 따로 추가하는 운영자 전용 앱.
 * 홈 화면 앱은 앱마다 저장 공간이 따로라 운영자 열쇠는 이 앱에만 남는다. 매니페스트·아이콘·이름도 따로(빨강 아이콘 '운영자').
 */
export function mePage(ops = false): string {
  const head = ops
    ? SHELL_HEAD.replace('href="/manifest.webmanifest"', 'href="/manifest-ops.webmanifest"').replace('href="/icon-180.png"', 'href="/icon-ops-180.png"') + '<meta name="apple-mobile-web-app-title" content="운영자">'
    : SHELL_HEAD + '<meta name="apple-mobile-web-app-title" content="조기경보">';
  return String.raw`${head}<title>${ops ? "운영자 알림 — 한반도 조기경보" : "내 알림함 — 한반도 조기경보"}</title>
<meta name="robots" content="noindex">
<script src="https://lite.payapp.kr/public/api/v2/payapp-lite.js"></script><script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
<style>
.state{border-radius:14px;padding:16px;margin:12px 0;background:var(--card);border:1px solid var(--line)}
.state.main{border:2px solid var(--brand)}
.state h2{margin:0 0 6px;font-size:19px}
.big{font-size:15px;line-height:1.6}
ol.g{padding-left:22px;margin:8px 0}ol.g li{margin:10px 0}
.share{display:inline-block;vertical-align:-4px;width:20px;height:20px}
.item{display:block;width:100%;text-align:left;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;margin:8px 0;color:var(--fg);font:inherit;cursor:pointer}
.item .when{font-size:13px;color:var(--mute)}.item .hl{font-weight:700;margin-top:2px}
.chip{display:inline-block;font-size:12px;font-weight:700;padding:2px 8px;border-radius:999px;color:#fff;margin-right:6px;vertical-align:1px}
.rep{border-top:1px solid var(--line);margin-top:10px;padding-top:10px}
.rep h3{font-size:15px;margin:14px 0 4px}.rep ul{margin:4px 0}.rep .odds{font-size:15px;font-weight:600}
.ph{font-size:28px;font-weight:800;margin:4px 0}
.okline{color:var(--ok);font-weight:700}
input.code-in{width:100%;padding:14px;font-size:18px;letter-spacing:1px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:var(--fg);margin:8px 0;text-transform:uppercase}
</style></head><body><div class="wrap">
<div class="top"><b id="brand" onclick="opsTap()" style="cursor:default;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent">🇰🇷 한반도 조기경보</b> · ${ops ? "운영자 알림" : "내 알림함"}<span id="ops"></span></div>
<div id="app"><div class="state">불러오는 중…</div></div>
<div class="foot">알림과 리포트는 공개 정보를 자동으로 분석한 참고 정보이며 공식 안보 정보가 아닙니다. 대피 등 실제 행동은 정부 재난문자와 국민재난안전포털을 따르세요. <a href="/terms">이용약관·환불</a></div>
</div>
<script>
var $=function(s){return document.querySelector(s)};
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
var COLORS=["#888","#2e7d32","#b58105","#e65100","#c62828","#7b1fa2"];
var CODE_RE=/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
function normCode(c){c=String(c||"").toUpperCase().replace(/[^A-Z2-9]/g,"");return c.length===12?c.slice(0,4)+"-"+c.slice(4,8)+"-"+c.slice(8):""}
function kst(ms){var d=new Date(ms+9*3600000);return (d.getUTCMonth()+1)+"/"+d.getUTCDate()+" "+String(d.getUTCHours()).padStart(2,"0")+":"+String(d.getUTCMinutes()).padStart(2,"0")}
function ago(ms){var m=Math.round((Date.now()-ms)/60000);if(m<1)return "방금";if(m<60)return m+"분 전";var h=Math.round(m/60);if(h<24)return h+"시간 전";var d=Math.round(h/24);return d+"일 전"}
function env(){var ua=navigator.userAgent;var ios=/iPhone|iPad|iPod/.test(ua)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
  var android=/Android/.test(ua);var standalone=window.matchMedia("(display-mode: standalone)").matches||navigator.standalone===true;
  var inapp=/KAKAOTALK|Instagram|Barcelona|FBAN|FBAV|NAVER\(inapp|Line\/|DaumApps|everytimeApp|BAND\//i.test(ua);
  var ok="serviceWorker" in navigator&&"PushManager" in window&&"Notification" in window;
  return {ios:ios,android:android,standalone:standalone,inapp:inapp,ok:ok,kakao:/KAKAOTALK/i.test(ua)}}
var ENV=env();
// 코드: 주소(?code=) → 이 기기 저장. 아이폰 사파리에선 주소에 남겨 둔다('홈 화면에 추가'가 지금 주소로 앱을 만든다)
function code(){try{var q=normCode(new URLSearchParams(location.search).get("code"));if(q){localStorage.setItem("kew_code",q);if(!(ENV.ios&&!ENV.standalone)){var u=new URL(location.href);u.searchParams.delete("code");history.replaceState(null,"",u.pathname+u.search+u.hash)}}
  var c=localStorage.getItem("kew_code");return CODE_RE.test(c||"")?c:null}catch(e){return null}}
function manifestWithCode(c){var l=document.querySelector('link[rel="manifest"]');if(l&&c)l.href="/manifest.webmanifest?code="+encodeURIComponent(c)}
function b64uToU8(s){var p=s.replace(/-/g,"+").replace(/_/g,"/");p+="=".repeat((4-p.length%4)%4);var b=atob(p),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u}
async function pushOn(){try{if(!ENV.ok)return false;var reg=await navigator.serviceWorker.getRegistration();var sub=reg&&await reg.pushManager.getSubscription();return !!sub}catch(e){return false}}
var SHARE_SVG='<svg class="share" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';

// 지금 상황에 맞는 '한 가지 할 일'
function stepCard(c,me,on){
  if(on)return '<div class="state"><div class="okline">✓ 이 휴대폰으로 알림이 와요</div><div class="mute">단계가 바뀌거나, 실제 징조가 나타나거나, 북한 발사 같은 큰 사건이 있을 때 울립니다. 가라앉으면 그것도 알려 드려요. 평소엔 조용해요. 기기 '+me.devicesUsed+'/'+me.devicesMax+'대 사용 중</div>'+(me.devicesUsed<me.devicesMax?'<button class="btn ghost" style="margin-top:10px" onclick="shareFamily()">가족 휴대폰에도 켜기 ('+(me.devicesMax-me.devicesUsed)+'대 남음)</button>':'')+'</div>';
  var h='<div class="state main"><h2>마지막 한 단계: 이 폰에서 알림 켜기</h2>';
  var g=kewGuide(kewEnv(),"/me?code="+encodeURIComponent(c));
  if(g){setTimeout(function(){kewDrawQr("/me?code="+encodeURIComponent(c))},0);return '<div>'+g+'<p class="mute">활성화 코드 <b>'+esc(c)+'</b> — 주소에 들어 있어 따로 넣을 필요는 없어요.</p></div>'}
  if(!ENV.ok)return h+'<p class="big">이 화면에서는 알림을 켤 수 없어요. 화면 <b>오른쪽 위 ⋯</b> → <b>외부 브라우저에서 열기</b>를 누르거나, 크롬·사파리·삼성 인터넷에서 열어 주세요. 코드는 자동으로 함께 가요.</p></div>';
  if(Notification.permission==="denied")return h+'<p class="big">이 사이트의 알림이 <b>꺼져</b> 있어요. 휴대폰 <b>설정 → 알림</b>'+(ENV.ios?' → 조기경보':' (크롬: 주소창 왼쪽 자물쇠 → 권한 → 알림)')+'에서 켠 뒤 이 화면을 새로고침해 주세요.</p></div>';
  return h+'<p class="big">버튼을 누르고 휴대폰이 묻는 창에서 <b>허용</b>을 눌러 주세요.</p><button class="btn" id="enable" onclick="enable()">알림 켜기</button></div>'}

async function enable(){var b=$("#enable");try{b.disabled=true;b.textContent="켜는 중…";
  var perm=await Notification.requestPermission();if(perm!=="granted"){b.disabled=false;b.textContent="알림 켜기";render();return}
  var reg=await navigator.serviceWorker.register("/sw.js");await navigator.serviceWorker.ready;
  var key=(await (await fetch("/api/push/key")).json()).publicKey;
  var sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64uToU8(key)});
  var r=await fetch("/api/billing/activate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:CODE,subscription:sub.toJSON()})});
  var j=await r.json().catch(function(){return {}});if(!r.ok){try{await sub.unsubscribe()}catch(e){}throw new Error(j.error||("오류 "+r.status))}
  render()}catch(e){alert("알림을 켜지 못했어요: "+(e&&e.message||e));b.disabled=false;b.textContent="알림 켜기"}}
function shareFamily(){var url=location.origin+"/me?code="+encodeURIComponent(CODE);var t="한반도 조기경보 알림 — 이 링크를 열고 '알림 켜기'를 눌러 주세요";
  if(navigator.share)navigator.share({title:"한반도 조기경보",text:t,url:url}).catch(function(){});else{navigator.clipboard&&navigator.clipboard.writeText(url);alert("링크를 복사했어요. 가족에게 보내 주세요.")}}

function reportHtml(r){var h='<div class="rep"><div class="ph" style="color:'+COLORS[r.phase]+'">'+r.phase+'단계 '+esc(r.phaseLabel)+'</div><div class="odds">'+esc(r.odds)+'</div>';
  if(r.why&&r.why.length)h+='<h3>'+(r.kind==="change"?"왜 바뀌었나":"왜 이 단계인가")+'</h3><ul>'+r.why.map(function(x){return "<li>"+esc(x)+"</li>"}).join("")+'</ul>';
  if(r.domains&&r.domains.length)h+='<h3>영역별로 보면</h3><ul>'+r.domains.map(function(d){return "<li><b>"+esc(d.label)+"</b> "+esc(d.levelLabel)+" — "+esc(d.drivers.join(" · "))+"</li>"}).join("")+'</ul>';
  if(r.watch&&r.watch.length)h+='<h3>다음에 볼 것</h3><ul>'+r.watch.map(function(x){return "<li>"+esc(x)+"</li>"}).join("")+'</ul>';
  if(r.restraints&&r.restraints.length)h+='<h3>위험을 낮추는 요인</h3><ul>'+r.restraints.map(function(x){return "<li>"+esc(x)+"</li>"}).join("")+'</ul>';
  return h+'<h3>지금 할 일</h3><p style="margin:4px 0">'+esc(r.todo)+'</p></div>'}
async function openReport(id){var el=document.getElementById("r_"+id);if(!el)return;var box=el.querySelector(".body");
  if(box.innerHTML){box.innerHTML="";return}
  box.innerHTML='<div class="mute" style="margin-top:8px">불러오는 중…</div>';
  try{var r=await fetch("/api/report?code="+encodeURIComponent(CODE)+"&id="+encodeURIComponent(id),{cache:"no-store"});var j=await r.json();if(!r.ok)throw new Error(j.error);box.innerHTML=reportHtml(j)}catch(e){box.innerHTML='<div class="mute">리포트를 불러오지 못했어요.</div>'}}

// 코드가 없으면 앱 안에서 결제한다 (11/5 사용자: 사파리에서 결제하면 홈 화면 앱이 코드를 몰라 다시 넣으라 한다 — 아이폰은 둘의 저장 공간이 따로).
// 앱 안에서 주문을 만들고 결제가 끝나는 걸 앱이 스스로 알아채므로 코드를 넣을 일이 없다. 코드 입력은 다른 기기에서 결제한 사람만.
${ORDERS_JS}
${INSTALL_JS}
var PENDING=null,WATCH=null;
function noCode(msg){
  var KE=kewEnv();var g=(KE.desktop||(KE.inapp&&!KE.soft))?kewGuide(KE,"/"):"";if(g){$("#app").innerHTML=(msg?'<div class="state"><p class="err">'+esc(msg)+'</p></div>':'')+g+'<div class="state"><a class="btn ghost" href="/?p=1">상품 소개 보기</a></div>';kewDrawQr("/");return}
  var h=ENV.standalone?'<div class="state" style="border:2px solid var(--ok)"><b style="font-size:17px">이미 결제하셨나요?</b><p class="mute" style="margin:6px 0 10px">결제 뒤 버튼을 누를 때 코드가 복사돼 있어요. 아래 버튼을 누르고 휴대폰이 물으면 <b>붙여넣기</b>를 누르세요.</p><button class="btn" onclick="pasteCode()">📋 결제 코드 붙여넣기</button></div>':'';
  h+='<div class="state main"><h2>알림 받기 · 4,900원 <span class="mute" style="font-weight:400">한 번 결제 · 평생</span></h2>'+(msg?'<p class="err">'+esc(msg)+'</p>':'')+
  '<ul class="big" style="margin:6px 0 10px;padding-left:20px"><li>결제 즉시 지금 상황 리포트 (그때의 대시보드 전체)</li><li>전쟁 위험 단계가 바뀌거나, 실제 징조가 나타나거나, 북한 발사 같은 큰 사건이 확인될 때 이 폰이 울려요 — 올라갈 때도, 내려갈 때도</li><li>알림마다 리포트가 이 앱에 쌓여요 · 기기 3대까지</li></ul>'+
  '<label style="display:flex;gap:10px;align-items:flex-start;margin:10px 0;font-size:14px;line-height:1.5"><input type="checkbox" id="agree" style="width:20px;height:20px;margin-top:2px;flex:none" onchange="prep()"><span>${REFUND_CONSENT}</span></label>'+
  '<button class="btn" id="pay" disabled onclick="payNow()">4,900원 결제하기</button>'+
  '<p class="mute" id="paynote" style="margin-top:8px">결제 화면에서 휴대폰 번호를 넣으면 페이앱이 <b>카카오톡으로 결제 링크</b>를 보내요. 링크로 결제를 마치고 <b>이 앱으로 돌아오면 자동으로 이어져요.</b></p></div>'+
  '<details class="state"><summary>다른 기기에서 이미 결제했어요 (코드 입력)</summary><p class="mute">결제 완료 화면에 나온 12자리 코드예요.</p><input class="code-in" id="codein" placeholder="ABCD-EFGH-JKLM" autocapitalize="characters" autocomplete="one-time-code"><button class="btn ghost" onclick="saveCode()">확인</button></details>';
  $("#app").innerHTML=h;
  if(PENDING&&PENDING.waiting)showWaiting();
}
// 동의하면 주문을 미리 만들어 둔다 — 결제 버튼을 누르는 순간 결제창을 바로 띄워야 휴대폰이 창을 막지 않는다
async function prep(){var ag=$("#agree"),b=$("#pay");if(!ag.checked){b.disabled=true;return}
  if(PENDING&&!PENDING.used){b.disabled=false;return}
  b.disabled=true;b.textContent="준비 중…";
  try{var r=await fetch("/api/billing/order",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({app:true})});var o=await r.json();if(!r.ok)throw new Error(o.error||("오류 "+r.status));
    PENDING={o:o.orderId,t:o.claim,p:o.payapp};remember(o.orderId,o.claim);b.disabled=false;b.textContent="4,900원 결제하기"}
  catch(e){b.textContent="4,900원 결제하기";alert("결제를 준비하지 못했어요: "+(e&&e.message||e));ag.checked=false}}
function payNow(){if(!PENDING)return;var p=PENDING.p;PENDING.used=true;PENDING.waiting=true;
  try{PayApp.setDefault({userid:p.userid,shopname:p.shopname});
    // 결제창은 앱 위에 잠깐 뜨는 창으로 (앱은 그대로 기다린다). 링크 전송 뒤 창은 페이앱이 스스로 닫는다
    PayApp.setParam({goodname:p.goodname,price:p.price,var1:p.var1,feedbackurl:p.feedbackurl,returnurl:p.returnurl,smsuse:p.smsuse,checkretry:p.checkretry,openpaytype:p.openpaytype}).payrequest();}
  catch(e){alert("결제창을 열지 못했어요: "+(e&&e.message||e));PENDING.waiting=false;return}
  showWaiting();}
function showWaiting(){var b=$("#pay");if(b){b.disabled=true;b.textContent="결제를 기다리는 중…"}
  var n=$("#paynote");if(n)n.innerHTML='<b>카카오톡으로 온 페이앱 링크</b>로 결제를 마쳐 주세요. 결제가 끝나면 이 화면이 저절로 넘어가요. <a href="#" onclick="checkPaid(true);return false">결제했는데 그대로예요</a>';
  if(!WATCH)WATCH=setInterval(function(){checkPaid(false)},2500)}
// 이 앱이 시작한 주문 중 결제된 것이 있으면 코드를 저장하고 바로 다음 단계(알림 켜기)로
async function checkPaid(manual){var f=await findPaid(orders());
  if(f){clearInterval(WATCH);WATCH=null;PENDING=null;try{localStorage.setItem("kew_code",f.j.code)}catch(e){}CODE=f.j.code;manifestWithCode(CODE);render();return true}
  if(manual)alert("아직 결제가 확인되지 않았어요. 카카오톡 링크로 결제를 마쳤다면 몇 초 뒤 다시 확인해 주세요.");return false}
document.addEventListener("visibilitychange",function(){if(!document.hidden&&!CODE)checkPaid(false)});
async function pasteCode(){var t="";try{t=await navigator.clipboard.readText()}catch(e){}
  var v=normCode((String(t).match(/[A-Za-z2-9]{4}-?[A-Za-z2-9]{4}-?[A-Za-z2-9]{4}/)||[""])[0]);
  if(!v){alert("복사된 결제 코드가 없어요. 결제 완료 화면의 코드를 길게 눌러 복사한 뒤 다시 눌러 주세요.");return}
  try{localStorage.setItem("kew_code",v)}catch(e){}CODE=v;manifestWithCode(v);render()}
function saveCode(){var v=normCode($("#codein").value);if(!v){alert("코드 12자리를 확인해 주세요.");return}try{localStorage.setItem("kew_code",v)}catch(e){}CODE=v;manifestWithCode(v);render()}

var OPSAPP=${ops ? "true" : "false"};
var Q=new URLSearchParams(location.search),CODE=code(),OPEN=Q.get("r"),SIGN=Q.get("s"),SUMMARY=Q.get("summary")==="1",PAGE=0;
// 앱처럼 (11/5): 목록을 누르면 그 순간의 '대시보드 전체'(/r/번호). 안 본 알림은 '새 알림'. 앱 아이콘 배지는 열면 지운다
// 운영자 숨은 입구 (11/6 사용자 결정): 홈 화면 앱에는 주소창이 없다 — 제목을 3초 안에 5번 누르면 운영자 화면(처음엔 로그인)
var TAPS=[];function opsTap(){var n=Date.now();TAPS=TAPS.filter(function(t){return n-t<3000});TAPS.push(n);if(TAPS.length>=5){TAPS=[];try{sessionStorage.removeItem("kew_view")}catch(e){}location.href="/ops/app"}}
function asCustomer(){try{sessionStorage.setItem("kew_view","customer")}catch(e){}location.href="/me"}
function seen(){try{return JSON.parse(localStorage.getItem("kew_seen")||"[]")}catch(e){return []}}
function markSeen(id){var a=seen();if(a.indexOf(id)<0){a.push(id);try{localStorage.setItem("kew_seen",JSON.stringify(a.slice(-500)))}catch(e){}}}
function goReport(id){markSeen(id);location.href="/r/"+encodeURIComponent(id)+"?code="+encodeURIComponent(CODE)}
function clearBadge(){try{if(navigator.clearAppBadge)navigator.clearAppBadge()}catch(e){}try{caches.open("kew-badge").then(function(c){c.put("/badge",new Response("0"))})}catch(e){}}
var INSTALL=null;function showInstall(){var b=document.getElementById("install"),h=document.getElementById("installhow");if(INSTALL&&b){b.style.display="";if(h)h.style.display="none"}}
window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();INSTALL=e;showInstall()});
window.addEventListener("appinstalled",function(){var b=document.getElementById("install");if(b)b.closest(".state").innerHTML='<div class="okline">✓ 홈 화면에 추가했어요</div><div class="mute">이제 홈 화면의 조기경보 아이콘으로 여세요.</div>'});
function install(){if(!INSTALL)return;INSTALL.prompt();INSTALL.userChoice.finally(function(){INSTALL=null;var b=document.getElementById("install");if(b)b.style.display="none"})}
async function render(){
  try{if(localStorage.getItem("kew_token"))$("#ops").innerHTML=' · <a href="/ops">운영자 화면</a>'}catch(e){}
  // 운영자 (11/6): 운영자 알림 링크(?r=번호&s=서명)는 바로 그 알림의 그때 화면으로. 운영자 열쇠가 있는 기기는 운영자 알림 목록
  if(OPEN&&SIGN){markSeen(OPEN);location.replace("/ops/r/"+encodeURIComponent(OPEN)+"?s="+encodeURIComponent(SIGN));return}
  var OT=null;try{OT=localStorage.getItem("kew_token")}catch(e){}
  // 앱 하나에 손님·운영자 (11/6): 운영자 열쇠가 있으면 운영자 알림 목록. 거기서 '손님 화면 보기'를 누르면 이 앱을 닫을 때까지 손님 화면
  var VIEW="";try{VIEW=sessionStorage.getItem("kew_view")||""}catch(e){}
  if(OPSAPP){try{sessionStorage.removeItem("kew_view")}catch(e){}VIEW=""}
  if(OT&&VIEW!=="customer")return renderOps(OT);
  if(OPSAPP)return opsLogin(); // 운영자 화면인데 열쇠가 없으면 로그인 한 번 // 운영자 열쇠가 있으면 결제 코드가 있어도 운영자 알림 목록 (단계 변화 알림도 거기 함께 쌓인다, 11/6)
  if(!CODE){if(orders().length&&await checkPaid(false))return;return noCode()}
  manifestWithCode(CODE);clearBadge();
  // 알림을 눌러 들어왔으면 바로 그 리포트(대시보드 전체)로
  if(OPEN&&!SUMMARY){var id=OPEN;OPEN=null;return goReport(id)}
  var r=await fetch("/api/me?code="+encodeURIComponent(CODE),{cache:"no-store"}).catch(function(){return null});
  if(!r){$("#app").innerHTML='<div class="state">인터넷 연결을 확인해 주세요.</div>';return}
  var me=await r.json().catch(function(){return {}});
  // 코드를 지우는 것은 서버가 '이 코드는 틀렸다'(404 + invalid)고 분명히 답했을 때만 (12/17 점검): 전에는 서버 오류·한도 초과(500·503)에도 지워, 결제한 손님 화면이 결제 화면으로 바뀌었다
  if(!r.ok){
    if(r.status===404&&me.invalid){try{localStorage.setItem("kew_code_prev",CODE);localStorage.removeItem("kew_code")}catch(e){}CODE=null;return noCode(me.error)}
    $("#app").innerHTML='<div class="state"><b style="font-size:16px">잠시 뒤 다시 열어 주세요</b><p class="mute" style="margin:6px 0 12px">서버가 잠깐 답하지 못했어요. 결제와 알림은 그대로예요.</p><button class="btn" onclick="location.reload()">다시 시도</button></div>';return}
  var on=await pushOn();
  // 이 폰이 가진 알림 구독을 조용히 서버에 다시 알린다 (11/24: 서버 목록에서 빠진 안드로이드 기기 3대 — 폰은 켜져 있다고 보여 줬는데 알림이 오지 않았다). 열 때 한 번
  var fixed=false;
  if(on){try{if(!sessionStorage.getItem("kew_resync")){sessionStorage.setItem("kew_resync","1");var rg=await navigator.serviceWorker.getRegistration(),ps=rg&&await rg.pushManager.getSubscription();
    if(ps){var rr=await fetch("/api/billing/activate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code:CODE,subscription:ps.toJSON(),quiet:true})}).catch(function(){return null});
      var rj=rr&&rr.ok?await rr.json().catch(function(){return {}}):{};if(rj.restored){fixed=true;me.devicesLost=Math.max(0,(me.devicesLost||0)-1)}}}}catch(e){}}
  var h=stepCard(CODE,me,on);
  // 알림 연결 안내 (11/24 사용자: "전화할 수 없다 — 알림으로 보내는 게 아니라 앱을 열면 거기서 안내하게"): 이 폰을 방금 되살렸거나, 같은 코드의 다른 폰이 끊겨 있으면
  if(fixed||me.devicesLost>0)h+='<div class="state" style="border:2px solid var(--brand)">'+(fixed?'<b style="font-size:16px">🔔 이 휴대폰의 알림을 다시 연결했어요</b><p class="mute" style="margin:4px 0 0">연결이 잠시 끊겨 있었어요. 이제 알림이 정상으로 와요.</p>':'')+
    (me.devicesLost>0?'<p style="margin:'+(fixed?'10px':'0')+' 0 0;font-size:15px;line-height:1.55">이 코드로 알림을 켠 휴대폰 중 <b>'+me.devicesLost+'대</b>가 연결이 끊겨 있어요. 그 휴대폰에서 <b>조기경보 앱을 한 번 열어 주세요</b> — 여는 것만으로 다시 연결돼요. 가족 폰이라면 전해 주세요.</p>':'')+'</div>';
  // 앱 속 화면(스레드 등)에서는 할 일이 '바깥 브라우저로 나가기' 하나뿐이다 — 알림 목록·초록 불은 바깥에서 다시 보이니 여기서는 겹치지 않게 뺀다 (11/18 사용자)
  if(!on&&kewEnv().soft){$("#app").innerHTML=h;return}
  if(on&&ENV.android&&!ENV.standalone){var sam=/SamsungBrowser/.test(navigator.userAgent);
    h+='<div class="state" style="border:2px solid var(--brand)"><b style="font-size:17px">📲 홈 화면에 앱으로 추가하세요</b><p class="mute" style="margin:6px 0 10px">앱처럼 아이콘을 눌러 알림 목록과 리포트를 바로 볼 수 있어요. 알림은 지금도 와요.</p>'+
      '<button class="btn" id="install" style="display:none;margin:0 0 8px" onclick="install()">앱으로 추가</button>'+
      '<p class="big" id="installhow" style="margin:0">'+(sam?'아래 <b>메뉴 ≡</b> → <b>현재 페이지 추가</b> → <b>홈 화면</b>':'오른쪽 위 <b>⋮</b> → <b>홈 화면에 추가</b> (또는 <b>앱 설치</b>)')+'</p></div>'}
  // 초록 불 (11/18): 숫자나 화면은 보여 주지 않고 '켜져 있다'만 — 알림이 없는 날 열어 봐도 죽은 앱처럼 보이지 않게
  if(me.alive)h+='<div style="margin-top:14px;padding:10px 12px;border-radius:12px;background:var(--card,#f2f2f7);font-size:14px">'+(me.alive.ok?'🟢 <b>정상 작동 중</b> · 마지막 확인 '+ago(me.alive.at):'🟡 <b>확인이 늦어지고 있어요</b> · 마지막 확인 '+ago(me.alive.at))+'<div class="mute" style="font-size:12.5px;margin-top:2px">5분마다 44가지 신호를 확인해요. 달라진 것이 있을 때만 알림이 와요.</div></div>';
  var sn=seen(),fresh=me.reports.filter(function(x){return sn.indexOf(x.id)<0}).length;
  h+='<h2 style="margin-top:22px">알림 '+me.reports.length+'개'+(fresh?' · <span style="color:var(--brand)">새 알림 '+fresh+'개</span>':'')+'</h2>';
  if(!me.reports.length)h+='<div class="state mute">첫 리포트를 준비하고 있어요. 잠시 뒤 새로고침해 주세요.</div>';
  // 4개씩, 최신이 위. ◀ 최근 알림 / 지난 알림 ▶ 로 넘긴다 (11/5 사용자)
  var PER=4,pages=Math.max(1,Math.ceil(me.reports.length/PER));if(PAGE>=pages)PAGE=pages-1;var from=PAGE*PER,shown=me.reports.slice(from,from+PER);
  shown.forEach(function(x){var isNew=sn.indexOf(x.id)<0;
    h+='<div id="r_'+esc(x.id)+'" class="item" role="button" tabindex="0" style="'+(isNew?'border:2px solid var(--brand)':'')+'" onclick="if(event.target.closest(\'.rep\'))return;'+(SUMMARY?'openReport':'goReport')+'(\''+esc(x.id)+'\')"><div class="when">'+(isNew?'<b style="color:var(--brand)">● 새 알림</b> · ':'')+kst(x.at)+' · '+ago(x.at)+(x.kind==="snapshot"?' · 가입 시점':x.kind==="demo"?' · 예시':'')+'</div><div class="hl"><span class="chip" style="background:'+COLORS[x.phase]+'">'+x.phase+'단계</span>'+esc(x.headline)+'</div><div class="mute" style="font-size:13px;margin-top:4px">눌러서 그때의 대시보드 전체 보기 ›</div><div class="body"></div></div>'});
  if(pages>1)h+='<div style="display:flex;gap:8px;align-items:center;margin:10px 0"><button class="btn ghost" style="flex:1;padding:12px" '+(PAGE===0?'disabled':'')+' onclick="PAGE--;render();window.scrollTo(0,0)">◀ 최근 알림</button><span class="mute" style="white-space:nowrap">'+(from+1)+'–'+(from+shown.length)+' / '+me.reports.length+'</span><button class="btn ghost" style="flex:1;padding:12px" '+(PAGE>=pages-1?'disabled':'')+' onclick="PAGE++;render();window.scrollTo(0,0)">지난 알림 ▶</button></div>';
  h+='<p class="mute" style="margin-top:14px">단계가 바뀌거나, 실제 징조·큰 사건이 있거나, 가라앉았을 때 새 알림이 맨 위에 쌓여요. 코드 <b>'+esc(CODE)+'</b>는 다른 기기에서 열 때 필요하니 캡처해 두세요.</p>';
  $("#app").innerHTML=h;
  showInstall();
  // 예전(요약만 있던) 리포트를 열 때
  if(SUMMARY&&OPEN){var id2=OPEN;OPEN=null;markSeen(id2);openReport(id2);var el=document.getElementById("r_"+id2);if(el)el.scrollIntoView({block:"start"})}
}
// 운영자 앱 첫 로그인 (이 앱에 한 번만): 비밀값을 붙여 넣으면 서버에 맞는지 물어보고 이 앱에 저장
function opsLogin(msg){$("#app").innerHTML='<div class="state main"><h2>🔑 운영자 로그인</h2><p class="big" style="margin:4px 0 8px">이 앱에 <b>한 번만</b> 넣으면 돼요. 그다음부터 앱을 열면 운영자 알림 목록이 떠요.</p>'+(msg?'<p class="err" style="margin:6px 0">'+esc(msg)+'</p>':'')+
  '<input class="code-in" id="opskey" type="password" autocomplete="off" placeholder="운영자 비밀값" style="text-transform:none;letter-spacing:0">'+
  '<button class="btn ghost" style="margin:4px 0 8px" onclick="opsPaste()">📋 붙여넣기</button><button class="btn" onclick="opsSave()">확인</button></div>'}
async function opsPaste(){try{var t=await navigator.clipboard.readText();if(t)$("#opskey").value=t.trim()}catch(e){alert("붙여넣기를 할 수 없어요. 입력칸을 길게 눌러 붙여 넣어 주세요.")}}
async function opsSave(){var k=($("#opskey").value||"").trim();if(!k)return;
  var r=await fetch("/api/ops/inbox",{headers:{authorization:"Bearer "+k},cache:"no-store"}).catch(function(){return null});
  if(!r||!r.ok)return opsLogin("비밀값이 맞지 않아요. 다시 확인해 주세요.");
  try{localStorage.setItem("kew_token",k)}catch(e){}renderOps(k)}
// 운영자 알림 목록 (11/6): 손님 알림함과 같은 모양 + 운영자 전용 '실시간 대시보드' 버튼
async function refreshAp(id,b){if(!confirm("지금 상태로 화면과 문구를 다시 만들까요? 손님에게는 아직 가지 않아요."))return;b.disabled=true;var t=localStorage.getItem("kew_token");
  try{var r=await fetch("/api/ops/approvals",{method:"POST",headers:{authorization:"Bearer "+t,"content-type":"application/json"},body:JSON.stringify({id:id,refresh:true})});var j=await r.json().catch(function(){return {}});
    alert(j.ok?"다시 만들었어요. '그때 대시보드 보기'로 확인해 보세요.":("다시 만들지 못했어요: "+(j.error||r.status)))}catch(e){alert("연결 오류: "+e)}renderOps(t)}
async function decideAp(id,send,b){if(!confirm(send?"이 알림을 손님 모두에게 보낼까요?":"이 알림을 손님에게 보내지 않을까요?"))return;b.disabled=true;var t=localStorage.getItem("kew_token");
  try{var r=await fetch("/api/ops/approvals",{method:"POST",headers:{authorization:"Bearer "+t,"content-type":"application/json","x-kew-client":"ops-app"},body:JSON.stringify({id:id,send:send})});var j=await r.json().catch(function(){return {}});
    var d=j.approval&&j.approval.delivery,n=d?d.paid.sent+d.paid.failed+(d.skipped||0):0;
    alert(j.ok?(send?"손님에게 보냈어요."+(d?(n?" 손님 기기 "+n+"대 중 "+d.paid.sent+"대에 갔어요.":" (아직 알림을 켠 손님 기기가 없어요.)"):""):"보내지 않기로 했어요."):("처리하지 못했어요: "+(j.error||r.status)))}catch(e){alert("연결 오류: "+e)}renderOps(t)}
async function reopenAp(id,b){if(!confirm("이 요청을 다시 승인 대기로 되돌릴까요? 손님에게는 아직 가지 않아요."))return;b.disabled=true;var t=localStorage.getItem("kew_token");
  try{var r=await fetch("/api/ops/approvals",{method:"POST",headers:{authorization:"Bearer "+t,"content-type":"application/json","x-kew-client":"ops-app"},body:JSON.stringify({id:id,reopen:true})});var j=await r.json().catch(function(){return {}});
    if(!j.ok)alert("되돌리지 못했어요: "+(j.error||r.status))}catch(e){alert("연결 오류: "+e)}renderOps(t)}
function agoKo(ms){var m=Math.max(0,Math.round(ms/60000));return m<1?"방금":m<60?m+"분 전":m<1440?Math.round(m/60)+"시간 전":Math.round(m/1440)+"일 전"}
async function renderOps(t){clearBadge();
  if(OPEN){try{var rr=await fetch("/api/ops/report-link?id="+encodeURIComponent(OPEN),{headers:{authorization:"Bearer "+t}});if(rr.ok){var jj=await rr.json();if(jj.url){markSeen(OPEN);location.replace(jj.url);return}}}catch(e){}OPEN=null}
  var r=await fetch("/api/ops/inbox",{headers:{authorization:"Bearer "+t},cache:"no-store"}).catch(function(){return null});
  if(!r||!r.ok){$("#app").innerHTML='<div class="state">운영자 열쇠가 맞지 않거나 연결이 안 돼요. <a href="/ops">운영자 화면</a>에서 다시 로그인해 주세요.</div>';return}
  var items=(await r.json()).items||[],sn=seen(),fresh=items.filter(function(x){return sn.indexOf(x.id)<0}).length;
  // 손님 알림 승인 (12/1): 기다리는 요청을 맨 위에. [손님에게 보내기]를 눌러야 손님에게 간다
  // 목록을 못 불러오면 '대기 없음'처럼 비워 두지 않고 그렇다고 말한다 (12/17 점검: 실패를 삼켜, 기다리는 요청이 있어도 아무것도 안 보였다)
  var ap=[],apErr=false,NOW=Date.now();try{var ar=await fetch("/api/ops/approvals",{headers:{authorization:"Bearer "+t},cache:"no-store"});if(ar.ok){var aj=await ar.json();ap=aj.items||[];if(aj.now)NOW=aj.now}else apErr=true}catch(e){apErr=true}
  var stuck=function(x){return x.status==="sending"&&NOW-(x.claimAt||0)>180000};
  var waiting=ap.filter(function(x){return x.status==="pending"||x.status==="sending"}),done=ap.filter(function(x){return x.status!=="pending"&&x.status!=="sending"}).slice(0,3);
  var hp='';if(apErr)hp+='<div class="state" style="border:2px solid var(--brand)">손님 알림 승인 목록을 불러오지 못했어요. 기다리는 요청이 있을 수 있어요.<button class="btn" style="margin:10px 0 0" onclick="renderOps(localStorage.getItem(\'kew_token\'))">다시 시도</button></div>';
  if(waiting.length)hp+='<h2 style="margin-top:14px;color:var(--brand)">손님 알림 승인 대기 '+waiting.length+'개</h2>'+waiting.map(function(x){return '<div class="state" style="border:2px solid var(--brand)"><div class="when">'+esc(kst(x.at))+' · '+agoKo(NOW-x.at)+' 요청 · '+(x.status==="sending"?(stuck(x)?'보내다 끊겼어요 — 일부에게만 갔을 수 있어요':'지금 보내는 중이에요'):'아직 손님에게 안 갔어요')+'</div>'+(x.lastError?'<div style="font-size:13px;color:var(--brand);margin-top:2px">'+esc(x.lastError)+'</div>':'')+'<div style="font-weight:700;font-size:16px;margin:4px 0;word-break:keep-all;overflow-wrap:anywhere">'+esc(x.title)+'</div><div class="mute" style="white-space:pre-line;font-size:13px;word-break:keep-all;overflow-wrap:anywhere">'+esc(x.body)+'</div>'+(x.view?'<a class="btn ghost" href="'+esc(x.view.replace(/^https?:\/\/[^/]+/,""))+'" style="display:block;text-align:center;margin:10px 0 0">📊 그때 대시보드 보기 <span style="font-weight:400;font-size:13px;opacity:.75">손님이 받을 화면 그대로</span></a>':'')+'<button class="btn ghost" style="margin:8px 0 0;font-size:14px;padding:10px" onclick="refreshAp(\''+esc(x.id)+'\',this)">🔄 지금 상태로 다시 만들기 <span style="font-weight:400;font-size:12.5px;opacity:.75">고친 내용으로 화면·문구를 새로</span></button><div style="display:flex;gap:8px;margin-top:10px">'+(x.status==="sending"?(stuck(x)?'<button class="btn" style="flex:1;margin:0" onclick="decideAp(\''+esc(x.id)+'\',true,this)">다시 보내기</button>':''):'<button class="btn" style="flex:1;margin:0" onclick="decideAp(\''+esc(x.id)+'\',true,this)">손님에게 보내기</button><button class="btn ghost" style="flex:1;margin:0" onclick="decideAp(\''+esc(x.id)+'\',false,this)">보내지 않기</button>')+'</div></div>'}).join("");
  if(done.length)hp+='<div class="mute" style="font-size:12.5px;margin:6px 0 0">최근 처리: '+done.map(function(x){var d=x.delivery;return esc(kst(x.decidedAt||x.at))+' '+(x.status==="sent"?"보냄"+(d?" (손님 기기 "+d.paid.sent+"대)":""):x.status==="rejected"?"안 보냄":"닫힘"+(x.why?" ("+esc(x.why.split(" — ")[0])+")":""))+' — '+esc(x.title.slice(0,30))+(x.status==="rejected"&&NOW-x.at<86400000?' <button style="border:0;background:none;color:var(--brand);font-size:12.5px;padding:0;text-decoration:underline" onclick="reopenAp(\''+esc(x.id)+'\',this)">다시 대기로</button>':'')}).join(" · ")+'</div>';
  var h=hp+'<a class="btn" href="/ops" style="margin:14px 0 6px;background:#1d2020;color:#fff;border:2px solid var(--brand)">📊 실시간 대시보드 보기 <span style="font-weight:400;font-size:13px;opacity:.75">운영자 전용</span></a>';
  h+='<h2 style="margin-top:18px">운영자 알림 '+items.length+'개'+(fresh?' · <span style="color:var(--brand)">새 알림 '+fresh+'개</span>':'')+'</h2>';
  if(!items.length)h+='<div class="state mute">아직 그때 화면이 저장된 알림이 없어요. 다음 알림부터 여기에 쌓여요.</div>';
  var PER=4,pages=Math.max(1,Math.ceil(items.length/PER));if(PAGE>=pages)PAGE=pages-1;var shown=items.slice(PAGE*PER,PAGE*PER+PER);
  shown.forEach(function(x){var isNew=sn.indexOf(x.id)<0;
    h+='<a class="item" href="'+esc(x.url)+'" onclick="markSeen(\''+esc(x.id)+'\')" style="display:block;color:inherit;text-decoration:none;'+(isNew?'border:2px solid var(--brand)':'')+'"><div class="when">'+(isNew?'<b style="color:var(--brand)">● 새 알림</b> · ':'')+esc(kst(x.at))+' · '+(x.kind==="ops"?'운영자 알림':x.to==="pending"||x.to==="sending"||x.to==="held"?'손님 알림 · 승인 대기 (손님에게 안 감)':x.to==="rejected"?'손님 알림 · 보내지 않음':x.to==="expired"?'손님 알림 · 닫힘 (손님에게 안 감)':'단계 변화 (손님도 받음)')+'</div><div style="font-weight:700;margin-top:4px">'+esc(x.headline||"")+'</div><div class="mute" style="font-size:13px;margin-top:4px">눌러서 그때의 대시보드 전체 보기 ›</div></a>'});
  if(pages>1)h+='<div style="display:flex;gap:8px;align-items:center;margin:10px 0"><button class="btn ghost" style="flex:1;padding:12px" '+(PAGE===0?'disabled':'')+' onclick="PAGE--;renderOps(localStorage.getItem(\'kew_token\'));window.scrollTo(0,0)">◀ 최근 알림</button><span class="mute">'+(PAGE*PER+1)+'–'+Math.min(items.length,PAGE*PER+PER)+' / '+items.length+'</span><button class="btn ghost" style="flex:1;padding:12px" '+(PAGE>=pages-1?'disabled':'')+' onclick="PAGE++;renderOps(localStorage.getItem(\'kew_token\'));window.scrollTo(0,0)">지난 알림 ▶</button></div>';
  h+='<button class="btn ghost" style="margin-top:18px" onclick="asCustomer()">👤 손님 화면 보기 <span style="font-weight:400;font-size:13px;opacity:.75">손님이 보는 알림함 그대로 · 제목 5번 누르면 다시 여기로</span></button>';
  $("#app").innerHTML=h}
if("serviceWorker" in navigator)navigator.serviceWorker.register("/sw.js").catch(function(){});
render();
</script></body></html>`;
}
