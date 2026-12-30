// SP AGENT server AI — Cloudflare Workers AI (env.AI binding).
// No API key anywhere: transcript by Whisper, Somali translation by
// Llama, both on the server. Visitors never enter a key or model.
export const CORS={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, POST, DELETE, OPTIONS","Access-Control-Allow-Headers":"Content-Type"};
export const json=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{...CORS,"Content-Type":"application/json","Cache-Control":"no-store"}});
export const noAI=()=>json({ready:false,error:"Turjumaadda server-ka wali lama diyaarin. Mar kale isku day."},503);
export const WHISPER="@cf/openai/whisper-large-v3-turbo";
export const LLAMA="@cf/meta/llama-3.3-70b-instruct-fp8-fast";
export const LLAMA_FALLBACK="@cf/meta/llama-3.1-8b-instruct-fp8";
export const SOMALI_RULES=`AF-SOOMAALI SAX AH IYO DHAWAAQ — follow ALL of these rules:
1. Use fluent, correct, natural Af-Soomaali (fasiix ah, sax ah oo dabiici u dhigan).
2. Write foreign people's names, cities and countries the way they are pronounced in Somali; never leave them in English spelling.
3. Examples: Michael → Maykal, Australia → Ostaraaliya, Chicago → Shikaago.
4. Write ALL numbers as Somali words; never use digit numbers.
5. Keep every number's exact value. Seven years = toddoba sano, never toddobaatan sano.
6. Do not change the story's meaning, the names, the relationships between people, or the events.
7. Do not translate word by word. Translate the exact meaning in beautiful, natural Somali speech.
8. Before delivering the script, re-read it and correct every grammar, spelling and meaning error.
9. Preserve the timestamps and the order of events so the voice and the video stay in sync. Timestamps are timing only, never spoken words.
10. The final script must be ready to be turned directly into a Somali voice (Muuse/Ubax TTS).
11. Keep one fixed pronunciation glossary, so editing never reverts these words to English: subscribe → sabskaraayb, like → laayk, share → sheer, comment → koment, follow → foolow, link → liink, click → kilik, notification → nootifikeeshan. Never revert these spellings to English or to a stiff translation.
12. Family roles exact: adoptive parents=waalidka soo korsaday, biological parents=waalidka dhabta ah, adoptive sister=walaasheed ay la korsatay, sister-in-law=dumaashi, clan/village elder=odaygii reerka, older brother=walaalkeed ka weyn, grandmother=ayeeyadeed. Pronouns: he=wuxuu, she=waxay, her mother=hooyadeed, their home=gurigooda.
13. Concrete: porridge=boorash (never caano), steamed bread=rooti uumi lagu kariyay, sweet water=biyo macaan, pig farm=beer doofaarro, vaccine/injection=cirbad ama talaal (never toogasho), despise=quudhsan (never qoomameyn), be moved=qiirootay, good appetite=rabitaan cunto oo wanaagsan.
14. Gender agreement strict: feminine (gabadh,hooyo,ayeeyo,dumaashi,haweenay,walaashii)=waxay/way/iyadu/markii ay/-tay; masculine (aabbe,wiil,walaalkeed,nin,oday)=wuxuu/wuu/isagu/markii uu/-ay. Never repeat gabadhii yarayd/aabbaha every sentence; use pronouns. Spelling consistent: aabbaha/aabbuhu/aabbihii, yarayd, raalli-gelin. Never invent garbled words; natural storytelling, no stiff literal translation, no non-Somali script.`;
export function fixPrompt(script,instruction){return "Edit this Somali narration script following the user's instruction. Change only what the instruction requires; keep everything else, keep numbers written as Somali words, keep it one flowing script. Keep every [MM:SS] time marker exactly as it is, at the start of its paragraph; markers are timing only, never spoken. "+SOMALI_RULES+" Preserve those Somali phonetic spellings (sabskaraayb, laayk, sheer, koment, foolow, liink, kilik, nootifikeeshan) exactly; never revert them to English. Return ONLY a JSON object: {\"script\":\"the full edited script\"}.\nInstruction: "+instruction+"\nScript:\n"+script;}
export const hasForeignLeak=(t)=>/[\u0600-\u06FF\u0750-\u077F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0400-\u04FF\u0900-\u097F\u0590-\u05FF\u0E00-\u0E7F]/.test(String(t||""));
const GLOSS=[[/\bsubscribes?\b/gi,"sabskaraayb"],[/\bsubscribing\b/gi,"sabskaraayb"],[/\bsubscribed\b/gi,"sabskaraayb"],[/\blikes?\b/gi,"laayk"],[/\bshares?\b/gi,"sheer"],[/\bcomments?\b/gi,"koment"],[/\bfollows?\b/gi,"foolow"],[/\bfollowing\b/gi,"foolow"],[/\blinks?\b/gi,"liink"],[/\bclicks?\b/gi,"kilik"],[/\bnotifications?\b/gi,"nootifikeeshan"],[/\bporridge\b/gi,"boorash"]];
export function normalizeSomali(raw){let s=String(raw||"").trim();for(const[re,r]of GLOSS)s=s.replace(re,r);return s;}
export function isAllowedYouTube(raw){try{const u=new URL(String(raw||"").trim());return u.protocol==="https:"&&["youtube.com","www.youtube.com","m.youtube.com","youtu.be"].includes(u.hostname.toLowerCase());}catch{return false;}}
export const parseMMSS=(raw)=>{const p=String(raw||"").replace(/[\[\]()]/g,"").trim().split(":").map(n=>parseFloat(n)||0);return Math.max(0,Math.round(p.reduce((a,b)=>a*60+b,0)));};
export const fmtTag=(sec)=>{const s=Math.max(0,Math.floor(sec||0));return `[${String(Math.floor(s/60)).padStart(2,"0")}:${String(s%60).padStart(2,"0")}]`;};
export const fmtMMSS=(sec)=>{const s=Math.max(0,Math.round(sec||0));return `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;};
export const b64urlEncode=(obj)=>{const bytes=new TextEncoder().encode(JSON.stringify(obj));let bin="";for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(bin).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");};
export const b64urlDecode=(s)=>{const bin=atob(s.replace(/-/g,"+").replace(/_/g,"/"));const bytes=Uint8Array.from(bin,c=>c.charCodeAt(0));return JSON.parse(new TextDecoder().decode(bytes));};
const busy=()=>{const e=new Error("AI-gu hadda waa buuxaa. Daqiiqad sug oo mar kale isku day.");e.status=503;return e;};
// One Llama JSON call with fallback model + validation.
export async function generateJson(env,prompt,{validate,maxTokens=4096}={}){
  let lastErr=null;
  for(const model of [LLAMA,LLAMA_FALLBACK]){
    try{
      const out=await env.AI.run(model,{messages:[{role:"system",content:"You answer with ONLY valid JSON, no markdown, no explanation."},{role:"user",content:prompt}],max_tokens:maxTokens,temperature:0.2});
      const raw=typeof out?.response==="string"?out.response:JSON.stringify(out?.response??"");
      const parsed=JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/i,""));
      const problem=validate?validate(parsed):null;
      if(problem){lastErr=busy();continue;}
      return parsed;
    }catch{lastErr=busy();}
  }
  throw lastErr??busy();
}
// Group raw timed pieces into 7-14s story beats.
export function groupSegments(pieces){
  const segs=[];let cur=null;
  for(const p of pieces){
    const text=String(p.text||"").replace(/\s+/g," ").trim();if(!text)continue;
    const sec=Math.max(0,Number(p.sec)||0);
    if(!cur||sec-cur.sec>=12){cur={sec,text};segs.push(cur);}
    else cur.text+=" "+text;
  }
  return segs.map(s=>({sec:Math.floor(s.sec),time:fmtTag(s.sec),text:s.text}));
}
