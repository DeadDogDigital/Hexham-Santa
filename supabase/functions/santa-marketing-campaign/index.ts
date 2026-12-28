import { createClient } from "npm:@supabase/supabase-js@2";
const json=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{"Content-Type":"application/json"}});
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const emailOk=(s:string)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return json({error:"POST required"},405);
 try{
  const auth=req.headers.get("Authorization");if(!auth?.startsWith("Bearer "))return json({error:"Sign-in required"},401);
  const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")||JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")||"{}").default,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:u,error:ue}=await userClient.auth.getUser(auth.slice(7));if(ue||!u.user)return json({error:"Session expired"},401);
  const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:adm}=await admin.from("santa_admins").select("user_id").eq("user_id",u.user.id).maybeSingle();if(!adm)return json({error:"Not authorised"},403);
  const body=await req.json(),action=String(body.action||"");
  if(action==="list"){
   const {data,error}=await admin.from("santa_marketing_campaigns").select("id,name,subject,status,created_at,updated_at").order("created_at",{ascending:false});if(error)throw error;
   const campaigns=await Promise.all((data||[]).map(async c=>{const {data:r}=await admin.from("santa_marketing_campaign_recipients").select("status").eq("campaign_id",c.id);const stats={queued:0,sent:0,failed:0,skipped:0,sending:0};(r||[]).forEach(x=>stats[x.status as keyof typeof stats]++);return {...c,stats}}));
   return json({campaigns});
  }
  if(action==="import_contacts"){
   const emails=[...new Set((Array.isArray(body.emails)?body.emails:[]).map((x:any)=>String(x).trim().toLowerCase()).filter(emailOk))];if(!emails.length)return json({error:"No valid email addresses found."},400);
   for(let i=0;i<emails.length;i+=100){const {error}=await admin.from("santa_marketing_contacts").upsert(emails.slice(i,i+100).map(email=>({email,consent_source:"ticket_tailor_marketing_consent_export"})),{onConflict:"email",ignoreDuplicates:true});if(error)throw error;}
   return json({ok:true,imported:emails.length});
  }
  if(action==="create"){
   const name=String(body.name||"").trim(),subject=String(body.subject||"").trim(),preheader=String(body.preheader||"").trim(),html=String(body.body_html||"").trim();
   if(!name||!subject||!html)return json({error:"Campaign name, subject and email content are required."},400);
   const {data,error}=await admin.from("santa_marketing_campaigns").insert({name,subject,preheader,body_html:html,created_by:u.user.id}).select("id,name,subject,status").single();if(error)throw error;
   return json({ok:true,campaign:data});
  }
  if(action==="build_audience"){
   const id=String(body.campaign_id||"");if(!id)return json({error:"Campaign required."},400);
   const {data:contacts,error:ce}=await admin.from("santa_marketing_contacts").select("email").is("suppressed_at",null);if(ce)throw ce;
   const emails=(contacts||[]).map(x=>x.email);
   let added=0,unmatched=0,ambiguous=0;
   for(let i=0;i<emails.length;i+=80){
    const part=emails.slice(i,i+80);
    const {data:bookings,error:be}=await admin.from("santa_bookings").select("id,parent_email,parent_first_name,parent_last_name,treat_booklet_id,status").in("parent_email",part).not("treat_booklet_id","is",null).eq("status","confirmed");if(be)throw be;
    const byEmail=new Map<string,any[]>();(bookings||[]).forEach(b=>{const k=String(b.parent_email||"").trim().toLowerCase();byEmail.set(k,[...(byEmail.get(k)||[]),b])});
    for(const email of part){const matches=byEmail.get(email)||[];if(!matches.length){unmatched++;continue;}if(matches.length>1){ambiguous++;continue;}const b=matches[0];const {error}=await admin.from("santa_marketing_campaign_recipients").upsert({campaign_id:id,booking_id:b.id,recipient_email:email,recipient_name:[b.parent_first_name,b.parent_last_name].filter(Boolean).join(" "),booklet_token:b.treat_booklet_id,status:"queued"},{onConflict:"campaign_id,booking_id",ignoreDuplicates:true});if(error)throw error;added++;}
   }
   const {data:count}=await admin.from("santa_marketing_campaign_recipients").select("id",{count:"exact",head:true}).eq("campaign_id",id);
   return json({ok:true,added,unmatched,ambiguous});
  }
  if(action==="pause"||action==="resume"){
   const id=String(body.campaign_id||"");const status=action==="pause"?"paused":"ready";const {error}=await admin.from("santa_marketing_campaigns").update({status,updated_at:new Date().toISOString()}).eq("id",id);if(error)throw error;return json({ok:true,status});
  }
  if(action==="send_batch"){
   if(body.confirm!==true)return json({error:"Explicit confirmation required."},400);
   const id=String(body.campaign_id||"");const {data:c,error:ce}=await admin.from("santa_marketing_campaigns").select("*").eq("id",id).single();if(ce)throw ce;if(c.status==="paused"||c.status==="completed")return json({error:"Campaign is paused or completed."},409);
   const key=Deno.env.get("RESEND_API_KEY");if(!key)return json({error:"Email delivery is not configured."},503);
   const {data:rows,error:re}=await admin.from("santa_marketing_campaign_recipients").select("*").eq("campaign_id",id).eq("status","queued").order("created_at").limit(25);if(re)throw re;
   let sent=0,failed=0;
   for(const r of rows||[]){
    const {data:claim,error:claimErr}=await admin.from("santa_marketing_campaign_recipients").update({status:"sending"}).eq("id",r.id).eq("status","queued").select("id").maybeSingle();if(claimErr||!claim)continue;
    const booklet="https://booklets.hexhamsanta.co.uk/treats/"+encodeURIComponent(r.booklet_token);
    const bodyHtml=String(c.body_html).replaceAll("{{first_name}}",esc(r.recipient_name.split(" ")[0]||"there")).replaceAll("{{booklet_url}}",booklet);
    const html='<div style="max-width:620px;margin:24px auto;background:#fffdf7;color:#30291f;font:16px/1.65 Arial,sans-serif;border:1px solid #e6dcc8;border-radius:14px;overflow:hidden"><div style="background:#142820;color:#fff8e9;padding:24px 28px"><div style="font-size:11px;letter-spacing:3px;color:#d8bd75">HEXHAM CHRISTMAS</div><h1 style="font:normal 27px Georgia,serif">A little extra Christmas magic</h1></div><div style="padding:26px 28px">'+bodyHtml+'<p><a href="'+booklet+'" style="display:inline-block;background:#7a1f2e;color:white;padding:12px 18px;border-radius:24px;text-decoration:none">Open your Santa’s Treats booklet</a></p><p style="font-size:12px;color:#666">You are receiving this because you opted in to updates when booking your Santa visit. To stop receiving these emails, reply with “unsubscribe”.</p></div></div>';
    try{
     const resp=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json","Idempotency-Key":"hexham-marketing-"+id+"-"+r.id},body:JSON.stringify({from:"Santa in Hexham <santa@updates.hexhamsanta.co.uk>",to:[r.recipient_email],reply_to:"hexhamchristmas@gmail.com",subject:c.subject,html,text:bodyHtml.replace(/<[^>]*>/g," ").replace(/\s+/g," ")+"\n\nYour booklet: "+booklet+"\n\nReply unsubscribe to stop receiving updates."})});
     const result=await resp.json().catch(()=>({}));if(!resp.ok||!result.id)throw new Error(String(result.message||"Resend rejected message"));
     await admin.from("santa_marketing_campaign_recipients").update({status:"sent",provider_message_id:result.id,sent_at:new Date().toISOString(),error_message:null}).eq("id",r.id);sent++;
    }catch(e){await admin.from("santa_marketing_campaign_recipients").update({status:"failed",error_message:String(e).slice(0,500)}).eq("id",r.id);failed++;}
   }
   const {count}=await admin.from("santa_marketing_campaign_recipients").select("id",{count:"exact",head:true}).eq("campaign_id",id).eq("status","queued");
   if(!count)await admin.from("santa_marketing_campaigns").update({status:"completed",updated_at:new Date().toISOString()}).eq("id",id);
   return json({ok:true,sent,failed,remaining:count||0});
  }
  return json({error:"Unknown action"},400);
 }catch(e){console.error("santa-marketing-campaign",e);return json({error:"Campaign request could not be completed."},500);}
});