import { createHash, createHmac, randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const origin="https://politica007.com.br";
const api="https://api.yoapy.com";
const match=/^fiscal-\d{7}-\d{4}$/;
const safeId=/^[0-9a-z][0-9a-z-]{5,119}$/i;
const normalize=s=>String(s??"").normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]/g,"");
export const publicationSchema=`
CREATE TABLE IF NOT EXISTS fiscal_social_delivery(
  slug TEXT NOT NULL, platform TEXT NOT NULL, connection_id TEXT NOT NULL,
  state TEXT NOT NULL, post_id TEXT, changed_at TEXT NOT NULL,
  PRIMARY KEY(slug,platform)
);
`;
export function credentials(env=process.env){
  const key=env.FISCAL_SOCIAL_YOAPY_KEY_ID, secret=env.FISCAL_SOCIAL_YOAPY_SECRET_HEX;
  const fb=env.FISCAL_SOCIAL_FACEBOOK_ID, ig=env.FISCAL_SOCIAL_INSTAGRAM_ID;
  if(!key||!secret||!fb||!ig||!safeId.test(fb)||!safeId.test(ig)||fb===ig||!/^(?:[0-9a-f]{2}){16,128}$/i.test(secret))return null;
  return {key,secret,targets:[{platform:"facebook",id:fb,name:"politica007"},{platform:"instagram",id:ig,name:"politica007combr"}]};
}
export function sign({key,secret},method,p,body="",ts=String(Math.floor(Date.now()/1000)),nonce=randomBytes(12).toString("hex")){
  const digest=createHash("sha256").update(body).digest("hex");
  const signature=createHmac("sha256",Buffer.from(secret,"hex")).update([method,p,ts,nonce,digest].join("\n")).digest("base64");
  return {"X-Key-Id":key,"X-Timestamp":ts,"X-Nonce":nonce,"X-Signature":signature};
}
export function validateTargets(config,data){
  const rows=data?.connections;
  // Never run a general-purpose Yoapy credential with other connected profiles.
  return Array.isArray(rows)&&rows.length===config.targets.length&&config.targets.every(target=>
    rows.filter(c=>c.id===target.id&&c.platform===target.platform&&normalize(c.account_name)===target.name).length===1);
}
async function request(config,method,p,body,idempotency){
  const serialized=body?JSON.stringify(body):"";
  const response=await fetch(api+p,{method,body:body?serialized:undefined,redirect:"error",signal:AbortSignal.timeout(22000),
    headers:{Accept:"application/json",...(body?{"Content-Type":"application/json"}:{}),...sign(config,method,p,serialized),...(idempotency?{"Idempotency-Key":idempotency}:{})}});
  if(!response.ok)throw new Error("Yoapy HTTP "+response.status);
  return response.json();
}
export function payloadFor(row,target){
  if(!match.test(row.slug)||!/^\d{4}-\d{2}-\d{2}$/.test(row.day))return null;
  const a=JSON.parse(row.payload);
  if(a.slug!==row.slug||a.fiscalStatus==="updated"||!a.title||!a.summary||a.title.length>200||a.summary.length>800||!Array.isArray(a.sources)||a.sources.length!==2)return null;
  if(!a.sources.every(x=>typeof x.url==="string"&&/^https:\/\/apidatalake\.tesouro\.gov\.br\/ords\/siconfi\/tt\/(?:rreo|dca)\?/.test(x.url)))return null;
  const articlePath="/news/"+row.day+"/"+row.slug;
  const articleUrl=origin+articlePath;
  const imageUrl=origin+"/api/share?"+new URLSearchParams({path:articlePath});
  return {text:a.title+"\n\n"+a.summary+" A divergência entre declarações não comprova irregularidade. Confira as fontes: "+articleUrl,
    article_url:articleUrl,media_urls:[imageUrl],account_ids:[target.id],source_app:"business",post_type:"image",
    allow_partial:false,share_to_story:false,story_option:"feed"};
}
export function recordClaim(db,slug,target,now){
  return db.prepare("INSERT OR IGNORE INTO fiscal_social_delivery VALUES(?,?,?,'attempted',NULL,?)").run(slug,target.platform,target.id,now).changes===1;
}
function providerStatus(post,connection){
  if(!post||!Array.isArray(post.connection_ids)||post.connection_ids.length!==1||post.connection_ids[0]!==connection)return null;
  if(post.status==="published")return "published";
  if(["error","failed","canceled","cancelled","deleted"].includes(post.status))return "failed";
  return "queued";
}
async function checkPublic(payload){
  const validate=async(url,filter)=>{
    const response=await fetch(url,{method:"HEAD",redirect:"error",signal:AbortSignal.timeout(12000)});
    return response.ok&&filter(response.headers.get("content-type")??"");
  };
  return await validate(payload.article_url,t=>t.includes("text/html"))&&await validate(payload.media_urls[0],t=>t.startsWith("image/png"));
}
export async function distribute(db,config,{call=(method,p,b,k)=>request(config,method,p,b,k),verify=checkPublic,now=()=>new Date().toISOString(),log=console}={}){
  db.exec(publicationSchema);
  if(!validateTargets(config,await call("GET","/connections")))throw new Error("a chave não é exclusiva dos dois perfis esperados");
  const change=db.prepare("UPDATE fiscal_social_delivery SET state=?,post_id=?,changed_at=? WHERE slug=? AND platform=?");
  const pending=db.prepare("SELECT * FROM fiscal_social_delivery WHERE state IN ('queued','attempted') ORDER BY changed_at LIMIT 16").all();
  let recent;
  for(const row of pending){
    try{
      let post;
      if(safeId.test(row.post_id??"")){
        const result=await call("GET","/posts/"+row.post_id);
        post=result.post??result;
      }else{
        recent??=(await call("GET","/posts")).posts??[];
        const candidates=recent.filter(p=>p.article_url?.endsWith("/"+row.slug)&&p.connection_ids?.length===1&&p.connection_ids[0]===row.connection_id);
        if(candidates.length!==1)continue; // unconfirmed POST is never sent again
        post=candidates[0];
      }
      if(!safeId.test(post.id??""))continue;
      const state=providerStatus(post,row.connection_id);
      if(state)change.run(state,post.id,now(),row.slug,row.platform);
    }catch { log.warn("[fiscal-social] consulta pendente",row.slug,row.platform); }
  }

  // Give each destination its own receipt; failure in one never resends the other.
  const next=db.prepare(`SELECT n.slug,n.day,n.payload FROM fiscal_news n
    WHERE coalesce(json_extract(n.payload,'$.fiscalStatus'),'')<>'updated'
    AND NOT EXISTS(SELECT 1 FROM fiscal_social_delivery p WHERE p.slug=n.slug AND p.platform=?)
    ORDER BY n.published_at,n.slug LIMIT 2`);
  for(const target of config.targets)for(const row of next.all(target.platform)){
    const payload=payloadFor(row,target);
    if(!payload||!await verify(payload))continue;
    if(!recordClaim(db,row.slug,target,now()))continue;
    try{
      const result=await call("POST","/posts",payload,row.slug+"-"+target.platform);
      const post=result.post;
      if(result.success===false||!safeId.test(post?.id??""))throw new Error("resposta sem recibo");
      const state=providerStatus(post,target.id);
      if(!state)throw new Error("recibo não confirma o destino");
      change.run(state,post.id,now(),row.slug,target.platform);
      log.info("[fiscal-social]",row.slug,target.platform,state,post.id);
    }catch { log.warn("[fiscal-social] envio a conciliar; sem reenvio",row.slug,target.platform); }
  }
}
async function run(){
  const config=credentials();
  if(!config)throw new Error("credencial e destinos dedicados não configurados");
  if(process.argv.includes("--check")){
    if(!validateTargets(config,await request(config,"GET","/connections")))throw new Error("escopo incompatível com o Política007");
    console.log("[fiscal-social] credencial e dois destinos verificados; zero alterações");
    return;
  }
  const {default:Database}=await import("better-sqlite3");
  const filename=process.env.POLITICA_PLATFORM_DB_PATH||path.join(path.dirname(process.env.ELOSYS_DB_PATH||path.resolve(web,"../elosys.db")),"politica-platform.db");
  const db=new Database(filename,{fileMustExist:true});
  try{db.pragma("busy_timeout=1500");await distribute(db,config);}finally{db.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  run().catch(e=>{console.warn("[fiscal-social]",e.message);process.exitCode=1;});
}
