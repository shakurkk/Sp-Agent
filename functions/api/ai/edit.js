import {CORS,json,noAI,generateJson,fixPrompt,normalizeSomali,hasForeignLeak} from "./_lib.js";
// POST /api/ai/edit {script, instruction} -> {script} (OpenAI)
export async function onRequestPost({request,env}){
  if(!env.OPENAI_API_KEY)return noAI();
  let body;try{body=await request.json();}catch{return json({error:"Codsigu waa qaldan yahay."},400);}
  const script=String(body.script??"").slice(0,30000);
  const instruction=String(body.instruction??"").slice(0,2000);
  if(!script.trim()||!instruction.trim())return json({error:"Qoraal ama amar lama helin."},400);
  try{
    const out=await generateJson(env,fixPrompt(script,instruction),{validate:(o)=>{const t=String(o?.script||"").trim();return t.length<5||hasForeignLeak(t)?"bad":null;}});
    return json({script:normalizeSomali(out.script)});
  }catch(e){return json({error:e instanceof Error?e.message:"Wax-ka-beddelka qoraalka lama samayn karin."},e?.status||502);}
}
export async function onRequestOptions(){return new Response(null,{headers:CORS});}
