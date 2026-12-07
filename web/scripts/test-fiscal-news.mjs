import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { articleFor,compareReports,reconcile,schema } from "./fiscal-news.mjs";

const gov={code:"3522802",name:"Itaporanga",uf:"SP",href:"/contas-do-municipio/sp/itaporanga"};
const year=2025;
const r={cod_ibge:3522802,uf:"SP",exercicio:year,anexo:"RREO-Anexo 02",periodo:6,periodicidade:"B",demonstrativo:"RREO",esfera:"M",conta:"Saúde",cod_conta:"RREO2TotalDespesas",rotulo:"Total das Despesas Exceto Intra-Orçamentárias",coluna:"DESPESAS LIQUIDADAS ATÉ O BIMESTRE (d)",valor:315449967.48};
const d={cod_ibge:3522802,uf:"SP",exercicio:year,anexo:"DCA-Anexo I-E",instituicao:"Prefeitura Municipal de Itaporanga - SP",conta:"10 - Saúde",cod_conta:"TotalDespesas",rotulo:"Total Geral da Despesa por Função",coluna:"Despesas Liquidadas",valor:26287497.29};
const payload=(...items)=>({items,hasMore:false});
test("valores e documentos equivalentes; ignora periódico, consórcio e intra",()=>{
  const [x]=compareReports(payload(r,{...r,esfera:"C"},{...r,coluna:"DESPESAS LIQUIDADAS NO BIMESTRE"},{...r,rotulo:"Despesas Intra-Orçamentárias"}),payload(d,{...d,cod_conta:"IntraDespesas"}),gov,year);
  assert.deepEqual(x,{area:"Saúde",rreo:31544996748,dca:2628749729,material:true});
  const a=articleFor(gov,year,[x],"2026-12-07T12:00:00Z","2026-12-07T12:00:00Z");
  assert.equal(a.slug,"fiscal-3522802-2025");
  assert.equal(a.sources.length,2);
  assert.match(a.body.join(" "),/não identifica qual valor deve prevalecer/);
  assert.equal(a.personId,null);
});
test("rejeita relatório parcial e divergência de escopo",()=>{
  assert.throws(()=>compareReports({...payload(r),hasMore:true},payload(d),gov,year));
  assert.throws(()=>compareReports(payload({...r,periodo:5}),payload(d),gov,year));
  assert.throws(()=>compareReports(payload(r),payload({...d,cod_ibge:5204508}),gov,year));
  assert.throws(()=>compareReports(payload(r),payload({...d,exercicio:2024}),gov,year));
  assert.deepEqual(compareReports(payload(r,r),payload(d),gov,year),[]);
  assert.deepEqual(compareReports(payload(r),payload({...d,valor:null}),gov,year),[]);
});
test("não vira matéria se o percentual ou o valor absoluto for pequeno",()=>{
  assert.equal(compareReports(payload(r),payload({...d,valor:313449967.48}),gov,year)[0].material,false);
  assert.equal(compareReports(payload({...r,valor:1}),payload({...d,valor:1_000}),gov,year)[0].material,false);
});
test("releitura e retificação não criam link novo; falta de dados não é correção",()=>{
  const db=new DatabaseSync(":memory:");db.exec(schema);
  const time=new Date("2026-12-07T12:00:00Z"), tomorrow=new Date("2026-12-08T12:00:00Z");
  const original=compareReports(payload(r),payload(d),gov,year);
  assert.equal(reconcile(db,gov,year,original,"RREO",time),"published");
  assert.equal(reconcile(db,gov,year,original,"RREO",tomorrow),"unchanged");
  assert.equal(reconcile(db,gov,year,[],"RREO",tomorrow),"unconfirmed");
  assert.equal(reconcile(db,gov,year,compareReports(payload({...r,valor:d.valor}),payload(d),gov,year),"RREO",tomorrow),"updated");
  const rows=db.prepare("select * from fiscal_news").all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].day,"2026-12-07");
  assert.equal(JSON.parse(rows[0].payload).fiscalStatus,"updated");
  db.close();
});
test("recortes reais confirmados no Siconfi", {skip:!process.env.FISCAL_FIXTURES},()=>{
  for(const [code,uf,want] of [["3522802","SP",31544996748],["2111672","MA",4927500120],["5204508","GO",13437673034]]){
    const read=kind=>JSON.parse(fs.readFileSync(process.env.FISCAL_FIXTURES+"/"+kind+code+".json","utf8"));
    const [health,education]=compareReports(read("r"),read("d"),{code,uf},year);
    assert.equal(health.rreo,want);
    assert.equal(health.material,uf!=="GO");
    assert.equal(education.material,uf!=="GO");
  }
});
