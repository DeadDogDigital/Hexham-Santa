const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
const url="https://atqhqizzfnsokulmupmy.supabase.co";
const clean=v=>String(v??"").trim();
// Errors that should become a structured JSON response instead of an unhandled 502.
class ServiceError extends Error{constructor(message,status,code){super(message);this.status=status;this.code=code}}
async function db(path,options={}){
  const key=Netlify.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!key)throw new ServiceError("The booking update service is temporarily unavailable. Please try again later or contact the Hexham Christmas team.",503,"not_configured");
  let res;
  try{res=await fetch(url+"/rest/v1/"+path,{...options,headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",Prefer:"return=representation",...(options.headers||{})}})}
  catch(e){console.error("santa-update: database request error",String(e?.message||e));throw new ServiceError("We couldn't reach the booking system. Please try again shortly.",502,"database_unreachable")}
  const text=await res.text();let data;try{data=text?JSON.parse(text):null}catch{data=text}
  if(!res.ok){
    console.error("santa-update: database request failed",res.status,typeof data==="string"?data.slice(0,300):(data?.code||"")+" "+(data?.message||""));
    throw new ServiceError("We couldn't reach the booking system. Please try again shortly.",502,"database_error");
  }
  return data;
}
// Parents enter the Ticket Tailor order number shown on their confirmation (e.g. 84541861 or #84541861).
// Ticket Tailor stores order ids as "or_<digits>", so canonicalise to that form before lookup.
// Anything else (ticket codes such as "2g1k99d", free text) is rejected without querying the database.
export function normalizeReference(value){
  let ref=clean(value);
  if(ref.startsWith("#"))ref=ref.slice(1).trim();
  if(/^\d{1,20}$/.test(ref))return "or_"+ref;
  const m=/^or_(\d{1,20})$/i.exec(ref);
  return m?"or_"+m[1]:null;
}
function tooLate(start){return !start||new Date(start).getTime()<=Date.now()+36*60*60*1000}
async function findBooking(email,reference){
  const rows=await db("santa_bookings?select=id,ticket_tailor_order_id,parent_email,visit_starts_at,status&ticket_tailor_order_id=eq."+encodeURIComponent(reference)+"&limit=1");
  if(!Array.isArray(rows)||!rows.length||clean(rows[0].parent_email).toLowerCase()!==clean(email).toLowerCase())return null;
  return rows[0];
}
async function handle(req){
  if(req.method!=="POST")return json({error:"Method not allowed"},405);
  let body;try{body=await req.json()}catch{return json({error:"Invalid request"},400)}
  if(!body||typeof body!=="object")return json({error:"Invalid request"},400);
  const email=clean(body.email),rawReference=clean(body.reference);
  if(!email||!rawReference)return json({error:"Please provide your booking email and order number."},400);
  const reference=normalizeReference(rawReference);
  if(!reference)return json({error:"That doesn't look like a Ticket Tailor order number. Please enter the order number from your confirmation email (digits only, e.g. 84541861), not an individual ticket code."},400);
  const booking=await findBooking(email,reference);
  if(!booking)return json({error:"We couldn't find a booking matching those details."},404);
  if(String(booking.status||"").toLowerCase()==="cancelled")return json({error:"This booking has been cancelled."},400);
  if(body.action==="lookup"){
    const children=await db("santa_children?select=id,preferred_name,age,interests,santa_notes&attendee_type=eq.child&booking_id=eq."+encodeURIComponent(booking.id)+"&order=created_at.asc");
    return json({locked:tooLate(booking.visit_starts_at),booking:{visit_starts_at:booking.visit_starts_at,children}});
  }
  if(body.action==="update"){
    if(tooLate(booking.visit_starts_at))return json({error:"Updates are closed because your visit is within 36 hours."},403);
    if(!Array.isArray(body.updates)||body.updates.length>20)return json({error:"Invalid update request."},400);
    const children=(await db("santa_children?select=id&attendee_type=eq.child&booking_id=eq."+encodeURIComponent(booking.id)))||[];
    const allowed=new Set(children.map(c=>c.id));
    for(const item of body.updates){
      if(!allowed.has(item.id))return json({error:"Invalid child selection."},400);
      const interests=clean(item.interests),notes=clean(item.santa_notes);
      if(interests.length>1000||notes.length>1000)return json({error:"One of the fields is too long."},400);
      await db("santa_children?id=eq."+encodeURIComponent(item.id)+"&attendee_type=eq.child&booking_id=eq."+encodeURIComponent(booking.id),{method:"PATCH",body:JSON.stringify({interests:interests||null,santa_notes:notes||null,updated_at:new Date().toISOString()})});
    }
    return json({ok:true});
  }
  return json({error:"Invalid action."},400);
}
export default async req=>{
  try{return await handle(req)}
  catch(e){
    if(e instanceof ServiceError){
      if(e.code==="not_configured")console.error("santa-update: SUPABASE_SERVICE_ROLE_KEY is not available in this deploy context");
      return json({error:e.message,code:e.code},e.status);
    }
    console.error("santa-update: unexpected error",e);
    return json({error:"Something went wrong while checking your booking. Please try again or contact the Hexham Christmas team.",code:"internal_error"},500);
  }
};
export const config={path:"/api/santa-update"};