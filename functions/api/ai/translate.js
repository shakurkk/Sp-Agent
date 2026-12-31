import {CORS,json,noAI,b64urlDecode,generateJson,SOMALI_RULES,normalizeSomali,hasForeignLeak,isAllowedYouTube,fmtTag,fmtMMSS,groupSegments} from "./_lib.js";
// POST /api/ai/translate {url|uploadId, durationSec} — SSE.
// Transcript: Whisper segments (upload) or YouTube captions (link).
// Translation + polish: OpenAI server secret. No key/model choice for visitors.
function videoId(url){
  try{const u=new URL(url);const h=u.hostname.replace(/^(www\.|m\.)/,"");
    if(h==="youtu.be")return u.pathname.split("/")[1]||null;
    if(u.pathname==="/watch")return u.searchParams.get("v");
    const m=u.pathname.match(/^\/(shorts|live|embed)\/([^/]+)/);return m?m[2]:null;
  }catch{return null;}
}
async function captionSegments(url){
  const id=videoId(url);if(!id)throw new Error("bad link");
  const res=await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({videoId:id,context:{client:{clientName:"ANDROID",clientVersion:"19.09.37",androidSdkVersion:30,hl:"en",gl:"US"}}}),
  });
  if(!res.ok)throw new Error("player");
  const data=await res.json();
  const tracks=data?.captions?.playerCaptionsTracklistRenderer?.captionTracks||[];
  if(!tracks.length)throw new Error("no captions");
  const track=tracks.find(t=>!t.kind)||tracks[0];
  const cap=await fetch(track.baseUrl+"&fmt=json3");
  if(!cap.ok)throw new Error("captions");
  const cj=await cap.json();
  const pieces=(cj.events||[]).filter(e=>e.segs).map(e=>({
    sec:(e.tStartMs||0)/1000,
    text:e.segs.map(s=>s.utf8||"").join(""),
  }));
  const dur=Number(data?.videoDetails?.lengthSeconds)||0;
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
    try{const c=await captionSegments(body.url.trim());rawSegments=c.segments;linkDur=c.durationSec;}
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
