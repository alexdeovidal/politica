import {getDailyNews,getRecentFiscalNews} from "@/lib/platform/news";

export const dynamic="force-dynamic";
export const runtime="nodejs";
const site="https://politica007.com.br";
const headers={"Cache-Control":"public, max-age=0, s-maxage=30, stale-while-revalidate=60","X-Content-Type-Options":"nosniff"};
const xml=(s:string)=>s.replace(/[<>&'"]/g,char=>({"<":"&lt;",">":"&gt;","&":"&amp;","'":"&apos;",'"':"&quot;"}[char]!));

export async function GET(request:Request){
  const params=new URL(request.url).searchParams;
  const requested=Number(params.get("limit"))||5;
  const limit=Math.max(1,Math.min(20,Math.floor(requested)));
  const fiscalOnly=params.get("category")==="fiscal";
  const feed=fiscalOnly?null:await getDailyNews();
  const source=fiscalOnly?getRecentFiscalNews(limit):feed!.articles.filter(a=>a.fiscalStatus!=="updated").slice(0,limit).map(article=>({day:feed!.day,article}));
  const articles=source.map(({day,article})=>{
    const path=`/news/${day}/${article.slug}`;
    const imageQuery=new URLSearchParams({path}).toString();
    return {
      url:`${site}${path}`,
      title:article.title,
      content:article.body.join("\n\n"),
      image_url:`${site}/api/share?${imageQuery}`,
      published_at:article.publishedAt,
      source_name:"Politica007",
      ...(article.subjectHref?{id:article.slug,category:"fiscal",summary:article.summary,
        social_text:`${article.title}\n\n${article.summary} A divergência entre declarações não comprova irregularidade. Confira em ${site}${path}`}:{}),
    };
  });
  if(params.get("format")==="rss"){
    const items=articles.map(a=>`<item><title>${xml(a.title)}</title><link>${xml(a.url)}</link><guid isPermaLink="true">${xml(a.url)}</guid><description>${xml("social_text" in a?a.social_text!:a.content)}</description><pubDate>${new Date(a.published_at).toUTCString()}</pubDate><media:content url="${xml(a.image_url)}" medium="image" type="image/png"/></item>`).join("");
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Politica007${fiscalOnly?" | Contas públicas":""}</title><link>${site}/news</link><description>Notícias com dados e fontes públicas.</description><language>pt-BR</language>${items}</channel></rss>`,{headers:{...headers,"Content-Type":"application/rss+xml; charset=utf-8"}});
  }
  return Response.json(
    {source:"politica007.com.br",day:feed?.day??null,generated_at:feed?.generatedAt??articles[0]?.published_at??null,articles},
    {headers},
  );
}
