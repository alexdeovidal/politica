import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { articleFor, schema } from "./fiscal-news.mjs";
import { credentials, sign, validateTargets, distribute } from "./fiscal-social.mjs";

const config=credentials({FISCAL_SOCIAL_YOAPY_KEY_ID:"key-only-for-fixture",
  FISCAL_SOCIAL_YOAPY_SECRET_HEX:"ab".repeat(32),FISCAL_SOCIAL_FACEBOOK_ID:"test-fb",FISCAL_SOCIAL_INSTAGRAM_ID:"test-ig"});
const good={connections:[{id:"test-fb",platform:"facebook",account_name:"Política 007"},{id:"test-ig",platform:"instagram",account_name:"@politica007combr"}]};
const log={warn(){},info(){}};
function example(){
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const a=articleFor({code:"3522802",name:"Itaporanga",uf:"SP",href:"/contas-do-municipio/sp/itaporanga"},2025,
    [{area:"Saúde",rreo:31544996748,dca:2628749729}], "2026-12-07T10:46:17.000Z","2026-12-07T10:46:17.000Z");
  db.prepare("INSERT INTO fiscal_news VALUES(?,?,?,?)").run(a.slug,a.day,a.publishedAt,JSON.stringify(a));
  return db;
}
test("HMAC assina método, caminho e corpo; não libera credencial ampla",()=>{
  assert.equal(validateTargets(config,good),true);
  assert.equal(validateTargets(config,{connections:[...good.connections,{id:"other",platform:"facebook",account_name:"Outro cliente"}]}),false);
  assert.equal(validateTargets(config,{connections:[good.connections[0],{...good.connections[1],account_name:"perfil diferente"}]}),false);
  const a=sign(config,"POST","/posts","{}","1796639904","01ab");
  assert.equal(a["X-Signature"],sign(config,"POST","/posts","{}","1796639904","01ab")["X-Signature"]);
  assert.notEqual(a["X-Signature"],sign(config,"POST","/posts","[]","1796639904","01ab")["X-Signature"]);
});
test("cada rede publica uma vez, com fonte e arte do domínio autorizado",async()=>{
  const db=example(), posts=[];
  const call=async(method,p,b,k)=>{
    if(p==="/connections")return good;
    if(method!=="POST")throw Error("rota inesperada");
    assert.match(b.article_url,/^https:\/\/politica007\.com\.br\/news\//);
    assert.match(b.media_urls[0],/^https:\/\/politica007\.com\.br\/api\/share/);
    assert.equal(b.share_to_story,false);
    assert.equal(b.allow_partial,false);
    assert.match(b.text,/não comprova irregularidade/);
    posts.push(k);
    return {success:true,post:{id:"post-"+b.account_ids[0],status:"published",connection_ids:b.account_ids}};
  };
  await distribute(db,config,{call,verify:async()=>true,log});
  await distribute(db,config,{call,verify:async()=>true,log});
  assert.deepEqual(posts,["fiscal-3522802-2025-facebook","fiscal-3522802-2025-instagram"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM fiscal_social_delivery WHERE state='published'").get().n,2);
  db.close();
});
test("timeout não repete postagem e histórico confirma apenas o destino correto",async()=>{
  const db=example();let posts=0, known=false;
  const call=async(method,p,b)=>{
    if(p==="/connections")return good;
    if(method==="GET")return {posts:known?[{id:"found-fb",article_url:"https://politica007.com.br/news/2026-12-07/fiscal-3522802-2025",connection_ids:["test-fb"],status:"published"}]:[]};
    posts++;
    if(b.account_ids[0]==="test-fb")throw Error("timeout");
    return {success:true,post:{id:"post-test-ig",status:"published",connection_ids:["test-ig"]}};
  };
  for(let i=0;i<3;i++){
    if(i===2)known=true;
    await distribute(db,config,{call,verify:async()=>true,log});
  }
  assert.equal(posts,2);
  assert.equal(db.prepare("SELECT post_id FROM fiscal_social_delivery WHERE platform='facebook'").get().post_id,"found-fb");
  db.close();
});
test("não envia se arte/artigo não responder ou se a chave inclui outro perfil",async()=>{
  const db=example();let posts=0;
  const call=async(method)=>{if(method==="POST")posts++;return good;};
  await distribute(db,config,{call,verify:async()=>false,log});
  await assert.rejects(()=>distribute(db,config,{call:async()=>({connections:[...good.connections,{id:"third"}]}),verify:async()=>true,log}));
  assert.equal(posts,0);
  db.close();
});
