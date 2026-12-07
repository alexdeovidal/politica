import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

const web=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const base="https://apidatalake.tesouro.gov.br/ords/siconfi/tt/";
const pilotCodes=["3522802","2111672"];
const areas=[["Saúde","10 - Saúde"],["Educação","12 - Educação"]];
const eligible=(r,d)=>Math.abs(r-d)>=100_000_000 && Math.abs(r-d)*5>=Math.max(r,d);
const brl=c=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(c/100);
const dayOf=d=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
export function reportUrl(kind,code,year,report="RREO") {
  return base+kind+"?"+new URLSearchParams(kind==="rreo"
    ? {an_exercicio:year,id_ente:code,no_anexo:"RREO-Anexo 02",nr_periodo:6,co_tipo_demonstrativo:report}
    : {an_exercicio:year,id_ente:code,no_anexo:"DCA-Anexo I-E"});
}
function reportMoney(payload,kind,gov,year,report){
  const rows=payload?.items;
  if(payload?.hasMore!==false||!Array.isArray(rows)||!rows.length)throw new Error("relatório ausente ou incompleto");
  const valid=rows.every(x=>String(x.cod_ibge)===gov.code&&x.uf===gov.uf&&x.exercicio===year&&
    (kind==="rreo"?x.anexo==="RREO-Anexo 02"&&x.periodo===6&&x.periodicidade==="B"&&x.demonstrativo===report&&["M","C"].includes(x.esfera):x.anexo==="DCA-Anexo I-E"));
  if(!valid)throw new Error("ente, anexo ou período divergente");
  return areas.map(([rreo,dca])=>{
    const candidates=rows.filter(x=>kind==="rreo"
      ?x.esfera==="M"&&x.rotulo==="Total das Despesas Exceto Intra-Orçamentárias"&&x.coluna==="DESPESAS LIQUIDADAS ATÉ O BIMESTRE (d)"&&x.conta===rreo&&x.cod_conta==="RREO2TotalDespesas"
      :x.rotulo==="Total Geral da Despesa por Função"&&x.coluna==="Despesas Liquidadas"&&x.conta===dca&&x.cod_conta==="TotalDespesas");
    // Several rows can correspond to different entities sharing a code. Do not sum or pick one.
    if(candidates.length!==1)return null;
    const row=candidates[0];
    if(kind==="dca" && !/^Prefeitura Municipal\b/i.test(row.instituicao??""))return null;
    const value=row.valor;
    const cents=Math.round(value*100);
    if(typeof value!=="number"||!Number.isSafeInteger(cents)||cents<0||Math.abs(value-cents/100)>0.000001)return null;
    return cents;
  });
}
export function compareReports(rreo,dca,gov,year,report="RREO"){
  const a=reportMoney(rreo,"rreo",gov,year,report), b=reportMoney(dca,"dca",gov,year,report);
  return areas.flatMap(([area],i)=>a[i]===null||b[i]===null?[]:[{area,rreo:a[i],dca:b[i],material:eligible(a[i],b[i])}]);
}
export function articleFor(gov,year,comparisons,publishedAt,checkedAt,report="RREO"){
  const city=gov.name+" ("+gov.uf+")", day=dayOf(new Date(publishedAt));
  const topics=comparisons.map(x=>x.area.toLocaleLowerCase("pt-BR")).join(" e ");
  const title=city+": declarações oficiais divergem em "+topics+" em "+year;
  const summary=comparisons.map(x=>x.area+": "+brl(x.rreo)+" no RREO e "+brl(x.dca)+" na DCA").join("; ")+".";
  const proofDay=new Date(checkedAt).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"});
  return {slug:"fiscal-"+gov.code+"-"+year,personId:null,personName:city,subjectHref:gov.href,title,summary,
    category:"Divergência nas contas públicas",publishedAt,day,
    body:[
      "Dois demonstrativos municipais publicados no Siconfi, do Tesouro Nacional, informam valores diferentes para "+topics+" em "+city+" no exercício de "+year+".",
      ...comparisons.map(x=>x.area+": "+report+" registra "+brl(x.rreo)+"; a DCA registra "+brl(x.dca)+". Diferença absoluta: "+brl(Math.abs(x.rreo-x.dca))+"."),
      "A comparação usa despesas liquidadas por função, excluídas as intraorçamentárias, no Anexo 02 do RREO do 6º bimestre (acumulado do exercício) e no Anexo I-E da Declaração de Contas Anuais (DCA). As fontes foram consultadas em "+proofDay+".",
      "Os valores são de declarações distintas. A diferença não identifica qual valor deve prevalecer nem demonstra desvio, fraude ou outra irregularidade. Os demonstrativos podem ser retificados; confira a versão atual diretamente nas fontes."
    ],
    highlights:comparisons.flatMap(x=>[
      {label:x.area+" · "+report,value:brl(x.rreo),detail:"Anexo 02 · 6º bimestre, acumulado"},
      {label:x.area+" · DCA",value:brl(x.dca),detail:"Anexo I-E · ano fechado"}]),
    sources:[{label:report+" · Anexo 02 · Tesouro Nacional",url:reportUrl("rreo",gov.code,year,report)},{label:"DCA · Anexo I-E · Tesouro Nacional",url:reportUrl("dca",gov.code,year)}]};
}

export const schema=`
CREATE TABLE IF NOT EXISTS fiscal_news(slug TEXT PRIMARY KEY,day TEXT NOT NULL,published_at TEXT NOT NULL,payload TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_fiscal_news_day ON fiscal_news(day,published_at);
CREATE TABLE IF NOT EXISTS fiscal_news_lease(id INTEGER PRIMARY KEY, until_ms INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fiscal_news_scan(code TEXT NOT NULL,year INTEGER NOT NULL,checked INTEGER NOT NULL,PRIMARY KEY(code,year));
`;

let requestAt=0;
async function get(url){
  await delay(Math.max(0,requestAt+1250-Date.now()));
  requestAt=Date.now();
  const response=await fetch(url,{redirect:"error",headers:{Accept:"application/json","User-Agent":"Politica007 fiscal data monitor"},signal:AbortSignal.timeout(15000)});
  if(!response.ok){const error=new Error("Siconfi HTTP "+response.status);error.status=response.status;throw error;}
  const raw=await response.text();
  if(Buffer.byteLength(raw)>3_000_000)throw new Error("resposta excessiva");
  return JSON.parse(raw);
}

function catalog(){
  const dir=path.join(web,"data/municipal-accounts/catalog");
  const ranks=new Map();
  const historic=JSON.parse(gunzipSync(fs.readFileSync(path.join(web,"data/per-capita/national-2025.json.gz"))));
  for(const x of historic.entities)if(x.scope==="city"&&x.population>0)
    ranks.set(x.code,Math.max(x.functions?.Saúde??0,x.functions?.Educação??0)/x.population);
  return fs.readdirSync(dir).filter(f=>/^[A-Z]{2}\.json$/.test(f)&&f!=="DF.json").flatMap(file=>{
    const uf=file.slice(0,2);
    return JSON.parse(fs.readFileSync(path.join(dir,file),"utf8")).map(([code,name,slug])=>({code:String(code),name,uf,
      href:code==="5204508"?"/contas-do-municipio/caldas-novas":"/contas-do-municipio/"+uf.toLowerCase()+"/"+slug}));
  }).sort((a,b)=>(ranks.get(b.code)??0)-(ranks.get(a.code)??0)||a.code.localeCompare(b.code));
}
export function reconcile(db,gov,year,comparisons,report,now=new Date()){
  const slug="fiscal-"+gov.code+"-"+year, stamp=now.toISOString(), day=dayOf(now);
  const prior=db.prepare("SELECT payload,published_at FROM fiscal_news WHERE slug=?").get(slug);
  const major=comparisons.filter(x=>x.material);
  if(!prior){
    if(!major.length)return "below_threshold";
    const article=articleFor(gov,year,major,stamp,stamp,report);
    db.prepare("INSERT OR IGNORE INTO fiscal_news VALUES(?,?,?,?)").run(slug,day,stamp,JSON.stringify(article));
    return "published";
  }
  const original=JSON.parse(prior.payload);
  if(!comparisons.length)return "unconfirmed";
  // If a source drops one of the previously covered rows, absence is not a correction.
  if(!original.highlights.every(h=>comparisons.some(x=>h.label.startsWith(x.area+" · "))))return "unconfirmed";
  const current=articleFor(gov,year,major,prior.published_at,stamp,report);
  if(!major.length){
    if(original.fiscalStatus==="updated")return "unchanged";
    current.title=gov.name+" ("+gov.uf+"): atualização da comparação das contas de "+year;
    current.summary="Na consulta mais recente, os valores já não atingem o critério de destaque desta matéria.";
    current.highlights=original.highlights.map(h=>({...h,detail:"Publicado na primeira comparação · "+h.detail}));
    current.body=[current.summary,...comparisons.map(x=>x.area+": "+brl(x.rreo)+" no RREO e "+brl(x.dca)+" na DCA."),
      "A republicação ou alteração das fontes não constitui, por si só, conclusão sobre a causa da diferença anterior."];
    current.fiscalStatus="updated";
  }else if(original.fiscalStatus!=="updated"&&current.summary===original.summary&&JSON.stringify(current.sources)===JSON.stringify(original.sources)){
    return "unchanged";
  }
  current.updatedAt=stamp;
  db.prepare("UPDATE fiscal_news SET payload=? WHERE slug=?").run(JSON.stringify(current),slug);
  return "updated";
}

async function run(){
  const {default:Database}=await import("better-sqlite3");
  const filename=process.env.POLITICA_PLATFORM_DB_PATH||path.join(path.dirname(process.env.ELOSYS_DB_PATH||path.resolve(web,"../elosys.db")),"politica-platform.db");
  fs.mkdirSync(path.dirname(filename),{recursive:true});
  const db=new Database(filename);
  try {
    db.pragma("busy_timeout=1500");
    db.pragma("journal_mode=WAL");
    db.exec(schema);
    const lease=db.prepare("INSERT INTO fiscal_news_lease VALUES(1,?) ON CONFLICT(id) DO UPDATE SET until_ms=excluded.until_ms WHERE fiscal_news_lease.until_ms<=?").run(Date.now()+9*60_000,Date.now());
    if(!lease.changes)return;
    const year=Number(process.env.FISCAL_NEWS_YEAR||2025);
    if(!Number.isInteger(year)||year<2015||year>=new Date().getUTCFullYear())throw new Error("exercício não encerrado");
    const scanned=new Map(db.prepare("SELECT code,checked FROM fiscal_news_scan WHERE year=?").all(year).map(x=>[x.code,x.checked]));
    const due=catalog().filter(x=>Date.now()-(scanned.get(x.code)??0)>20*3600_000)
      .sort((a,b)=>(scanned.get(a.code)??0)-(scanned.get(b.code)??0)||
        (year===2025?Number(pilotCodes.includes(b.code))-Number(pilotCodes.includes(a.code)):0));
    const save=db.prepare("INSERT INTO fiscal_news_scan VALUES(?,?,?) ON CONFLICT(code,year) DO UPDATE SET checked=excluded.checked");
    for(const gov of due.slice(0,8)){
      try{
        let report="RREO",rreo=await get(reportUrl("rreo",gov.code,year));
        if(rreo.hasMore===false && Array.isArray(rreo.items) && !rreo.items.length){
          report="RREO Simplificado";rreo=await get(reportUrl("rreo",gov.code,year,report));
        }
        const dca=await get(reportUrl("dca",gov.code,year));
        const comparisons=compareReports(rreo,dca,gov,year,report);
        console.log("[fiscal-news]",year,gov.code,reconcile(db,gov,year,comparisons,report));
      }catch(error){
        console.warn("[fiscal-news]",year,gov.code,error.message);
        if(error.status===429||error.status>=500||error.name==="TimeoutError"||error instanceof TypeError)break;
      }
      save.run(gov.code,year,Date.now());
    }
  } finally { db.close(); }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  run().catch(e=>{console.error("[fiscal-news]",e.message);process.exitCode=1;});
}
