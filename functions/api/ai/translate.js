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
// YouTube audio is fragmented MP4: header + (moof+mdat)*. Cut it into
// ~60s playable pieces so long audio is heard completely, like an upload.
export function splitMp4(b){
  const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
  const type=(o)=>String.fromCharCode(b[o+4],b[o+5],b[o+6],b[o+7]);
  const find=(from,to,name)=>{for(let o=from;o+8<=to;){const n=v.getUint32(o);if(n<8)break;const t=type(o);
    if(t===name)return o;if(["moov","trak","mdia","moof","traf"].includes(t)){const r=find(o+8,Math.min(o+n,to),name);if(r>=0)return r;}o+=n;}return -1;};
  const mdhd=find(0,b.length,"mdhd");
  const scale=mdhd>=0?v.getUint32(mdhd+(b[mdhd+8]===1?28:20)):0;
  const frags=[];let head=0;
  for(let o=0;o+8<=b.length;){
    const n=v.getUint32(o),t=type(o);if(n<8||o+n>b.length)break;
    if(t==="moof"){const d=find(o,o+n,"tfdt");if(d<0||!scale)return [{bytes:b,startSec:0}];
      const time=b[d+8]===1?v.getUint32(d+12)*4294967296+v.getUint32(d+16):v.getUint32(d+12);
      frags.push({from:o,to:o+n,sec:time/scale});}
    else if(t==="mdat"&&frags.length)frags.at(-1).to=o+n;
    else if(!frags.length&&(t==="ftyp"||t==="moov"))head=o+n;
    o+=n;
  }
  if(!head||!frags.length)return [{bytes:b,startSec:0}];
  const out=[];
  for(let i=0;i<frags.length;){
    let j=i+1;while(j<frags.length&&frags[j].sec-frags[i].sec<60)j++;
    const body=b.subarray(frags[i].from,frags[j-1].to);
    const part=new Uint8Array(head+body.length);part.set(b.subarray(0,head));part.set(body,head);
    out.push({bytes:part,startSec:frags[i].sec});i=j;
  }
  return out;
}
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
  const pieces=[];let end=0;
  for(const part of splitMp4(bytes)){
    const out=await env.AI.run(WHISPER,{audio:toB64(part.bytes),task:"transcribe",vad_filter:false,condition_on_previous_text:false});
    const segs=Array.isArray(out?.segments)?out.segments:[];
    if(segs.length){for(const x of segs)pieces.push({sec:part.startSec+(Number(x.start)||0),text:String(x.text||"")});end=part.startSec+(Number(segs.at(-1).end)||0);}
    else if(out?.text){pieces.push({sec:part.startSec,text:String(out.text)});end=part.startSec+60;}
  }
  if(!pieces.length)throw new Error("whisper empty");
  const dur=Number(data?.videoDetails?.lengthSeconds)||0;
  if(dur>90&&end&&end<dur*0.75)throw new Error("whisper partial");
  return pieces;
}
async function linkSegments(env,url){
  const id=videoId(url);if(!id)throw new Error("bad link");
  const data=await ytPlayer(id);
  const dur=Number(data?.videoDetails?.lengthSeconds)||0;
  const tracks=data?.captions?.playerCaptionsTracklistRenderer?.captionTracks||[];
  const human=tracks.some(t=>!t.kind);
  const steps=human?[()=>captionPieces(data),()=>audioPieces(env,data)]:[()=>audioPieces(env,data),()=>captionPieces(data)];
  let pieces=null;
  for(const step of steps){try{pieces=await step();break;}catch(e){console.error("link step:",e?.message);}}
  if(!pieces)throw new Error("no transcript");
  return {segments:groupSegments(pieces),durationSec:dur};
}

// Public no-key transcript service (different network than Cloudflare,
// which YouTube blocks). Browser sends segments first; this is server fallback.
async function publicTranscript(url){
  const id=videoId(url);if(!id)throw new Error("bad link");
  const watch=`https://www.youtube.com/watch?v=${id}`;
  const parseText=(t)=>{const out=[];for(const m of String(t).matchAll(/\[(\d+):(\d{2})(?::(\d{2}))?\]\s*([^\n]+)/g)){
    const sec=m[3]?Number(m[1])*3600+Number(m[2])*60+Number(m[3]):Number(m[1])*60+Number(m[2]);
    const text=m[4].replace(/\[[^\]]*\]/g," ").replace(/\s+/g," ").trim();if(text)out.push({sec,text});}return out;};
  for(const endpoint of [
    `https://youtubetextconverter.com/api/public/v1/transcript?url=${encodeURIComponent(watch)}&format=json&lang=en`,
    `https://youtubetextconverter.com/api/public/v1/transcript?url=${encodeURIComponent(watch)}&format=json&lang=en`,
    `https://youtubetextconverter.com/api/public/v1/transcript?url=${encodeURIComponent(watch)}&format=json&lang=en`,
    `https://vid2context.com/api/v1/context?url=${encodeURIComponent(watch)}`,
    `https://vid2context.com/api/v1/transcript?url=${encodeURIComponent(watch)}&timestamps=1`,
  ]){
    try{
      const res=await fetch(endpoint,{headers:{"User-Agent":"Mozilla/5.0"}});
      if(!res.ok)continue;
      const raw=await res.text();let pieces=[],dur=0;
      try{const j=JSON.parse(raw);dur=Number(j?.metadata?.durationSec)||0;const tr=j?.transcript;
        const arr=tr?.segments||tr?.cues||tr?.items||j?.segments;
        if(Array.isArray(arr))pieces=arr.map(x=>({sec:Number(x.startSec??x.start??x.sec??x.offset??0),text:String(x.text||"").replace(/\[[^\]]*\]/g," ").trim()})).filter(x=>x.text);
        if(!pieces.length&&typeof tr?.text==="string")pieces=parseText(tr.text);
        if(!pieces.length&&typeof tr==="string")pieces=parseText(tr);
      }catch{pieces=parseText(raw);}
      if(pieces.length>=2)return{segments:groupSegments(pieces),durationSec:dur};
    }catch{}
  }
  throw new Error("public transcript");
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
    if(Array.isArray(body.segments)&&body.segments.length>=2){
      rawSegments=groupSegments(body.segments.map(x=>({sec:Number(x.sec)||0,text:String(x.text||"")})));
      linkDur=durationSec;
    }else try{const c=await publicTranscript(body.url.trim()).catch(()=>linkSegments(env,body.url.trim()));rawSegments=c.segments;linkDur=c.durationSec;}
    catch{return json({error:"Linkigan qoraalkiisa lama heli karo. Fadlan soo geli faylka muuqaalka."},400);}
    if(!rawSegments.length)return json({error:"Linkigan qoraalkiisa lama heli karo. Fadlan soo geli faylka muuqaalka."},400);
  }else if(body.url)return json({error:"Linkigan lama akhrin karo. Fadlan soo geli faylka muuqaalka."},400);
  else return json({error:"Soo geli muuqaal ama link."},400);
  rawSegments=rawSegments.map(s=>({sec:Math.max(0,Math.round((Number(s.sec)||0)*10)/10),text:String(s.text||"").trim()})).filter(s=>s.text).sort((a,b)=>a.sec-b.sec).map(s=>({...s,time:fmtTag(s.sec)}));
  const totalDur=durationSec>0?durationSec:(linkDur||((rawSegments.at(-1)?.sec||0)+10));
  // True resume: client may send already-translated segments {sec,text}
  // from a stopped run. Matching is by exact segment start second;
  // those segments are kept as-is and never retranslated.
  const resumeMap=new Map();
  if(Array.isArray(body.resume))for(const r of body.resume){
    const sec=Math.round((Number(r?.sec)||0)*10)/10, text=String(r?.text||"").trim();
    if(text&&rawSegments.some(x=>x.sec===sec))resumeMap.set(sec,text);
  }
  const enc=new TextEncoder();
  const stream=new ReadableStream({async start(controller){
    const send=(obj)=>{try{controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));}catch{}};
    const keepalive=setInterval(()=>{try{controller.enqueue(enc.encode(": keepalive\n\n"));}catch{}},6000);
    try{
      send({stage:"transcript",progress:20,note:"Transcript-ka waa diyaar, turjumaadda ayaa bilaabmaysa…"});
      const context=rawSegments.map(s=>`${s.time} ${s.text}`).join("\n").slice(0,24000);
      // One shared name list so every batch spells names and genders the same way.
      let glossary="";
      const missingCount=rawSegments.filter(x=>!resumeMap.has(x.sec)).length;
      if(missingCount)try{
        const g=await generateJson(env,`Read this transcript. List every person, place and organisation name, how to write it as pronounced in Somali, and for people the gender and relationship if the transcript shows it.\n${context}\nReturn ONLY JSON: {"names":[{"source":"","somali":"","note":""}]}`,{validate:o=>Array.isArray(o?.names)?null:"bad"});
        glossary=g.names.slice(0,80).map(n=>`${n.source} = ${n.somali} ${n.note||""}`).join("\n");
      }catch{/* translate without it */}
      const SIZE=8;
      const batches=[];for(let i=0;i<rawSegments.length;i+=SIZE){
        const items=rawSegments.slice(i,i+SIZE).map((x,k)=>({...x,idx:i+k})).filter(x=>!resumeMap.has(x.sec));
        if(items.length)batches.push({start:i,items});
      }
      const clean=(t)=>normalizeSomali(String(t||"").replace(/[\[(]\d{1,3}:\d{2}(:\d{2})?(\.\d)?[\])]/g,"").replace(/\s{2,}/g," "));
      // Every id must come back exactly once; nothing may be skipped.
      const check=(count)=>(o)=>{
        if(!o||!Array.isArray(o.items)||o.items.length!==count)return "count";
        for(let i=1;i<=count;i++){const t=String(o.items.find(x=>Number(x?.id)===i)?.somali||"").trim();if(!t||hasForeignLeak(t))return "bad item";}
        return null;};
      const quality=(input)=>(o)=>{
        for(const s of input){
          const t=String(o.items.find(x=>Number(x.id)===s.id)?.somali||"");
          if(/\d/.test(t))return `item ${s.id} contains digits; write numbers as Somali words`;
          if(/\b(tidhaah|yidhaah)/i.test(t))return `item ${s.id} uses dialect tidhaahda/yidhaahda; use standard tiraahdaa/yiraahdaa`;
          if(s.source.length>80&&t.length<s.source.length*0.55)return `item ${s.id} is much shorter than the source; translate every sentence`;
        }
        return null;};
      const pick=(o,id)=>clean(o.items.find(x=>Number(x.id)===id).somali);
      const head=`${SOMALI_RULES}\nNAMES (use exactly):\n${glossary}\n`;
      // Translate a group; if the model drops items, split the group and retry.
      const translateGroup=async(items)=>{
        const input=items.map((s,k)=>({id:k+1,time:s.time,source:s.text}));
        try{
          const out=await generateJson(env,`You are an expert Somali translator and narrator.\n${head}FULL STORY CONTEXT (for reference only):\n${context}\nTranslate EVERY item completely. Return exactly ${items.length} items with the same ids.\nINPUT: ${JSON.stringify(input)}\nReturn ONLY JSON: {"items":[{"id":1,"somali":"..."}]}`,{validate:check(items.length),soft:quality(input)});
          return input.map(x=>pick(out,x.id));
        }catch(e){
          if(items.length===1)throw e;
          const mid=Math.ceil(items.length/2);
          return [...await translateGroup(items.slice(0,mid)),...await translateGroup(items.slice(mid))];
        }
      };
      const translated=rawSegments.map(x=>resumeMap.has(x.sec)?{time:x.time,sec:x.sec,text:resumeMap.get(x.sec)}:undefined);
      let doneBatches=0;
      if(resumeMap.size)send({stage:"translate",progress:20,note:`Halkii uu joogsaday ayaa laga sii socdaa: ${resumeMap.size} qaybood waa diyaar, ${missingCount} ayaa haray…`,partial:translated.filter(Boolean).map(x=>`${x.time} ${x.text}`).join("\n\n")});
      const oneBatch=async({start,items})=>{
        const texts=await translateGroup(items);
        items.forEach((s,k)=>{translated[s.idx]={time:s.time,sec:s.sec,text:texts[k]};});
        doneBatches++;
        send({stage:"translate",progress:20+Math.round((doneBatches/batches.length)*55),note:`Turjumaadda Af-Soomaali: qaybta ${doneBatches}/${batches.length} waa diyaar…`,partial:translated.filter(Boolean).map(s=>`${s.time} ${s.text}`).join("\n\n")});
      };
      for(let i=0;i<batches.length;i+=3)await Promise.all(batches.slice(i,i+3).map(oneBatch));
      send({stage:"polish",progress:78,note:"Naxwaha iyo macnaha ayaa lala barbardhigayaa asalka…"});
      // Proofread in small groups, side by side with the source text.
      const finalSegments=translated.map(s=>({...s}));
      const polish=async({start,items})=>{
        const input=items.map((s,k)=>({id:k+1,source:s.text,somali:translated[s.idx].text}));
        try{
          const out=await generateJson(env,`You are a strict native Somali editor. Compare each "somali" with its "source". Restore anything missing, remove anything added, fix wrong meaning, names, gender, grammar and spelling. If an item is already correct, return it unchanged.\n${head}Return exactly ${items.length} items with the same ids.\nINPUT: ${JSON.stringify(input)}\nReturn ONLY JSON: {"items":[{"id":1,"somali":"..."}]}`,{validate:check(items.length),soft:quality(input)});
          input.forEach((x,k)=>{finalSegments[items[k].idx].text=pick(out,x.id);});
        }catch{/* keep the first translation for this group */}
      };
      for(let i=0;i<batches.length;i+=3)await Promise.all(batches.slice(i,i+3).map(polish));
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
