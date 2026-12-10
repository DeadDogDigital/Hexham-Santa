const sb=window.supabase.createClient("https://atqhqizzfnsokulmupmy.supabase.co","sb_publishable_-TvnUkpHRB9jkkNqJQAXCA_tkaAeY7_");
const $=s=>document.querySelector(s);
const $$=s=>Array.from(document.querySelectorAll(s));
const AUDIT_OWNER_ID="c58bc46e-a04f-4369-b7f0-f0baed44b38d";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]));
let allBookings=[];
let filterMode="upcoming";
let filterDate=null;


const LEGACY_ATTENDEE_OVERRIDE_KEY = "hexhamSanta.attendeeClassification.v1";
let attendeeOverrides = {};
let ticketAdultEvidence = {};
let attendeeClassificationsReady = false;
async function loadAttendeeClassifications(user, validChildIds) {
  const legacy = (() => {
    try { return JSON.parse(localStorage.getItem(LEGACY_ATTENDEE_OVERRIDE_KEY) || "{}") || {}; }
    catch { return {}; }
  })();
  const legacyRows = Object.entries(legacy)
    .filter(([childId, classification]) => validChildIds.has(childId) && (classification === "adult" || classification === "child"))
    .map(([child_id, classification]) => ({
      child_id,
      classification,
      reviewed_by: user.id,
      reviewed_at: new Date().toISOString()
    }));
  if (legacyRows.length) {
    const {error: migrationError} = await sb.from("santa_attendee_classifications")
      .upsert(legacyRows, {onConflict: "child_id", ignoreDuplicates: true});
    if (migrationError) {
      console.error("Could not migrate existing browser attendee decisions", migrationError.message);
      return false;
    }
  }
  try { localStorage.removeItem(LEGACY_ATTENDEE_OVERRIDE_KEY); } catch {}
  const {data,error} = await sb.from("santa_attendee_classifications").select("child_id,classification");
  if (error) {
    console.error("Could not load shared attendee classifications", error.message);
    return false;
  }
  attendeeOverrides = Object.fromEntries((data || []).map(row => [row.child_id, row.classification]));
  attendeeClassificationsReady = true;
  return true;
}
async function loadTicketAdultEvidence() {
  ticketAdultEvidence = {};
  const {data,error} = await sb.from("ticket_tailor_webhook_events").select("payload");
  if (error) { console.warn("Ticket Tailor classification evidence unavailable", error.message); return; }
  for (const row of (data || [])) {
    const payload = row.payload || {};
    const tickets = Array.isArray(payload.issued_tickets) ? payload.issued_tickets : [];
    const lines = Array.isArray(payload.line_items) ? payload.line_items : [];
    for (const ticket of tickets) {
      const line = lines.find(item => item.item_id && item.item_id === ticket.ticket_type_id);
      const description = String(line?.description || ticket.description || "");
      if (/additional\s+adult/i.test(description)) {
        ticketAdultEvidence[ticket.id] = "Ticket Tailor line item: " + description;
      }
    }
  }
}
function attendeeEvidence(child) {
  if (/^Adult\s*[-–—]/i.test(String(child?.preferred_name || "").trim())) return "Attendee label explicitly starts with Adult -";
  if (child?.ticket_tailor_ticket_id && ticketAdultEvidence[child.ticket_tailor_ticket_id]) return ticketAdultEvidence[child.ticket_tailor_ticket_id];
  return null;
}
function attendeeType(child) {
  if (Object.prototype.hasOwnProperty.call(attendeeOverrides, child.id)) return attendeeOverrides[child.id];
  return attendeeEvidence(child) ? "needs_review" : "child";
}
async function setAttendeeType(childId, type) {
  if (!attendeeClassificationsReady || (type !== "adult" && type !== "child")) {
    alert("Shared attendee classifications are not ready. Please refresh and try again.");
    return;
  }
  const {data:{user},error:userError} = await sb.auth.getUser();
  if (userError || !user) {
    alert("Your admin session could not be confirmed. Please sign in again.");
    return;
  }
  const {error} = await sb.from("santa_attendee_classifications").upsert({
    child_id: childId,
    classification: type,
    reviewed_by: user.id,
    reviewed_at: new Date().toISOString()
  }, {onConflict: "child_id"});
  if (error) {
    alert("Couldn't save the shared attendee decision: " + error.message);
    return;
  }
  attendeeOverrides[childId] = type;
  render();
}
function childAttendees(booking) {
  return (booking.santa_children || []).filter(child => attendeeType(child) !== "adult");
}
function attendeeReviewHtml(booking) {
  const flagged = (booking.santa_children || []).filter(child => attendeeEvidence(child) || attendeeType(child) !== "child");
  if (!flagged.length) return "";
  return '<div class="attendee-review print-hide"><strong>Attendee classification review</strong><p class="muted">Decisions are saved centrally and shared with all Santa administrators.</p>' +
    flagged.map(child => {
      const state = attendeeType(child);
      const label = state === "adult" ? "Adult" : state === "child" ? "Kept as child" : "Needs review";
      const reason = attendeeEvidence(child) || "Manually reviewed";
      return '<div class="child-detail"><strong>' + esc(child.preferred_name || "Unnamed attendee") + '</strong> · ' + label +
        '<div class="muted">' + esc(reason) + '</div>' +
        '<button type="button" class="secondary" data-attendee-adult="' + esc(child.id) + '">Move to adults</button> ' +
        '<button type="button" class="secondary" data-attendee-child="' + esc(child.id) + '">Keep as child</button></div>';
    }).join("") + '</div>';
}

function message(t){$("#msg").textContent=t;$("#msg").classList.remove("hidden")}
async function recordAdminActivity(eventType,summary,metadata={},actorId=null){
  try{
    const id=actorId||(await sb.auth.getUser()).data?.user?.id;
    if(!id)return;
    const {error}=await sb.from("santa_admin_audit_log").insert({actor_id:id,event_type:eventType,summary,metadata});
    if(error)console.warn("Could not record administrator activity",error.message);
  }catch(error){console.warn("Could not record administrator activity",error?.message||error)}
}
let trackedAuthUserId=null;
let signInLoggedForPage=false;
sb.auth.onAuthStateChange((event,session)=>{
  if(event==="INITIAL_SESSION"){
    trackedAuthUserId=session?.user?.id||null;
    return;
  }
  if(event==="SIGNED_IN"&&session?.user?.id){
    trackedAuthUserId=session.user.id;
    if(!signInLoggedForPage){
      signInLoggedForPage=true;
      const actorId=session.user.id;
      queueMicrotask(()=>recordAdminActivity("login","Signed in",{},actorId));
    }
    return;
  }
  if(event==="SIGNED_OUT"){
    const actorId=trackedAuthUserId;
    trackedAuthUserId=null;
    signInLoggedForPage=false;
    if(actorId)queueMicrotask(()=>recordAdminActivity("logout","Signed out",{},actorId));
    return;
  }
  if(session?.user?.id)trackedAuthUserId=session.user.id;
});
async function loadAuditLog(){
  const container=$("#audit-list");
  if(!container)return;
  const {data:{user}}=await sb.auth.getUser();
  if(user?.id!==AUDIT_OWNER_ID){$("#activity-log")?.classList.add("hidden");$("#activity-log-link")?.classList.add("hidden");return;}
  container.textContent="Loading activity…";
  const {data,error}=await sb.from("santa_admin_audit_log").select("id,actor_email,event_type,summary,created_at").order("created_at",{ascending:false}).limit(100);
  if(error){container.innerHTML='<p class="audit-empty">The activity log could not be loaded. Please refresh or check administrator access.</p>';return}
  if(!data?.length){container.innerHTML='<p class="audit-empty">No administrator activity has been recorded yet.</p>';return}
  container.innerHTML=data.map(item=>'<div class="audit-row"><div class="audit-time">'+esc(formatDateTime(item.created_at))+'</div><div class="audit-actor">'+esc(item.actor_email||"System")+'</div><div class="audit-summary">'+esc(item.summary||item.event_type||"Activity")+'</div></div>').join("");
}
function formatDateTime(value){
  if(!value)return "Time not set";
  return new Date(value).toLocaleString("en-GB",{weekday:"short",day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"});
}
function dateKey(value){
  if(!value)return "";
  const d=new Date(value);
  const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,"0"),day=String(d.getDate()).padStart(2,"0");
  return y+"-"+m+"-"+day;
}
function shortDate(value){
  if(!value)return "";
  return new Date(value).toLocaleDateString("en-GB",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
}
async function bootstrap(){
  const {data,error}=await sb.rpc("bootstrap_first_santa_admin");
  if(error)return {ok:false,error};
  return {ok:Boolean(data)};
}
function isGroupBooking(b){
  if(!b.visit_starts_at)return false;
  const d=new Date(b.visit_starts_at);
  return d.getHours()<15;
}
function isCancelled(b){return String(b.status||"confirmed").toLowerCase()==="cancelled"}
function bookingCard(b){
  const children=childAttendees(b);
  const status=String(b.status||"confirmed").toLowerCase();
  const statusLabel=status==="cancelled"?"CANCELLED":"CONFIRMED";
  const statusClass=status==="cancelled"?"cancelled":"confirmed";
  const selected=Boolean(b.group_print_selected);
  const checkedIn=Boolean(b.checked_in_at);
  const childHtml=children.length?children.map(c=>{
    const photo=c.photo_url?'<img class="child-photo" src="'+esc(c.photo_url)+'" alt="Photo of '+esc(c.preferred_name||"child")+'">':'<div class="child-photo-placeholder" aria-label="No photo added">🎅</div>';
    const photoActions='<div class="photo-actions print-hide"><button type="button" class="secondary" data-upload-photo="'+esc(c.id)+'">'+(c.photo_path?"Replace photo":"Add photo")+'</button>'+(c.photo_path?'<button type="button" class="secondary" data-remove-photo="'+esc(c.id)+'">Remove</button>':"")+'<input type="file" accept="image/jpeg,image/png,image/webp" data-photo-input="'+esc(c.id)+'" hidden></div>';
    return '<div class="child"><div class="child-photo-row">'+photo+'<div><div class="child-head"><strong>🎅 '+esc(c.preferred_name||"Unnamed child")+'</strong>'+(attendeeType(c)==="needs_review"?' <span class="status cancelled">NEEDS REVIEW</span>':"")+(c.age!=null?'<span>Age '+esc(c.age)+'</span>':"")+'</div><div class="child-detail"><strong>❤️ Loves:</strong> '+esc(c.interests||"Not provided")+'</div><div class="child-detail"><strong>💬 Santa should mention:</strong> '+esc(c.santa_notes||"Nothing noted")+'</div>'+photoActions+'</div></div></div>';
  }).join(""):'<p class="muted">No child details recorded.</p>';
  const token=String(b.treat_booklet_id||"").trim();
  const url=token?"https://giftlocal.netlify.app/treats/"+encodeURIComponent(token):"";
  const extras=b.extra_treats_booklets||[];
  const extraHtml=extras.map((x,i)=>'<div class="extra-treat-row"><strong>Additional booklet '+(i+1)+(x.label?' · '+esc(x.label):'')+'</strong><p><button type="button" data-show-extra-qr="'+esc(b.id)+'" data-extra-token="'+esc(x.treat_booklet_id)+'">SHOW ADDITIONAL QR</button> <a href="https://giftlocal.netlify.app/treats/'+encodeURIComponent(x.treat_booklet_id)+'" target="_blank" rel="noopener">Open booklet</a></p></div>').join('');
  const treatsHtml='<div class="treats-box"><h3>🎁 Santa’s Local Treats</h3>'+(token?'<p>Original booking booklet is linked and unchanged.</p><button type="button" data-show-qr="'+esc(b.id)+'">SHOW ORIGINAL FAMILY QR</button>':'<p>No original booklet is linked to this booking.</p>')+'<p class="muted">Every booking keeps its original booklet. Additional booklets are listed separately below.</p>'+extraHtml+'<div class="extra-booklet-add"><label for="extra-treats-token-'+esc(b.id)+'">Add an additional booklet link</label><input id="extra-treats-token-'+esc(b.id)+'" type="url" placeholder="Paste GiftLocal booklet link"><input id="extra-treats-label-'+esc(b.id)+'" type="text" placeholder="Optional label (e.g. Family 2)"><button type="button" data-add-extra-treats="'+esc(b.id)+'">ADD ADDITIONAL BOOKLET</button></div></div>';
  const groupSelectControl=isGroupBooking(b)&&!isCancelled(b)?'<label class="group-select"><input type="checkbox" data-group-select="'+esc(b.id)+'" '+(selected?"checked":"")+' > Include in group print list</label>':"";
  const checkinControl=!isCancelled(b)?'<label class="checkin-control"><input type="checkbox" data-checkin="'+esc(b.id)+'" '+(checkedIn?"checked":"")+' > Checked in</label>'+(checkedIn?'<span class="checkin-label">✓ Arrived</span>':""):"";
  const groupControls=groupSelectControl||checkinControl?'<div class="booking-actions print-hide">'+groupSelectControl+checkinControl+'</div>':"";
  return '<article class="booking '+statusClass+(selected?' group-selected':'')+'" data-booking-card="'+esc(b.id)+'"><div class="booking-top"><div><div class="visit-time">'+esc(formatDateTime(b.visit_starts_at))+(isGroupBooking(b)?' <span class="muted" style="font-size:.8em">· GROUP</span>':' <span class="muted" style="font-size:.8em">· PRIVATE</span>')+'</div><div class="parent">'+esc(((b.parent_first_name||"")+" "+(b.parent_last_name||"")).trim()||"Parent name not provided")+'</div><div class="muted">'+esc(b.parent_email||"No email")+(b.parent_phone?" · "+esc(b.parent_phone):"")+'</div><div class="muted">'+(b.booking_source&&b.booking_source!=="online"?"Source: "+esc(b.booking_source.replaceAll("_"," "))+" · ":"")+(b.payment_method?"Payment: "+esc(b.payment_method.replaceAll("_"," ")):"")+'</div></div><span class="status '+statusClass+'">'+statusLabel+'</span></div>'+groupControls+'<button type="button" class="booking-toggle" aria-expanded="false" data-toggle-booking="'+esc(b.id)+'">View booking details ＋</button><div class="booking-details hidden" id="details-'+esc(b.id)+'"><h3>Visit details</h3><p><strong>Visit time:</strong> '+esc(formatDateTime(b.visit_starts_at))+'</p><p><strong>Visit type:</strong> '+(isGroupBooking(b)?"Group visit":"Private visit")+'</p><p><strong>Parent:</strong> '+esc(((b.parent_first_name||"")+" "+(b.parent_last_name||"")).trim()||"Not provided")+'</p><p><strong>Email:</strong> '+esc(b.parent_email||"Not provided")+'</p><p><strong>Phone:</strong> '+esc(b.parent_phone||"Not provided")+'</p><h3>Children and Santa notes</h3><div class="children">'+childHtml+'</div>'+attendeeReviewHtml(b)+treatsHtml+'</div></article>';
}
async function linkTreatsBooklet(bookingId){
  const booking=allBookings.find(b=>b.id===bookingId);
  if(!booking)return alert("Booking not found. Refresh and try again.");
  if(String(booking.treat_booklet_id||"").trim())return alert("This booking already has a Treats booklet linked. Nothing has been changed.");
  const input=$("#treats-token-"+bookingId);
  const entered=String(input?.value||"").trim();
  if(!entered)return alert("Paste the family's Treats link or booklet token first.");
  let token=entered;
  if(/^https?:\/\//i.test(entered)){
    try{
      const url=new URL(entered);
      if(url.hostname!=="giftlocal.netlify.app")return alert("Please use a link from giftlocal.netlify.app.");
      const match=url.pathname.match(/^\/treats\/([^/]+)\/?$/i);
      if(!match)return alert("That doesn't look like a Treats booklet link. Paste the full booklet link or just its token.");
      token=decodeURIComponent(match[1]);
    }catch{return alert("That link doesn't look valid. Please check it and try again.");}
  }
  if(!/^[A-Za-z0-9_-]{8,200}$/.test(token))return alert("The booklet token doesn't look valid. Paste the full Treats link or its token.");
  const family=((booking.parent_first_name||"")+" "+(booking.parent_last_name||"")).trim()||"this family";
  if(!confirm("Link this Treats booklet to "+family+"’s booking at "+formatDateTime(booking.visit_starts_at)+"?\n\nMake sure you copied the link from the correct family booklet."))return;
  const {error}=await sb.from("santa_bookings").update({treat_booklet_id:token,updated_at:new Date().toISOString()}).eq("id",bookingId).is("treat_booklet_id",null);
  if(error){alert("Couldn't link the Treats booklet: "+error.message);return load();}
  alert("Treats booklet linked to this booking. The family QR is now available in the booking details.");
  await load();
}

async function addExtraTreatsBooklet(bookingId){
  const booking=allBookings.find(b=>b.id===bookingId);
  if(!booking)return alert("Booking not found. Refresh and try again.");
  const input=$("#extra-treats-token-"+bookingId);
  const labelInput=$("#extra-treats-label-"+bookingId);
  const entered=String(input?.value||"").trim();
  if(!entered)return alert("Paste the additional GiftLocal booklet link first.");
  let token=entered;
  if(/^https?:\/\//i.test(entered)){
    try{
      const url=new URL(entered);
      if(url.hostname!=="giftlocal.netlify.app")return alert("Please use a link from giftlocal.netlify.app.");
      const match=url.pathname.match(/^\/treats\/([^/]+)\/?$/i);
      if(!match)return alert("That doesn't look like a Treats booklet link. Paste the full booklet link or just its token.");
      token=decodeURIComponent(match[1]);
    }catch{return alert("That link doesn't look valid. Please check it and try again.");}
  }
  if(!/^[A-Za-z0-9_-]{8,200}$/.test(token))return alert("The booklet token doesn't look valid. Paste the full Treats link or its token.");
  if(token===String(booking.treat_booklet_id||"").trim())return alert("That's the original booking booklet. Paste the separate additional booklet link.");
  if((booking.extra_treats_booklets||[]).some(x=>x.treat_booklet_id===token))return alert("That additional booklet is already attached to this booking.");
  const label=String(labelInput?.value||"").trim().slice(0,80)||null;
  const family=((booking.parent_first_name||"")+" "+(booking.parent_last_name||"")).trim()||"this booking";
  if(!confirm("Add this extra Treats booklet to "+family+"’s booking at "+formatDateTime(booking.visit_starts_at)+"? The original booklet will remain unchanged."))return;
  const {error}=await sb.from("santa_booking_extra_treats_booklets").insert({booking_id:bookingId,treat_booklet_id:token,label});
  if(error){alert("Couldn't add the additional booklet: "+error.message);return load();}
  alert("Additional Treats booklet added. The original booklet has not been changed.");
  await load();
}
function showFamilyQr(bookingId,overrideToken=null,qrLabel="Original family booklet"){
  const b=allBookings.find(item=>item.id===bookingId);
  const token=String(overrideToken||b?.treat_booklet_id||"").trim();
  if(!token){alert("There isn't a Treats booklet linked to this booking yet.");return;}
  const url="https://giftlocal.netlify.app/treats/"+encodeURIComponent(token);
  if(typeof qrcode!=="function"){alert("The QR-code library did not load. Please refresh and try again.");return;}
  const qr=qrcode(0,"M");
  qr.addData(url);
  qr.make();
  const overlay=document.createElement("div");
  overlay.className="qr-overlay";
  overlay.setAttribute("role","dialog");
  overlay.setAttribute("aria-modal","true");
  overlay.innerHTML='<div class="qr-panel"><p class="muted">HEXHAM SANTA • DEPARTURE</p><h2>🎁 Your Santa’s Local Treats</h2><p>Scan this code to open your family’s personal booklet.</p><img alt="Family Treats booklet QR code" src="'+qr.createDataURL(8,4)+'"><p class="qr-url" id="family-booklet-url">' +esc(url)+'</p><button type="button" id="copy-family-link">Copy booklet link</button><p id="copy-family-link-status" class="muted" aria-live="polite"></p><button type="button" id="close-family-qr" class="secondary">Close</button></div>';
  document.body.appendChild(overlay);
  overlay.querySelector("#copy-family-link").onclick=async()=>{
    const button=overlay.querySelector("#copy-family-link");
    const status=overlay.querySelector("#copy-family-link-status");
    try{
      if(navigator.clipboard&&typeof navigator.clipboard.writeText==="function"){
        await navigator.clipboard.writeText(url);
      }else{
        const field=document.createElement("textarea");
        field.value=url;field.setAttribute("readonly","");
        field.style.position="fixed";field.style.opacity="0";field.style.pointerEvents="none";
        document.body.appendChild(field);field.focus();field.select();
        const copied=document.execCommand("copy");field.remove();
        if(!copied)throw new Error("Copy was not available");
      }
      button.textContent="Copied!";status.textContent="Booklet link copied. Paste it directly into your message."; 
    }catch(error){
      status.textContent="Copy wasn’t available. Please use the QR code, or copy the link text above."; 
    }
  };
  overlay.querySelector("#close-family-qr").onclick=()=>overlay.remove();
  overlay.addEventListener("click",event=>{if(event.target===overlay)overlay.remove()});
  document.addEventListener("keydown",function closeOnEscape(event){if(event.key==="Escape"){overlay.remove();document.removeEventListener("keydown",closeOnEscape)}});
}
function nextSessionStart(){
  const now=Date.now();
  const future=allBookings.filter(b=>b.visit_starts_at&&new Date(b.visit_starts_at).getTime()>=now).sort((a,b)=>new Date(a.visit_starts_at)-new Date(b.visit_starts_at));
  return future.length?new Date(future[0].visit_starts_at).getTime():null;
}
function currentVisibleBookings(){
  let bookings=[...allBookings];
  const session=nextSessionStart();
  if(filterMode==="next"&&session!==null) bookings=bookings.filter(b=>b.visit_starts_at&&new Date(b.visit_starts_at).getTime()===session);
  else if(filterMode==="today"){const key=dateKey(new Date());bookings=bookings.filter(b=>dateKey(b.visit_starts_at)===key)}
  else if(filterMode==="tomorrow"){const d=new Date();d.setDate(d.getDate()+1);bookings=bookings.filter(b=>dateKey(b.visit_starts_at)===dateKey(d))}
  else if(filterMode==="date"&&filterDate) bookings=bookings.filter(b=>dateKey(b.visit_starts_at)===filterDate);
  else if(filterMode==="upcoming") bookings=bookings.filter(b=>!b.visit_starts_at||new Date(b.visit_ends_at||b.visit_starts_at).getTime()>=Date.now());
  else if(filterMode==="past") bookings=bookings.filter(b=>b.visit_starts_at&&new Date(b.visit_ends_at||b.visit_starts_at).getTime()<Date.now());
  return bookings;
}
function render(){
  const bookings=currentVisibleBookings();
  const session=nextSessionStart();
  const confirmed=bookings.filter(b=>!isCancelled(b));
  $("#booking-count").textContent=bookings.length+" booking"+(bookings.length===1?"":"s")+(confirmed.length!==bookings.length?" · "+confirmed.length+" active":"");
  let title=filterMode==="upcoming"?"Upcoming sessions":filterMode==="past"?"Past sessions · Archive":"All bookings";
  if(filterMode==="next") title=session===null?"No upcoming sessions":("Next session · "+formatDateTime(new Date(session)));
  if(filterMode==="today") title="Today · "+shortDate(new Date());
  if(filterMode==="tomorrow"){const d=new Date();d.setDate(d.getDate()+1);title="Tomorrow · "+shortDate(d)}
  if(filterMode==="date"&&filterDate) title="Selected date · "+shortDate(filterDate+"T12:00:00");
  $("#selection-title").textContent=" · "+title;
  $("#bookings").innerHTML=bookings.map(bookingCard).join("")||"<p>No bookings match this view.</p>";
  $$(".filter-buttons button").forEach(btn=>btn.classList.toggle("active",btn.dataset.filter===filterMode));
  $$("[data-attendee-adult]").forEach(btn=>btn.onclick=()=>setAttendeeType(btn.dataset.attendeeAdult,"adult"));
  $$("[data-attendee-child]").forEach(btn=>btn.onclick=()=>setAttendeeType(btn.dataset.attendeeChild,"child"));
  $$("[data-toggle-booking]").forEach(btn=>btn.onclick=()=>{const panel=$("#details-"+btn.dataset.toggleBooking);const opening=panel.classList.contains("hidden");panel.classList.toggle("hidden",!opening);btn.setAttribute("aria-expanded",String(opening));btn.textContent=opening?"Hide booking details −":"View booking details ＋"});
  $$("[data-show-qr]").forEach(btn=>btn.onclick=()=>showFamilyQr(btn.dataset.showQr,null,"Original family booklet"));
  $$("[data-show-extra-qr]").forEach(btn=>btn.onclick=()=>showFamilyQr(btn.dataset.showExtraQr,btn.dataset.extraToken,"Additional Treats booklet"));
  $$("[data-add-extra-treats]").forEach(btn=>btn.onclick=()=>addExtraTreatsBooklet(btn.dataset.addExtraTreats));
  $$("[data-link-treats]").forEach(btn=>btn.onclick=()=>linkTreatsBooklet(btn.dataset.linkTreats));
  $$("[data-group-select]").forEach(input=>input.onchange=()=>updateBookingField(input.dataset.groupSelect,"group_print_selected",input.checked));
  $$("[data-checkin]").forEach(input=>input.onchange=()=>updateBookingField(input.dataset.checkin,"checked_in_at",input.checked?new Date().toISOString():null));
  $$("[data-upload-photo]").forEach(btn=>btn.onclick=()=>{const input=$('[data-photo-input="'+btn.dataset.uploadPhoto+'"]');if(input)input.click()});
  $$("[data-photo-input]").forEach(input=>input.onchange=()=>{const file=input.files&&input.files[0];if(file)uploadChildPhoto(input.dataset.photoInput,file)});
  $$("[data-remove-photo]").forEach(btn=>btn.onclick=()=>removeChildPhoto(btn.dataset.removePhoto));
  const selected=allBookings.filter(b=>b.group_print_selected&&!isCancelled(b)&&isGroupBooking(b));
  $("#group-selection-count").textContent=selected.length+" selected";
  document.title="Hexham Santa — "+title;
}
async function updateBookingField(id,field,value){
  const patch={};patch[field]=value;
  const {error}=await sb.from("santa_bookings").update(patch).eq("id",id);
  if(error){alert("Couldn't save this change: "+error.message);return load()}
  const booking=allBookings.find(b=>b.id===id);if(booking)booking[field]=value;
  render();
}
async function selectAllGroupBookings(){
  if(filterMode==="all"||filterMode==="next"||filterMode==="upcoming"||filterMode==="past"){alert("Choose a specific date using Today, Tomorrow or Choose date before selecting group bookings. This prevents accidentally selecting bookings from multiple days.");return}
  const visible=currentVisibleBookings();
  const candidates=visible.filter(b=>isGroupBooking(b)&&!isCancelled(b));
  if(!candidates.length){alert("There are no group bookings on this date.");return}
  const ids=candidates.map(b=>b.id);
  const {error}=await sb.from("santa_bookings").update({group_print_selected:true}).in("id",ids);
  if(error){alert("Couldn't select group bookings: "+error.message);return}
  candidates.forEach(b=>b.group_print_selected=true);
  render();
}
async function clearGroupSelection(){
  const selected=allBookings.filter(b=>b.group_print_selected);
  if(!selected.length)return;
  const {error}=await sb.from("santa_bookings").update({group_print_selected:false}).in("id",selected.map(b=>b.id));
  if(error){alert("Couldn't clear selection: "+error.message);return}
  selected.forEach(b=>b.group_print_selected=false);
  render();
}
function printSelectedGroup(){
  const selected=allBookings.filter(b=>b.group_print_selected&&!isCancelled(b)&&isGroupBooking(b)).sort((a,b)=>new Date(a.visit_starts_at)-new Date(b.visit_starts_at));
  if(!selected.length){alert("Select one or more group bookings first.");return}
  void recordAdminActivity("group_print_briefing","Printed group visit briefing",{booking_count:selected.length,child_count:selected.reduce((n,b)=>n+childAttendees(b).length,0)});
  const children=selected.flatMap(b=>childAttendees(b).map(c=>({booking:b,child:c})));
  const childHtml=children.map(({booking:b,child:c})=>{
    const photo=c.photo_url?'<img src="'+esc(c.photo_url)+'" alt="Photo of '+esc(c.preferred_name||"child")+'">':'<div class="photo-empty">No photo</div>';
    return '<article class="child">'+photo+'<div><h3>'+esc(c.preferred_name||"Unnamed child")+(c.age!=null?' · Age '+esc(c.age):"")+'</h3><p class="meta">Family: '+esc(((b.parent_first_name||"")+" "+(b.parent_last_name||"")).trim()||"Not provided")+' · Booking '+esc(formatDateTime(b.visit_starts_at))+'</p><p><strong>Loves:</strong> '+esc(c.interests||"Not provided")+'</p><p><strong>Santa should mention:</strong> '+esc(c.santa_notes||"Nothing noted")+'</p></div></article>';
  }).join("");
  const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hexham Santa — Group Visit Briefing</title><style>'+
    'body{font:11pt/1.4 Arial,sans-serif;color:#111;background:#fff;margin:24px}h1{font: bold 24pt Georgia,serif;margin:0 0 8px}h2{font-size:15pt;margin:22px 0 8px}.eyebrow{font-size:9pt;letter-spacing:.12em}.meta{font-size:9.5pt;color:#444;margin:4px 0}.summary{color:#333}.session-time{font-size:14pt;background:#f4ead6;border-left:5px solid #c49a2a;padding:10px 12px;margin:16px 0}.child{display:grid;grid-template-columns:84px 1fr;gap:14px;padding:14px 0;border-top:1px solid #bbb;break-inside:avoid;page-break-inside:avoid}.child img,.photo-empty{width:84px;height:84px;object-fit:cover;border-radius:5px}.photo-empty{display:flex;align-items:center;justify-content:center;background:#eee;color:#555;font-size:9pt}.child h3{font-size:13pt;margin:0 0 3px}.child p{margin:5px 0}.confidential{font-size:9pt;color:#444;border-top:1px solid #bbb;padding-top:10px;margin-top:22px}.actions{position:sticky;top:0;background:#fdf6e8;padding:10px;margin:-24px -24px 24px;display:flex;gap:10px;border-bottom:1px solid #d7c7a7}.actions button{border:0;border-radius:999px;padding:10px 16px;background:#7a1f2e;color:#fff;font-weight:bold;font-size:11pt;cursor:pointer}.actions .secondary{background:#e8d5b0;color:#1a1208}@media print{body{margin:0}.actions{display:none!important}.child{break-inside:avoid;page-break-inside:avoid}}@page{margin:14mm}'+
    '</style></head><body><div class="actions"><button onclick="window.print()">Print briefing</button><button class="secondary" onclick="window.close()">Close preview</button></div><p class="eyebrow">HEXHAM SANTA EXPERIENCE · PRIVATE STAFF BRIEFING</p><h1>Group Visit Briefing</h1><p class="session-time"><strong>Session date:</strong> '+esc(new Date(selected[0].visit_starts_at).toLocaleDateString("en-GB",{weekday:"long",day:"numeric",month:"long",year:"numeric"}))+'<br><strong>Session time:</strong> '+esc([...new Set(selected.map(b=>new Date(b.visit_starts_at).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"})))].join(", "))+'</p><p class="summary">'+esc(selected.length)+' bookings · '+esc(children.length)+' children · Prepared '+esc(new Date().toLocaleString("en-GB"))+'</p><hr><h2>Children meeting Santa</h2>'+childHtml+'<p class="confidential">Confidential operational information. Please keep this sheet with authorised event staff and dispose of it securely after use.</p></body></html>';
  const preview=window.open("","_blank");
  if(!preview){alert("Your browser blocked the print preview window. Please allow pop-ups for this admin page and try again.");return}
  preview.document.open();
  preview.document.write(html);
  preview.document.close();
  const startPrint=()=>{
    const images=Array.from(preview.document.images);
    Promise.all(images.map(img=>img.complete?Promise.resolve():new Promise(resolve=>{img.onload=resolve;img.onerror=resolve}))).then(()=>setTimeout(()=>{try{preview.focus();preview.print()}catch(e){console.error("Could not open native print preview",e)}},250));
  };
  if(preview.document.readyState==="complete")startPrint();
  else preview.addEventListener("load",startPrint,{once:true});
}
async function uploadChildPhoto(childId,file){
  if(!["image/jpeg","image/png","image/webp"].includes(file.type)){alert("Please choose a JPG, PNG or WebP image.");return}
  if(file.size>5*1024*1024){alert("Please choose an image smaller than 5 MB.");return}
  const child=allBookings.flatMap(b=>b.santa_children||[]).find(c=>c.id===childId);
  if(!child)return alert("Child record not found. Refresh and try again.");
  const safeName=file.name.toLowerCase().replace(/[^a-z0-9._-]/g,"-").slice(-80)||"photo";
  const path=childId+"/"+Date.now()+"-"+safeName;
  const {error:uploadError}=await sb.storage.from("santa-child-photos").upload(path,file,{upsert:false,contentType:file.type});
  if(uploadError){alert("Photo upload failed: "+uploadError.message);return}
  const {error:updateError}=await sb.from("santa_children").update({photo_path:path}).eq("id",childId);
  if(updateError){await sb.storage.from("santa-child-photos").remove([path]);alert("Photo uploaded but could not be linked: "+updateError.message);return}
  if(child.photo_path)await sb.storage.from("santa-child-photos").remove([child.photo_path]);
  await load();
}
async function removeChildPhoto(childId){
  if(!confirm("Remove this child's photo?"))return;
  const child=allBookings.flatMap(b=>b.santa_children||[]).find(c=>c.id===childId);
  if(!child||!child.photo_path)return;
  const {error:updateError}=await sb.from("santa_children").update({photo_path:null}).eq("id",childId);
  if(updateError){alert("Couldn't remove the photo: "+updateError.message);return}
  const {error:removeError}=await sb.storage.from("santa-child-photos").remove([child.photo_path]);
  if(removeError)console.warn("Photo path cleared but storage cleanup failed",removeError.message);
  await load();
}

let boxOfficeEvents = [];
let currentBoxOfficeAttemptId = null;
function boxOfficeMessage(text, isError=false){
 const el=$("#bo-message"); if(!el)return;
 el.textContent=text; el.classList.remove("hidden");
 el.style.background=isError?"#f3d8d8":"#eee3cc";
}
function formatBoxOfficePrice(ticket){
 const amount=Number(ticket?.price);
 if(!Number.isFinite(amount))return "Price unavailable";
 return amount===0?"Free":new Intl.NumberFormat("en-GB",{style:"currency",currency:String(ticket.currency||"gbp").toUpperCase()}).format(amount/100);
}
function renderBoxOfficeChildren(){
 const count=Number($("#bo-count")?.value||1), host=$("#bo-children");
 if(!host)return;
 host.innerHTML=Array.from({length:count},(_,i)=>'<div class="booking" style="margin-top:12px"><strong>Child '+(i+1)+'</strong><label>Child name</label><input data-bo-child-name="'+i+'" required><div class="row"><div style="flex:1"><label>Age</label><input data-bo-child-age="'+i+'" type="number" min="0" max="18"></div><div style="flex:2"><label>Interests</label><input data-bo-child-interests="'+i+'"></div></div><label>Anything Santa should mention</label><textarea data-bo-child-notes="'+i+'" rows="2"></textarea></div>').join("");
}
async function loadBoxOfficeEvents(){
 const select=$("#bo-event"); if(!select)return;
 select.innerHTML='<option value="">Loading sessions…</option>';
 try{
  const {data:{session}}=await sb.auth.getSession();
  const response=await fetch("/api/box-office-events",{headers:{Authorization:"Bearer "+session.access_token}});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||"Could not load sessions.");
  const now=Date.now();
  boxOfficeEvents=(data.events||[]).map(event=>({...event,ticket_types:(event.ticket_types||[]).filter(ticket=>["on_sale","admin_only"].includes(ticket.status)&&Number(ticket.remaining)>0)})).filter(event=>Number.isFinite(Date.parse(event.start||""))&&Date.parse(event.start)>now&&!event.unavailable&&event.ticket_types.length>0).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
  select.innerHTML=boxOfficeEvents.length?'<option value="">Choose an available future session</option>'+boxOfficeEvents.map(e=>'<option value="'+esc(e.id)+'">'+esc(formatDateTime(e.start))+' · '+esc(e.name||"Santa session")+'</option>').join(""):'<option value="">No future sessions with available tickets</option>';
 }catch(error){select.innerHTML='<option value="">Sessions unavailable</option>';boxOfficeMessage(error.message,true)}
}
function updateBoxOfficeTicketTypes(){
 const event=boxOfficeEvents.find(e=>e.id===$("#bo-event")?.value), select=$("#bo-ticket"), info=$("#bo-availability");
 if(!select||!info)return;
 if(!event){select.innerHTML='<option value="">Choose a session first</option>';select.disabled=true;info.textContent="Choose a session to see live ticket availability.";return}
 const tickets=event.ticket_types||[];
 select.innerHTML='<option value="">Choose ticket type</option>'+tickets.map(t=>'<option value="'+esc(t.id)+'">'+esc(t.name)+' · '+esc(formatBoxOfficePrice(t))+' · '+t.remaining+' available</option>').join("");
 select.disabled=!tickets.length;
 info.textContent=event.unavailable?"Ticket sales are currently unavailable.":tickets.length?tickets.map(t=>t.name+": "+formatBoxOfficePrice(t)+" each, "+t.remaining+" remaining").join(" · "):"No box office ticket types are available for this session.";
}
async function submitBoxOfficeBooking(){
 const event=boxOfficeEvents.find(e=>e.id===$("#bo-event").value), ticket=event?.ticket_types?.find(t=>t.id===$("#bo-ticket").value);
 if(!event||!ticket)return boxOfficeMessage("Choose a session and ticket type first.",true);
 const children=Array.from({length:Number($("#bo-count").value)},(_,i)=>({
  preferred_name:$('[data-bo-child-name="'+i+'"]').value.trim(),
  age:$('[data-bo-child-age="'+i+'"]').value,
  interests:$('[data-bo-child-interests="'+i+'"]').value.trim(),
  santa_notes:$('[data-bo-child-notes="'+i+'"]').value.trim()
 }));
 const parent={first_name:$("#bo-first").value.trim(),last_name:$("#bo-last").value.trim(),email:$("#bo-email").value.trim(),phone:$("#bo-phone").value.trim()};
 const emailDetails=$("#bo-email-child-details")?.checked===true;
 if(!parent.first_name||!parent.last_name||!parent.email||(!emailDetails&&children.some(c=>!c.preferred_name)))return boxOfficeMessage("Enter the parent’s name and email, and a name for every child unless you are emailing the details form.",true);
 if(children.some(c=>c.age!==""&&(!Number.isInteger(Number(c.age))||Number(c.age)<0||Number(c.age)>18)))return boxOfficeMessage("Child ages must be between 0 and 18.",true);
 if(ticket.remaining<children.length)return boxOfficeMessage("There are not enough tickets remaining for this booking.",true);
 const unitPrice=Number(ticket.price)/100;
 if(!Number.isFinite(unitPrice)||unitPrice<0)return boxOfficeMessage("Ticket Tailor has not returned a valid price for this ticket type. Do not take payment.",true);
 const totalPrice=unitPrice*children.length;
 const priceLabel=new Intl.NumberFormat("en-GB",{style:"currency",currency:String(ticket.currency||"gbp").toUpperCase()}).format(totalPrice);
 if(!confirm("Issue "+children.length+" Ticket Tailor ticket(s) for "+parent.first_name+" "+parent.last_name+"?\n\nTicket price: "+formatBoxOfficePrice(ticket)+" each\nTotal to collect: "+priceLabel+"\n\nConfirm that the full payment has been received."))return;
 const button=$("#bo-submit");button.disabled=true;button.textContent="Creating booking…";
 boxOfficeMessage("Checking live availability and issuing tickets. Please do not close this page or submit again.");
 try{
  const {data:{session}}=await sb.auth.getSession();
  const response=await fetch("/api/create-in-person-booking",{method:"POST",headers:{"content-type":"application/json",Authorization:"Bearer "+session.access_token},body:JSON.stringify({
   idempotency_key:currentBoxOfficeAttemptId||(currentBoxOfficeAttemptId=crypto.randomUUID()),event_id:event.id,event_series_id:event.event_series_id,ticket_type_id:ticket.id,
   event_name:event.name,visit_starts_at:event.start,visit_ends_at:event.end,parent,children,payment_method:$("#bo-payment").value,child_details_mode:emailDetails?"email":"now"
  })});
  const result=await response.json();
  if(!response.ok||!result.ok){
   if(result.recovery_required){
    currentBoxOfficeAttemptId=result.attempt_id||currentBoxOfficeAttemptId;
    $("#bo-recover").classList.remove("hidden");
   }
   boxOfficeMessage(result.message||result.error||"Booking could not be completed. Do not submit this sale again until it has been reconciled.",true);
   return;
  }
  currentBoxOfficeAttemptId=null;$("#bo-recover").classList.add("hidden");
  boxOfficeMessage("Booking created successfully. "+children.length+" Ticket Tailor ticket(s) issued at "+formatBoxOfficePrice(ticket)+" each ("+priceLabel+" total). "+(emailDetails?"A secure parent details email was requested. ":"")+"The booking is now in the dashboard.");
  ["#bo-first","#bo-last","#bo-email","#bo-phone"].forEach(id=>$(id).value="");
  $("#bo-count").value="1";$("#bo-email-child-details").checked=false;renderBoxOfficeChildren();await load();await loadBoxOfficeEvents();
 }catch(error){boxOfficeMessage(error.message||"Booking request failed. Do not submit again until the attempt has been reconciled.",true);$("#bo-recover").classList.remove("hidden");}
 finally{button.disabled=false;button.textContent="Create booking and issue tickets"}
}


async function recoverBoxOfficeAttempt(){
 if(!currentBoxOfficeAttemptId)return boxOfficeMessage("There is no incomplete attempt to reconcile.",true);
 const button=$("#bo-recover");button.disabled=true;button.textContent="Checking Ticket Tailor…";
 try{
  const {data:{session}}=await sb.auth.getSession();
  const response=await fetch("/api/recover-box-office-attempt",{method:"POST",headers:{"content-type":"application/json",Authorization:"Bearer "+session.access_token},body:JSON.stringify({attempt_id:currentBoxOfficeAttemptId})});
  const result=await response.json();
  if(result.ok&&result.complete){
   currentBoxOfficeAttemptId=null;button.classList.add("hidden");
   boxOfficeMessage("Recovery complete. The existing tickets have been reconciled and the booking is now in the dashboard.");
   await load();
  }else{
   if(result.recovery_required)button.classList.remove("hidden");
   boxOfficeMessage(result.message||result.error||"Recovery is still required. Do not submit this sale again.",true);
  }
 }catch(error){boxOfficeMessage(error.message||"Could not reconcile this attempt. Do not submit it again.",true)}
 finally{button.disabled=false;button.textContent="Reconcile incomplete booking"}
}

async function load(){
 const {data:{user}}=await sb.auth.getUser();
 const auditOwner=user?.id===AUDIT_OWNER_ID;
 $("#activity-log-link")?.classList.toggle("hidden",!auditOwner);
 $("#activity-log")?.classList.toggle("hidden",!auditOwner);
 if(!user){$("#auth").classList.remove("hidden");$("#app").classList.add("hidden");return}
 const boot=await bootstrap();
 if(!boot.ok){$("#auth").classList.remove("hidden");$("#app").classList.add("hidden");message(boot.error?.message||"This account is not authorised as a Santa admin.");return}
 $("#auth").classList.add("hidden");$("#app").classList.remove("hidden");$("#who").textContent=user.email||"Signed in";
 loadBoxOfficeEvents();
 const {data,error}=await sb.from("santa_bookings").select("*,santa_children(*)").order("visit_starts_at");
 if(error){$("#bookings").innerHTML="<p>"+esc(error.message)+"</p>";return}
 allBookings=data||[];
 const validChildIds = new Set(allBookings.flatMap(booking => (booking.santa_children || []).map(child => child.id)));
 if (!(await loadAttendeeClassifications(user, validChildIds))) {
   $("#bookings").innerHTML="<p>Shared attendee classifications could not be loaded. Please refresh or contact the system administrator before printing.</p>";
   alert("Shared attendee classifications could not be loaded. No print sheets should be produced until the dashboard is refreshed and the shared decisions load successfully.");
   return;
 }
 await loadTicketAdultEvidence();
 const {data:extraBooklets,error:extraError}=await sb.from("santa_booking_extra_treats_booklets").select("*");
 if(extraError)console.error("Could not load additional Treats booklets",extraError.message);
 const extrasByBooking=new Map();
 for(const item of (extraBooklets||[])){const list=extrasByBooking.get(item.booking_id)||[];list.push(item);extrasByBooking.set(item.booking_id,list);}
 for(const booking of allBookings)booking.extra_treats_booklets=extrasByBooking.get(booking.id)||[];
 for(const booking of allBookings){
   for(const child of (booking.santa_children||[])){
     child.photo_url=null;
     if(child.photo_path){
       const {data:signed}=await sb.storage.from("santa-child-photos").createSignedUrl(child.photo_path,604800);
       if(signed?.signedUrl)child.photo_url=signed.signedUrl;
     }
   }
 }
 render();
 await loadAuditLog();
}
$$(".filter-buttons button").forEach(btn=>btn.onclick=()=>{filterMode=btn.dataset.filter;filterDate=null;$("#date-filter").value="";render()});
$("#date-filter").onchange=()=>{filterDate=$("#date-filter").value;filterMode=filterDate?"date":"all";render()};
$("#print").onclick=()=>window.print();
$("#refresh-audit")?.addEventListener("click",loadAuditLog);
$("#select-all-groups").onclick=selectAllGroupBookings;
$("#clear-group-selection").onclick=clearGroupSelection;
$("#print-group-briefing").onclick=printSelectedGroup;
window.addEventListener("afterprint",()=>{document.body.classList.remove("printing-group");const sheet=$("#group-print-sheet");if(sheet)sheet.setAttribute("aria-hidden","true")});
$("#signup").onclick=async()=>{
 const email=$("#email").value.trim(),password=$("#password").value;
 if(password.length<8)return message("Use a password of at least 8 characters.");
 const {data,error}=await sb.auth.signUp({email,password});
 if(error)return message(error.message);
 if(data.session){await load();await loadAuditLog();return}
 message("Account created. Check your email if Supabase asks you to confirm the account, then sign in.");
};
$("#login").onclick=async()=>{
 const button=$("#login");
 const email=$("#email").value.trim(),password=$("#password").value;
 if(!email||!password)return message("Enter your email address and password.");
 button.disabled=true;button.textContent="Signing in…";
 $("#msg").classList.add("hidden");
 try{
  const {data,error}=await sb.auth.signInWithPassword({email,password});
  if(error)throw error;
  if(!data?.user)throw new Error("Supabase did not return a signed-in user.");
  await load();
  await loadAuditLog();
 }catch(error){
  console.error("Santa admin sign-in failed",error);
  message(error?.message||"Sign-in failed. Please try again.");
 }finally{
  button.disabled=false;button.textContent="Sign in";
 }
};
$("#forgot-password").onclick=async()=>{
  const email=$("#email").value.trim();
  if(!email)return message("Enter your email address first, then choose Forgot password.");
  const button=$("#forgot-password");
  button.disabled=true;button.textContent="Sending…";
  $("#msg").classList.add("hidden");
  try{
    const {error}=await sb.auth.resetPasswordForEmail(email,{
      redirectTo:window.location.origin+"/reset-password.html"
    });
    if(error)throw error;
    message("If an account exists for that email address, a password reset link has been sent. Check your inbox and spam folder.");
  }catch(error){
    message(error?.message||"Could not send the password reset email. Please try again.");
  }finally{
    button.disabled=false;button.textContent="Forgot password?";
  }
};
$("#logout").onclick=async()=>{await sb.auth.signOut();load()};
load();
$("#bo-count")?.addEventListener("change",renderBoxOfficeChildren);
$("#bo-event")?.addEventListener("change",updateBoxOfficeTicketTypes);
$("#bo-submit")?.addEventListener("click",submitBoxOfficeBooking);
$("#bo-recover")?.addEventListener("click",recoverBoxOfficeAttempt);
renderBoxOfficeChildren();

/* Session Print Pack: independent of the existing selected-group briefing. */
function sessionPackGroups(dateValue){
  if(!dateValue)return [];
  const rows=allBookings.filter(b=>b.visit_starts_at&&dateKey(b.visit_starts_at)===dateValue&&!isCancelled(b));
  const groups=new Map();
  for(const booking of rows){
    const start=new Date(booking.visit_starts_at);
    const key=String(start.getTime());
    if(!groups.has(key))groups.set(key,{start,bookings:[],type:isGroupBooking(booking)?"GROUP":"PRIVATE"});
    const group=groups.get(key);
    group.bookings.push(booking);
    if(group.type!==(isGroupBooking(booking)?"GROUP":"PRIVATE"))group.type="MIXED";
  }
  return [...groups.values()].sort((a,b)=>a.start-b.start);
}
function renderSessionPackList(){
  const date=$("#session-pack-date")?.value;
  const host=$("#session-pack-list"),status=$("#session-pack-status");
  if(!host||!status)return;
  const groups=sessionPackGroups(date);
  host.innerHTML=groups.map((g,i)=>{
    const childCount=g.bookings.reduce((n,b)=>n+childAttendees(b).length,0);
    return '<div class="session-pack-item"><strong>'+esc(g.start.toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"}))+' · '+esc(g.type)+'</strong><span>'+g.bookings.length+' families · '+childCount+' children</span><br><button type="button" data-print-session="'+i+'">Print this session</button></div>';
  }).join("")||'<p>No confirmed sessions found for this date.</p>';
  status.textContent=groups.length?groups.length+" session(s) ready to print.":"";
  $$("[data-print-session]").forEach(btn=>btn.onclick=()=>printSessionPack(date,Number(btn.dataset.printSession)));
}
function sessionSheetHtml(group,index,total,date){
  const families=group.bookings.map(b=>{
    const parent=((b.parent_first_name||"")+" "+(b.parent_last_name||"")).trim()||"Family name not provided";
    const kids=childAttendees(b).map(c=>{
      return '<div class="kid"><div class="kid-info"><div class="kid-name">'+esc(c.preferred_name||"Name not provided")+(c.age!=null?' <span>Age '+esc(c.age)+'</span>':"")+'</div><div class="kid-detail"><b>Loves:</b> '+esc(c.interests||"Not provided")+'</div><div class="kid-detail"><b>Santa notes:</b> '+esc(c.santa_notes||"Nothing noted")+'</div></div></div>';
    }).join("");
    return '<section class="family">'+(kids||'<p>No child details recorded.</p>')+'<div class="booked-by">Booked by: '+esc(parent)+'</div></section>';
  }).join("");
  return '<article class="session-sheet"><div class="trim-area"><div class="sheet-content"><header class="sheet-head"><div class="sheet-brand">HEXHAM SANTA EXPERIENCE</div><div class="sheet-date">'+esc(new Date(date+"T12:00:00").toLocaleDateString("en-GB",{weekday:"long",day:"numeric",month:"long",year:"numeric"}))+'</div><div class="sheet-time">'+esc(group.start.toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"}))+'</div></header><main class="sheet-families">'+families+'</main><footer>PRIVATE STAFF BRIEFING · PLEASE KEEP CONFIDENTIAL</footer></div></div></article>';
}
function printSessionPack(dateValue,onlyIndex=null){
  const groups=sessionPackGroups(dateValue);
  if(!groups.length){alert("There are no confirmed sessions to print for this date.");return}
  const selected=onlyIndex===null?groups:[groups[onlyIndex]].filter(Boolean);
  if(!selected.length)return;
  void recordAdminActivity("session_print_pack","Printed session print pack",{date:dateValue,session_count:selected.length,scope:onlyIndex===null?"all_sessions":"single_session"});
  const pages=selected.map(g=>sessionSheetHtml(g,groups.indexOf(g),groups.length,dateValue)).join("");
  const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Santa Session Print Pack</title><style>'+
  '*{box-sizing:border-box}html,body{margin:0;padding:0;font-family:Arial,sans-serif;color:#171717}.actions{padding:12px;background:#fdf6e8;display:flex;gap:10px;position:sticky;top:0;z-index:5}.actions button{border:0;border-radius:20px;padding:10px 16px;background:#7a1f2e;color:#fff;font-weight:bold}.actions .secondary{background:#e8d5b0;color:#1a1208}.session-sheet{width:210mm;min-height:297mm;position:relative;page-break-after:always;break-after:page;display:block;padding:18mm 0;overflow:visible}.trim-area{width:174mm;min-height:261mm;margin:0 auto;border:1px dashed #bbb;padding:4mm;display:block;overflow:visible}.sheet-content{display:block}.sheet-head{border-bottom:1.2mm solid #7a1f2e;padding-bottom:2.5mm;margin-bottom:2mm}.sheet-brand{font-size:10pt;letter-spacing:1.5pt;font-weight:bold;color:#7a1f2e}.sheet-date{font-size:17pt;font-weight:bold;margin-top:2mm}.sheet-time{font-size:30pt;line-height:1.05;font-weight:bold;color:#7a1f2e}.sheet-families{overflow:visible}.family{border-bottom:.3mm solid #bbb;padding:2mm 0;break-inside:auto;page-break-inside:auto}.booked-by{font-size:9pt;color:#555;margin-top:1mm}.kid{display:flex;gap:3mm;padding:1.5mm 0;break-inside:avoid;page-break-inside:avoid}.kid-info{font-size:13pt;line-height:1.3;min-width:0}.kid-detail{font-size:15pt;line-height:1.35;margin-top:1.5mm}.kid-name{font-size:20pt;line-height:1.15;font-weight:bold;color:#7a1f2e;margin-bottom:1mm}.kid-name span{font-size:11pt;font-weight:normal;color:#444}.family p{font-size:12pt;margin:1mm 0}.sheet-content footer{font-size:9pt;color:#555;border-top:.2mm solid #bbb;padding-top:2mm;margin-top:2mm}.overflow-warning{margin:12px;padding:12px;background:#f3d8d8;color:#5b1717;border-radius:8px}.overflow-warning button{margin-left:8px}@page{size:A4;margin:0}@media print{.actions,.overflow-warning{display:none!important}.session-sheet{margin:0}.trim-area{border:0}.session-sheet:last-child{page-break-after:auto;break-after:auto}}'+
  '</style></head><body><div class="actions"><button onclick="window.print()">Print '+(onlyIndex===null?"whole day":"session")+'</button><button class="secondary" onclick="window.close()">Close</button></div>'+pages+'<script>window.addEventListener("load",()=>{Promise.all([...document.images].map(img=>img.complete?Promise.resolve():new Promise(resolve=>{img.onload=img.onerror=resolve;}))).then(()=>setTimeout(()=>{window.focus();window.print();},250));});</script></body></html>';
  const preview=window.open("","_blank");
  if(!preview){alert("Your browser blocked the print preview. Allow pop-ups for the Santa admin page and try again.");return}
  preview.document.open();preview.document.write(html);preview.document.close();
}

$("#session-pack-date")?.addEventListener("change",renderSessionPackList);
$("#session-pack-refresh")?.addEventListener("click",renderSessionPackList);
$("#session-pack-print-day")?.addEventListener("click",()=>printSessionPack($("#session-pack-date")?.value));

if($("#session-pack-date")){$("#session-pack-date").value=dateKey(new Date());renderSessionPackList();}
