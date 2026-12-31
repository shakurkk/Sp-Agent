import {CORS,json,noAI,b64urlDecode,generateJson,SOMALI_RULES,normalizeSomali,hasForeignLeak,isAllowedYouTube,fmtTag,fmtMMSS,groupSegments,WHISPER} from "./_lib.js";
// POST /api/ai/translate {url|uploadId, durationSec} — SSE.
// Transcript: Whisper segments (upload); link = YouTube captions,
// else audio-only stream downloaded server-side -> Whisper. No upload
// needed for the script; the file is only needed later for making.
// Translation + polish: OpenAI server secret. No key/model choice for visitors.
function videoId(url){
  try{const u=new URL(url);const h=u.hostname.replace(/^(www\.|m\.)/,"");
    if(h==="youtu.be")return u.pathname.split("/")[1]||null;
    if(u.pathname==="/watch")return u.searchParams.get("v");
    const m=u.pathname.match(/^\/(shorts|live|embed)\/([^/]+)/);return m?m[2]:null;
  }catch{return null;}
}
const YT_UA="com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip";
async function ytPlayer(id){
  const clients=[
    {clientName:"ANDROID",clientVersion:"20.10.38",androidSdkVersion:35},
    {clientName:"IOS",clientVersion:"20.10.4",deviceMake:"Apple",deviceModel:"iPhone16,2",osName:"iPhone",osVersion:"17.5.1.21F90"},
    {clientName:"ANDROID_VR",clientVersion:"1.62.20",androidSdkVersion:32,deviceMake:"Oculus",deviceModel:"Quest 3",osName:"Android",osVersion:"12L"},
    {clientName:"TVHTML5_SIMPLY_EMBEDDED_PLAYER",clientVersion:"2.0"},
    {clientName:"WEB",clientVersion:"2.20250101.00.00"},
    {clientName:"ANDROID",clientVersion:"19.47.53",androidSdkVersion:34},
  ];
  let last=null;
  for(let round=0;round<2;round++)for(const c of clients){
    try{
      const res=await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false",{
        method:"POST",headers:{"Content-Type":"application/json","User-Agent":YT_UA},
        body:JSON.stringify({videoId:id,context:{client:{...c,hl:"en",gl:"US"}}}),
      });
      if(!res.ok)continue;
      const data=await res.json();
      if(data?.playabilityStatus?.status==="OK"&&(data.captions||data.streamingData))return data;
      last=data;
    }catch{/* try next client */}
  }
  if(last)return last;
  throw new Error("player");
}
const xmlUnescape=(t)=>String(t||"").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n)||32));
async function captionPieces(data){
  const tracks=data?.captions?.playerCaptionsTracklistRenderer?.captionTracks||[];
  if(!tracks.length)throw new Error("no captions");
  const track=tracks.find(t=>t.languageCode==="en"&&!t.kind)
    ||tracks.find(t=>t.languageCode==="en")
    ||tracks.find(t=>!t.kind)||tracks[0];
  let text="";
  for(const fmt of ["srv3","json3","vtt"]){
    for(let a=0;a<2&&!text;a++){
      try{const cap=await fetch(track.baseUrl+"&fmt="+fmt,{headers:{"User-Agent":YT_UA}});
        if(cap.ok){const t=await cap.text();if(t.trim().length>20)text=t;}}catch{}
    }
    if(text)break;
  }
  if(!text)throw new Error("captions");
  let pieces=[];
  if(text.trim().startsWith("{")){
    const cj=JSON.parse(text);
    pieces=(cj.events||[]).filter(e=>e.segs).map(e=>({sec:(e.tStartMs||0)/1000,text:e.segs.map(x=>x.utf8||"").join("")}));
  }else if(text.includes("-->")){
    for(const m of text.matchAll(/(\d+):(\d+):(\d+)[.,](\d+)\s+-->.*\n([\s\S]*?)(?=\n\n|$)/g)){
      const inner=xmlUnescape(m[5].replace(/<[^>]+>/g,"")).replace(/\s+/g," ").trim();
      if(inner)pieces.push({sec:Number(m[1])*3600+Number(m[2])*60+Number(m[3]),text:inner});
    }
  }else{
    // srv3 XML: <p t="ms" d="ms"><s>words</s></p> (fmt=json3 also returns this now)
    for(const m of text.matchAll(/<p\s+t="(\d+)"[^>]*>([\s\S]*?)<\/p>/g)){
      const inner=xmlUnescape(m[2].replace(/<[^>]+>/g,"")).replace(/\s+/g," ").trim();
      if(inner)pieces.push({sec:Number(m[1])/1000,text:inner});
    }
  }
  pieces=pieces.filter(x=>x.text.trim()&&!/^\[[^\]]*\]$/.test(x.text.trim()));
  if(!pieces.length)throw new Error("empty captions");
  return pieces;
}
const toB64=(bytes)=>{let bin="";for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(bin);};
// No captions: download the audio-only stream server-side (ranged
// requests — a plain GET is refused) and transcribe with Whisper.
// The visitor still uploads nothing; upload is only for making.
async function audioPieces(env,data){
  if(!env.AI)throw new Error("no ai");
  const fmts=(data?.streamingData?.adaptiveFormats||[])
    .filter(f=>String(f.mimeType||"").startsWith("audio")&&f.url)
    .sort((a,b)=>(a.bitrate||1e9)-(b.bitrate||1e9));
  const fmt=fmts.find(f=>String(f.mimeType).includes("audio/mp4"))||fmts[0];
  if(!fmt)throw new Error("no audio");
  const total=Number(fmt.contentLength)||0;
  if(total>25*1024*1024)throw new Error("audio too big");
  const chunks=[];let got=0;
  const STEP=64*1024; // larger ranges are refused (403)
  for(let start=0;start<(total||STEP);start+=STEP){
    const end=total?Math.min(start+STEP,total)-1:start+STEP-1;
    const res=await fetch(fmt.url,{headers:{"User-Agent":YT_UA,Range:`bytes=${start}-${end}`}});
    if(!res.ok&&res.status!==206)throw new Error("audio fetch");
    const buf=new Uint8Array(await res.arrayBuffer());
    if(!buf.length)break;
    chunks.push(buf);got+=buf.length;
    if(!total||got>=total)break;
  }
  if(!got)throw new Error("audio empty");
  const bytes=new Uint8Array(got);let at=0;
  for(const c of chunks){bytes.set(c,at);at+=c.length;}
  const out=await env.AI.run(WHISPER,{audio:toB64(bytes),task:"transcribe",vad_filter:true});
  const segs=Array.isArray(out?.segments)?out.segments:[];
  const pieces=segs.length
    ?segs.map(x=>({sec:Number(x.start)||0,text:String(x.text||"")}))
    :(out?.text?[{sec:0,text:String(out.text)}]:[]);
  if(!pieces.length)throw new Error("whisper empty");
  return pieces;
}
async function linkSegments(env,url){
  const id=videoId(url);if(!id)throw new Error("bad link");
  const data=await ytPlayer(id);
  const dur=Number(data?.videoDetails?.lengthSeconds)||0;
  let pieces=null;
  try{pieces=await captionPieces(data);}catch{pieces=null;}
  if(!pieces)pieces=await audioPieces(env,data);
  return {segments:groupSegments(pieces),durationSec:dur};
}
export async function onRequestPost({request,env}){
  if(!env.OPENAI_API_KEY)return noAI();
  let body;try{body=await request.json();}catch{return json({error:"Codsigu waa qaldan yahay."},400);}
  const durationSec=Number(body.durationSec)||0;
  let rawSegments=null,linkDur=0;
  if(body.uploadId){
    try{rawSegments=b64urlDecode(body.uploadId).segments;}catch{return json({error:"Faylka lama helin. Mar kale soo geli."},400);}
    if(!Array.isArray(rawSegments)||!rawSegments.length)return json({error:"Transcript lama helin. Mar kale soo geli."},400);
  }else if(body.url&&isAllowedYouTube(body.url)){
    try{const c=await linkSegments(env,body.url.trim());rawSegments=c.segments;linkDur=c.durationSec;}
    catch{return json({error:"Linkigan qoraalkiisa lama heli karo. Fadlan soo geli faylka muuqaalka."},400);}
    if(!rawSegments.length)return json({error:"Linkigan qoraalkiisa lama heli karo. Fadlan soo geli faylka muuqaalka."},400);
  }else if(body.url)return json({error:"Linkigan lama akhrin karo. Fadlan soo geli faylka muuqaalka."},400);
  else return json({error:"Soo geli muuqaal ama link."},400);
  rawSegments=rawSegments.map(s=>({sec:Math.max(0,Math.floor(Number(s.sec)||0)),text:String(s.text||"").trim()})).filter(s=>s.text).sort((a,b)=>a.sec-b.sec).map(s=>({...s,time:fmtTag(s.sec)}));
  if(rawSegments.length){rawSegments[0].sec=0;rawSegments[0].time="[00:00]";}
  const totalDur=durationSec>0?durationSec:(linkDur||((rawSegments.at(-1)?.sec||0)+10));
  const enc=new TextEncoder();
  const stream=new ReadableStream({async start(controller){
    const send=(obj)=>{try{controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));}catch{}};
    const keepalive=setInterval(()=>{try{controller.enqueue(enc.encode(": keepalive\n\n"));}catch{}},6000);
    try{
      send({stage:"transcript",progress:20,note:"Transcript-ka waa diyaar, turjumaadda ayaa bilaabmaysa…"});
      const context=rawSegments.map(s=>`${s.time} ${s.text}`).join("\n").slice(0,6000);
      const batches=[];for(let i=0;i<rawSegments.length;i+=8)batches.push({start:i,items:rawSegments.slice(i,i+8)});
      const translated=new Array(rawSegments.length);let doneBatches=0;
      const oneBatch=async({start,items})=>{
        const input=items.map((s,k)=>({id:k+1,time:s.time,source:s.text}));
        const prompt=`You are SP AGENT, a master Somali Movie Recap translator and native storyteller.\n${SOMALI_RULES}\nFULL STORY CONTEXT (names, gender, family roles stay exact):\n${context}\nTASK: Translate EVERY item into fluent, accurate, natural Af-Soomaali narration. Return EXACTLY ${items.length} items, same order, matching id and time. Do NOT merge, skip, summarize or drop any sentence. Nothing removed, nothing added. Natural flowing voice-over, never repeat same noun every sentence. Gender agreement every verb/pronoun. NEVER Arabic/English sentences/Chinese/invented words. Timestamps are timing only, never part of the spoken text.\nINPUT: ${JSON.stringify(input)}\nReturn ONLY valid JSON: {"items":[{"id":1,"time":"[00:00]","somali":"..."}]}`;
        const out=await generateJson(env,prompt,{validate:(o)=>{
          if(!o||!Array.isArray(o.items)||o.items.length!==items.length)return "count";
          for(const it of o.items){const t=String(it?.somali||"").trim();if(t.length<3||hasForeignLeak(t))return "bad item";}
          return null;}});
        items.forEach((s,k)=>{translated[start+k]={time:s.time,sec:s.sec,text:normalizeSomali(String(out.items[k]?.somali||"").replace(/^\s*\[\d{1,2}:\d{2}\]\s*/,""))};});
        doneBatches++;
        send({stage:"translate",progress:20+Math.round((doneBatches/batches.length)*64),note:`Turjumaadda Af-Soomaali: qaybta ${doneBatches}/${batches.length} waa diyaar…`,partial:translated.filter(Boolean).map(s=>`${s.time} ${s.text}`).join("\n\n")});
      };
      for(let i=0;i<batches.length;i+=3)await Promise.all(batches.slice(i,i+3).map(oneBatch));
      send({stage:"polish",progress:88,note:"Naxwaha iyo fasiixnimada Af-Soomaaliga ayaa la hubinayaa…"});
      let finalSegments=translated;
      try{
        const draft=translated.map((s,i)=>({id:i+1,time:s.time,somali:s.text}));
        const prompt=`You are a strict native Somali language editor proofreading a Movie Recap narration. Fix EVERY grammar, gender-agreement, spelling and awkward-word error WITHOUT deleting information or changing meaning:\n${SOMALI_RULES}\nReturn EXACTLY ${draft.length} items, same id/time order, no non-Somali script. Timestamps are timing only, never spoken.\nDRAFT: ${JSON.stringify(draft)}\nReturn ONLY valid JSON: {"items":[{"id":1,"time":"[00:00]","somali":"..."}]}`;
        const out=await generateJson(env,prompt,{maxTokens:8192,validate:(o)=>{
          if(!o||!Array.isArray(o.items)||o.items.length!==draft.length)return "count";
          for(const it of o.items){const t=String(it?.somali||"").trim();if(t.length<3||hasForeignLeak(t))return "bad";}
          return null;}});
        finalSegments=translated.map((s,i)=>({...s,text:normalizeSomali(String(out.items[i]?.somali||s.text).replace(/^\s*\[\d{1,2}:\d{2}\]\s*/,""))}));
      }catch{/* keep translation */}
      const script=finalSegments.map(s=>`${s.time} ${s.text}`).join("\n\n");
      send({stage:"done",progress:100,done:true,duration:fmtMMSS(totalDur),durationSec:totalDur,script,segments:finalSegments});
      try{controller.enqueue(enc.encode("data: [DONE]\n\n"));}catch{}
    }catch(e){
      send({error:e instanceof Error&&e.message.length<=120?e.message:"Turjumaadda lama dhammaystiri karin. Mar kale isku day."});
    }finally{clearInterval(keepalive);try{controller.close();}catch{}}
  }});
  return new Response(stream,{headers:{...CORS,"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-store, no-transform","X-Accel-Buffering":"no"}});
}
export async function onRequestOptions(){return new Response(null,{headers:CORS});}
