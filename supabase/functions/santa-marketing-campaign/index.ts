import { createClient } from "npm:@supabase/supabase-js@2";
const corsHeaders={"Access-Control-Allow-Origin":"https://hexhamsanta.co.uk","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Max-Age":"86400"};
const json=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{"Content-Type":"application/json",...corsHeaders}});
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const emailOk=(s:string)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const site="https://hexhamsanta.co.uk";
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:corsHeaders});
 try{
  const url=new URL(req.url);
  const serviceUrl=Deno.env.get("SUPABASE_URL")!,serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin=createClient(serviceUrl,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  // Public, token-based unsubscribe. This branch intentionally runs before admin authentication.
  const unsubscribe=url.searchParams.get("unsubscribe");
  if(req.method==="GET"&&unsubscribe){
   const {data:row,error}=await admin.from("santa_marketing_unsubscribe_tokens").select("email").eq("token",unsubscribe).maybeSingle();
   if(error||!row)return new Response("<h1>Link not recognised</h1><p>Please contact Santa in Hexham if you need help.</p>",{status:404,headers:{"Content-Type":"text/html; charset=utf-8"}});
   const {error:saveError}=await admin.from("santa_marketing_unsubscribes").upsert({email:row.email,token:unsubscribe,unsubscribed_at:new Date().toISOString()},{onConflict:"email"});
   if(saveError)throw saveError;
   return new Response("<main style='font:18px Arial;max-width:560px;margin:60px auto;padding:20px'><h1>You’re unsubscribed</h1><p>You won’t receive further Santa’s Treats offer emails at this address.</p></main>",{headers:{"Content-Type":"text/html; charset=utf-8"}});
  }
  if(req.method!=="POST")return json({error:"POST required"},405);
  const auth=req.headers.get("Authorization");if(!auth?.startsWith("Bearer "))return json({error:"Sign-in required"},401);
  const anon=Deno.env.get("SUPABASE_ANON_KEY")||JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")||"{}").default;
  const userClient=createClient(serviceUrl,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:u,error:ue}=await userClient.auth.getUser(auth.slice(7));if(ue||!u.user)return json({error:"Session expired"},401);
  const {data:adm}=await admin.from("santa_admins").select("user_id").eq("user_id",u.user.id).maybeSingle();if(!adm)return json({error:"Not authorised"},403);
  const body=await req.json(),action=String(body.action||"");
  if(action==="list"){
   const {data,error}=await admin.from("santa_marketing_campaigns").select("id,name,subject,status,created_at,offer_id,offer_business_name,offer_title,body_html").order("created_at",{ascending:false});if(error)throw error;
   const campaigns=await Promise.all((data||[]).map(async c=>{const {data:r}=await admin.from("santa_marketing_campaign_recipients").select("status").eq("campaign_id",c.id);const stats={awaiting_approval:0,queued:0,sent:0,failed:0,skipped:0,sending:0};(r||[]).forEach(x=>{if(x.status in stats)stats[x.status as keyof typeof stats]++});return {...c,stats}}));
   return json({campaigns});
  }
  if(action==="create_offer_campaign"){
   const o=body.offer||{},offerId=String(o.id||""),business=String(o.business_name||"").trim(),title=String(o.title||"").trim();
   if(!offerId||!business||!title)return json({error:"Choose a valid live offer first."},400);
   const name=business+" · "+title,subject="A little treat from Santa for your family 🎅";
   const {data,error}=await admin.from("santa_marketing_campaigns").insert({name,subject,preheader:"A local offer waiting in your personal Santa’s Treats booklet",body_html:"",offer_id:offerId,offer_business_name:business,offer_title:title,offer_description:String(o.description||""),offer_terms:String(o.terms||""),offer_external_url:String(o.external_url||""),offer_external_cta_label:String(o.external_cta_label||""),created_by:u.user.id}).select("id,name,subject,status,offer_id,offer_business_name,offer_title").single();
   if(error)throw error;return json({ok:true,campaign:data});
  }
  if(action==="save_campaign_message"){
   const id=String(body.campaign_id||"");if(!id)return json({error:"Campaign required."},400);
   const message=String(body.personal_message||"").trim().slice(0,1200);
   const {data:c,error:ce}=await admin.from("santa_marketing_campaigns").select("id,status").eq("id",id).maybeSingle();if(ce)throw ce;if(!c)return json({error:"Campaign not found."},404);
   if(!["draft","ready"].includes(c.status))return json({error:"This campaign can no longer be edited because it is sending, paused or completed."},409);
   const {count,error:re}=await admin.from("santa_marketing_campaign_recipients").select("id",{count:"exact",head:true}).eq("campaign_id",id).in("status",["sent","sending"]);if(re)throw re;if(count)return json({error:"This campaign already has emails sent or sending, so its message cannot be changed."},409);
   const {error}=await admin.from("santa_marketing_campaigns").update({body_html:message,updated_at:new Date().toISOString()}).eq("id",id);if(error)throw error;
   return json({ok:true});
  }
  if(action==="build_audience"){
   const id=String(body.campaign_id||"");if(!id)return json({error:"Campaign required."},400);
   const {data:history,error:he}=await admin.from("santa_email_send_log").select("recipient_email").eq("email_type","post_visit").eq("status","sent");if(he)throw he;
   const emails=[...new Set((history||[]).map(x=>String(x.recipient_email||"").trim().toLowerCase()).filter(emailOk))];
   const {data:unsub,error:ue2}=await admin.from("santa_marketing_unsubscribes").select("email").in("email",emails.length?emails:["__none__"]);if(ue2)throw ue2;
   const excluded=new Set((unsub||[]).map(x=>String(x.email).toLowerCase()));
   const eligible=emails.filter(e=>!excluded.has(e));
   const bookings:any[]=[];for(let offset=0;offset<5000;offset+=1000){const {data:part,error:be}=await admin.from("santa_bookings").select("id,parent_email,parent_first_name,parent_last_name,treat_booklet_id,status").eq("status","confirmed").not("treat_booklet_id","is",null).range(offset,offset+999);if(be)throw be;bookings.push(...(part||[]));if(!part||part.length<1000)break;}
   const byEmail=new Map<string,any[]>();bookings.forEach(b=>{const k=String(b.parent_email||"").trim().toLowerCase();if(k)byEmail.set(k,[...(byEmail.get(k)||[]),b]);});
   let added=0,unmatched=0,already=0;for(const email of eligible){const b=(byEmail.get(email)||[]).find(x=>x.treat_booklet_id);if(!b){unmatched++;continue;}
    const {data:existing,error:checkError}=await admin.from("santa_marketing_campaign_recipients").select("id").eq("campaign_id",id).eq("recipient_email",email).maybeSingle();if(checkError)throw checkError;if(existing){already++;continue;}
    const {error}=await admin.from("santa_marketing_campaign_recipients").insert({campaign_id:id,booking_id:b.id,recipient_email:email,recipient_name:[b.parent_first_name,b.parent_last_name].filter(Boolean).join(" "),booklet_token:b.treat_booklet_id,status:"awaiting_approval"});if(error){if(error.code==="23505"){already++;continue;}throw error;}added++;
   }
   return json({ok:true,added,already,unmatched,excluded:emails.length-eligible.length});
  }
  if(action==="get_recipients"){
   const id=String(body.campaign_id||"");if(!id)return json({error:"Campaign required."},400);
   const {data,error}=await admin.from("santa_marketing_campaign_recipients").select("id,recipient_email,recipient_name,status,error_message,sent_at,created_at").eq("campaign_id",id).order("created_at");if(error)throw error;return json({recipients:data||[]});
  }
  if(action==="approve"){
   const id=String(body.recipient_id||"");if(!id)return json({error:"Customer required."},400);
   const {data:r,error:re}=await admin.from("santa_marketing_campaign_recipients").select("status").eq("id",id).single();if(re)throw re;
   if(["sent","sending"].includes(r.status))return json({error:"This email has already been sent or is being sent."},409);
   const status=body.approved===true?"queued":"awaiting_approval";
   const {data:updated,error}=await admin.from("santa_marketing_campaign_recipients").update({status,error_message:null}).eq("id",id).select("campaign_id").single();if(error)throw error;
   if(status==="queued")await admin.from("santa_marketing_campaigns").update({status:"draft",updated_at:new Date().toISOString()}).eq("id",updated.campaign_id).eq("status","completed");
   return json({ok:true,status});
  }
  if(action==="delete_campaign"){
   const id=String(body.campaign_id||"");if(!id)return json({error:"Campaign required."},400);
   const {data:c,error:ce}=await admin.from("santa_marketing_campaigns").select("id,name,status").eq("id",id).maybeSingle();if(ce)throw ce;if(!c)return json({error:"Campaign not found."},404);
   if(c.status==="sending"||c.status==="completed")return json({error:"This campaign cannot be deleted because it is sending or has completed."},409);
   const {data:locked,error:lockError}=await admin.from("santa_marketing_campaigns").update({status:"paused",updated_at:new Date().toISOString()}).eq("id",id).in("status",["draft","ready","paused"]).select("id").maybeSingle();if(lockError)throw lockError;if(!locked)return json({error:"The campaign changed while deletion was being requested. Refresh the list and try again."},409);
   const {data:recipients,error:recipientError}=await admin.from("santa_marketing_campaign_recipients").select("*").eq("campaign_id",id);if(recipientError){if(c.status!=="paused")await admin.from("santa_marketing_campaigns").update({status:c.status}).eq("id",id).eq("status","paused");throw recipientError;}
   const blocked=(recipients||[]).filter(r=>!["awaiting_approval","queued"].includes(r.status));
   if(blocked.length){if(c.status!=="paused")await admin.from("santa_marketing_campaigns").update({status:c.status,updated_at:new Date().toISOString()}).eq("id",id).eq("status","paused");return json({error:"This campaign contains emails that have been sent, are sending, failed or were skipped. It has been kept."},409);}
   const {error:deleteRecipientsError}=await admin.from("santa_marketing_campaign_recipients").delete().eq("campaign_id",id);if(deleteRecipientsError){if(c.status!=="paused")await admin.from("santa_marketing_campaigns").update({status:c.status,updated_at:new Date().toISOString()}).eq("id",id).eq("status","paused");throw deleteRecipientsError;}
   const {data:deleted,error:deleteCampaignError}=await admin.from("santa_marketing_campaigns").delete().eq("id",id).select("id").maybeSingle();
   if(deleteCampaignError||!deleted){
    if(recipients?.length){const {error:restoreError}=await admin.from("santa_marketing_campaign_recipients").insert(recipients);if(restoreError)console.error("Campaign recipient restore failed",restoreError);}
    if(c.status!=="paused")await admin.from("santa_marketing_campaigns").update({status:c.status,updated_at:new Date().toISOString()}).eq("id",id).eq("status","paused");
    if(deleteCampaignError)throw deleteCampaignError;
    return json({error:"Campaign was not deleted. Its customer list has been restored."},409);
   }
   return json({ok:true,deleted:id,recipients_deleted:recipients?.length||0});
  }
  if(action==="send_batch"){
   if(body.confirm!==true)return json({error:"Explicit confirmation required."},400);
   const id=String(body.campaign_id||"");const {data:c,error:ce}=await admin.from("santa_marketing_campaigns").select("*").eq("id",id).single();if(ce)throw ce;
   if(c.status==="paused"||c.status==="completed")return json({error:"Campaign is paused or completed."},409);
   const {data:sendLock,error:sendLockError}=await admin.from("santa_marketing_campaigns").update({status:"sending",updated_at:new Date().toISOString()}).eq("id",id).in("status",["draft","ready"]).select("id").maybeSingle();if(sendLockError)throw sendLockError;if(!sendLock)return json({error:"Campaign is paused, completed or already sending."},409);
   const sendCampaignId=id;
   try{
   if(!c.offer_title||!c.offer_business_name)return json({error:"This campaign has no selected offer."},400);
   const key=Deno.env.get("RESEND_API_KEY");if(!key)return json({error:"Email delivery is not configured."},503);
   const {data:rows,error:re}=await admin.from("santa_marketing_campaign_recipients").select("*").eq("campaign_id",id).eq("status","queued").order("created_at").limit(25);if(re)throw re;
   let sent=0,failed=0;
   for(const r of rows||[]){
    const {data:claim,error:claimErr}=await admin.from("santa_marketing_campaign_recipients").update({status:"sending"}).eq("id",r.id).eq("status","queued").select("id").maybeSingle();if(claimErr||!claim)continue;
    try{
     const email=String(r.recipient_email).toLowerCase();
     const {data:unsub,error:unsubErr}=await admin.from("santa_marketing_unsubscribes").select("email").eq("email",email).maybeSingle();if(unsubErr)throw unsubErr;if(unsub){await admin.from("santa_marketing_campaign_recipients").update({status:"skipped",error_message:"Customer unsubscribed."}).eq("id",r.id);continue;}
     const {data:tokenRow,error:tokenErr}=await admin.from("santa_marketing_unsubscribe_tokens").upsert({email,token:crypto.randomUUID()},{onConflict:"email"}).select("token").single();if(tokenErr)throw tokenErr;
     const booklet="https://booklets.hexhamsanta.co.uk/treats/"+encodeURIComponent(r.booklet_token);
     const unsubscribeUrl="https://atqhqizzfnsokulmupmy.supabase.co/functions/v1/santa-marketing-campaign?unsubscribe="+encodeURIComponent(tokenRow.token);
     const first=esc(String(r.recipient_name||"there").trim().split(/\s+/)[0]);
     const offerLink=c.offer_external_url?'<p><a href="'+esc(c.offer_external_url)+'" style="display:inline-block;background:#7a1f2e;color:white;padding:12px 18px;border-radius:24px;text-decoration:none">'+esc(c.offer_external_cta_label||"Find out more")+'</a></p>':"";
     const html='<div style="max-width:620px;margin:24px auto;background:#fffdf7;color:#30291f;font:16px/1.65 Arial,sans-serif;border:1px solid #e6dcc8;border-radius:14px;overflow:hidden"><div style="background:#142820;color:#fff8e9;padding:24px 28px"><div style="font-size:11px;letter-spacing:3px;color:#d8bd75">HEXHAM CHRISTMAS</div><h1 style="font:normal 27px Georgia,serif">A little treat from Santa</h1></div><div style="padding:26px 28px"><p>Hello '+first+',</p><p>We hope you and your family enjoyed your visit to Santa. There’s another little treat waiting for you in your personal Santa’s Treats booklet.</p><div style="background:#f8f2e6;border-left:4px solid #c49a2a;padding:16px"><p style="margin:0;color:#786f61">'+esc(c.offer_business_name)+'</p><h2 style="margin:5px 0">'+esc(c.offer_title)+'</h2><p>'+esc(c.offer_description||"")+'</p>'+(c.offer_terms?'<p style="font-size:13px">'+esc(c.offer_terms)+'</p>':"")+'</div><p>Open your booklet to check this offer and see the other treats waiting for your family.</p><p><a href="'+booklet+'" style="display:inline-block;background:#7a1f2e;color:white;padding:12px 18px;border-radius:24px;text-decoration:none">Open your personal Santa’s Treats booklet</a></p>'+offerLink+'<p style="font-size:12px;color:#666">You are receiving this because you received a Santa visit follow-up email. <a href="'+unsubscribeUrl+'">Unsubscribe from Santa’s Treats offer emails</a>.</p></div></div>';
     const resp=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json","Idempotency-Key":"hexham-offer-"+id+"-"+r.id},body:JSON.stringify({from:"Santa in Hexham <santa@updates.hexhamsanta.co.uk>",to:[r.recipient_email],reply_to:"hexhamchristmas@gmail.com",subject:c.subject,html,text:"Hello "+(r.recipient_name||"there")+",\n\n"+(personalMessage?personalMessage+"\n\n":"")+c.offer_business_name+": "+c.offer_title+"\n"+(c.offer_description||"")+"\n\nYour personal booklet: "+booklet+"\n\nUnsubscribe: "+unsubscribeUrl,headers:{"List-Unsubscribe":"<"+unsubscribeUrl+">","List-Unsubscribe-Post":"List-Unsubscribe=One-Click"}})});
     const result=await resp.json().catch(()=>({}));if(!resp.ok||!result.id)throw new Error(String(result.message||"Resend rejected message"));
     await admin.from("santa_marketing_campaign_recipients").update({status:"sent",provider_message_id:result.id,sent_at:new Date().toISOString(),error_message:null}).eq("id",r.id);sent++;
    }catch(e){await admin.from("santa_marketing_campaign_recipients").update({status:"failed",error_message:String(e).slice(0,500)}).eq("id",r.id);failed++;}
   }
   const {data:remainingRows,error:remainingErr}=await admin.from("santa_marketing_campaign_recipients").select("status").eq("campaign_id",id).in("status",["queued","awaiting_approval","sending"]);
   if(remainingErr)throw remainingErr;
   const remaining=(remainingRows||[]).filter(x=>x.status==="queued").length;
   const pendingApproval=(remainingRows||[]).filter(x=>x.status==="awaiting_approval").length;
   const inProgress=(remainingRows||[]).filter(x=>x.status==="sending").length;
   if(!remaining&&!pendingApproval&&!inProgress)await admin.from("santa_marketing_campaigns").update({status:"completed",updated_at:new Date().toISOString()}).eq("id",id);
   else await admin.from("santa_marketing_campaigns").update({status:"draft",updated_at:new Date().toISOString()}).eq("id",id);
   return json({ok:true,sent,failed,remaining,pendingApproval,inProgress});
   }catch(sendError){await admin.from("santa_marketing_campaigns").update({status:"draft",updated_at:new Date().toISOString()}).eq("id",sendCampaignId).eq("status","sending");throw sendError;}
  }
  return json({error:"Unknown action"},400);
 }catch(e){console.error("santa-marketing-campaign",e);return json({error:"Campaign request could not be completed."},500);}
});