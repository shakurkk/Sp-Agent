// SP AGENT server AI — transcript by Workers AI Whisper (env.AI binding),
// Somali translation/polish/edit by OpenAI (env.OPENAI_API_KEY secret).
// Visitors never enter a key or choose a model; the key stays server-side.
export const CORS={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, POST, DELETE, OPTIONS","Access-Control-Allow-Headers":"Content-Type"};
export const json=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{...CORS,"Content-Type":"application/json","Cache-Control":"no-store"}});
export const noAI=()=>json({ready:false,error:"Turjumaadda server-ka wali lama diyaarin. Mar kale isku day."},503);
export const WHISPER="@cf/openai/whisper-large-v3-turbo";
export const OPENAI_MODEL="gpt-6-luna";
export const OPENAI_FALLBACK="gpt-5.6-luna";
export const SOMALI_RULES=`SHARUUDAHA QORAALKA AF-SOOMAALIGA — follow ALL:
1. Af-Soomaali fasiix ah, dabiici ah (standard Somali as spoken by a good narrator). Translate the meaning, never word by word. Use only real Somali words and standard spelling; never invent a word.
2. Meaning, names, relationships and events never change. Keep the same name spelled the same way everywhere.
3. Nothing is removed and nothing is added: every sentence, detail, name and number in the source must appear.
4. Every number is written as correct Somali words, never digits (7 = toddoba, 17 = toddoba iyo toban, 70 = toddobaatan, 2026 = laba kun iyo lix iyo labaatan).
5. Foreign names, cities and countries are written as pronounced in Somali (Michael = Maykal, Chicago = Shikaago, Australia = Ostaraaliya).
6. Timestamps are timing only. Never put a time marker inside the spoken text.
7. Fixed spellings: subscribe = sabskaraayb, like (the button) = laayk, share = sheer, comment = koment, follow = foolow, link = liink, click = kilik, notification = nootifikeeshan. For subscribe say 'kanaalka sabskaraayb u saara' (plural) or 'u saar' (singular), never 'sabskaraayb u sameeya'.
8. Standard Somali only, never dialect forms: tiraahdaa / yiraahdaa / tiraahdo (never tidhaahda, yidhaahda, tidhaahdo). Plural subjects take plural verbs (bakayleyaal badan ayaa ka soo muuqdaan, dadku way u tagaan).
9. Every segment must read as complete sentences: never split one sentence across two timestamps, and open/close quotation marks inside the same segment. Foreign names are always phonetic (Jack = Jaak, Lily = Liila, Michael = Maykal).
Grammar: gender agreement is strict (haweeney/gabar = way, waxay, -tay; nin/wiil = wuu, wuxuu, -ay). Do not repeat the same noun in every sentence; use pronouns naturally. Family words: ayeeyo = grandmother, dumaashi = sister-in-law or brother-in-law's wife. No Arabic, Chinese or other non-Latin script. No leftover English sentences.`;
export function fixPrompt(script,instruction){return "Edit this Somali narration script following the user's instruction. Change only what the instruction requires; keep everything else, keep numbers written as Somali words, keep it one flowing script. Keep every [MM:SS] time marker exactly as it is, at the start of its paragraph; markers are timing only, never spoken. "+SOMALI_RULES+" Preserve those Somali phonetic spellings (sabskaraayb, laayk, sheer, koment, foolow, liink, kilik, nootifikeeshan) exactly; never revert them to English. Return ONLY a JSON object: {\"script\":\"the full edited script\"}.\nInstruction: "+instruction+"\nScript:\n"+script;}
export const hasForeignLeak=(t)=>/[\u0600-\u06FF\u0750-\u077F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0400-\u04FF\u0900-\u097F\u0590-\u05FF\u0E00-\u0E7F]/.test(String(t||""));
const GLOSS=[[/sabskaraayb u sameeya/gi,"sabskaraayb u saara"],[/sabskaraayb u samee\b/gi,"sabskaraayb u saar"],[/\bsubscribes?\b/gi,"sabskaraayb"],[/\bsubscribing\b/gi,"sabskaraayb"],[/\bsubscribed\b/gi,"sabskaraayb"],[/\blikes?\b/gi,"laayk"],[/\bshares?\b/gi,"sheer"],[/\bcomments?\b/gi,"koment"],[/\bfollows?\b/gi,"foolow"],[/\bfollowing\b/gi,"foolow"],[/\blinks?\b/gi,"liink"],[/\bclicks?\b/gi,"kilik"],[/\bnotifications?\b/gi,"nootifikeeshan"],[/\bporridge\b/gi,"boorash"]];
export function normalizeSomali(raw){let s=String(raw||"").trim();for(const[re,r]of GLOSS)s=s.replace(re,r);return s;}
export function isAllowedYouTube(raw){try{const u=new URL(String(raw||"").trim());return u.protocol==="https:"&&["youtube.com","www.youtube.com","m.youtube.com","youtu.be"].includes(u.hostname.toLowerCase());}catch{return false;}}
export const parseMMSS=(raw)=>{const p=String(raw||"").replace(/[\[\]()]/g,"").trim().split(":").map(n=>parseFloat(n)||0);return Math.max(0,Math.round(p.reduce((a,b)=>a*60+b,0)));};
export const fmtTag=(sec)=>{const t=Math.max(0,Math.round((sec||0)*10)),s=Math.floor(t/10),d=t%10;return `[${String(Math.floor(s/60)).padStart(2,"0")}:${String(s%60).padStart(2,"0")}${d?"."+d:""}]`;};
export const fmtMMSS=(sec)=>{const s=Math.max(0,Math.round(sec||0));return `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;};
export const b64urlEncode=(obj)=>{const bytes=new TextEncoder().encode(JSON.stringify(obj));let bin="";for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(bin).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");};
export const b64urlDecode=(s)=>{const bin=atob(s.replace(/-/g,"+").replace(/_/g,"/"));const bytes=Uint8Array.from(bin,c=>c.charCodeAt(0));return JSON.parse(new TextDecoder().decode(bytes));};
const busy=(code)=>{const e=new Error("AI-gu hadda waa buuxaa. Daqiiqad sug oo mar kale isku day."+(code?` (code ${code})`:""));e.status=503;return e;};
// One OpenAI JSON call (cheap current model, env override) + validation.
export async function generateJson(env,prompt,{validate,soft,maxTokens=16000}={}){
  if(!env.OPENAI_API_KEY)throw busy();
  const models=[env.OPENAI_MODEL||OPENAI_MODEL,OPENAI_FALLBACK].filter((m,i,a)=>m&&a.indexOf(m)===i);
  let lastErr=null,fallback=null,note="";
  for(const model of models){
    for(let attempt=0;attempt<3;attempt++){
      try{
        const res=await fetch("https://api.openai.com/v1/chat/completions",{
          method:"POST",
          headers:{"Content-Type":"application/json","Authorization":"Bearer "+env.OPENAI_API_KEY},
          body:JSON.stringify({model,messages:[{role:"system",content:"You answer with ONLY valid JSON, no markdown, no explanation."},{role:"user",content:prompt+note}],max_completion_tokens:maxTokens,response_format:{type:"json_object"}}),
        });
        if(!res.ok){lastErr=busy(res.status);if(res.status===429||res.status>=500){await new Promise(r=>setTimeout(r,[2000,4000,8000][attempt]||8000));continue;}break;}
        const data=await res.json();
        const raw=String(data?.choices?.[0]?.message?.content||"");
        const parsed=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/i,""));
        const problem=validate?validate(parsed):null;
        if(problem){lastErr=busy();await new Promise(r=>setTimeout(r,[2000,4000,8000][attempt]||8000));continue;}
        const weak=soft?soft(parsed):null;
        if(weak){fallback=parsed;note="\nYour previous answer had this problem, fix it: "+weak;continue;}
        return parsed;
      }catch{lastErr=busy();await new Promise(r=>setTimeout(r,[2000,4000,8000][attempt]||8000));}
    }
  }
  if(fallback)return fallback;
  throw lastErr??busy();
}
// Group raw timed pieces into 7-14s story beats.
export function groupSegments(pieces){
  // Event-based sync: sentence-level segments. A new segment starts
  // at each sentence end or after 5s, keeping the exact start time
  // of its first piece, so narration aligns to the event it describes
  // instead of a coarse 12s block.
  const segs=[];let cur=null;
  for(const p of pieces){
    const text=String(p.text||"").replace(/\s+/g," ").trim();if(!text)continue;
    const sec=Math.max(0,Number(p.sec)||0);
    const sentenceDone=cur&&/[.!?…]["'”’)]?$/.test(cur.text);
    if(!cur||sentenceDone||sec-cur.sec>=5){cur={sec,text};segs.push(cur);}
    else cur.text+=" "+text;
  }
  return segs.map(s=>({sec:Math.round(s.sec*10)/10,time:fmtTag(s.sec),text:s.text}));
}
