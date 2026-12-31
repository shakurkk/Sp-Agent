import {CORS,json} from "./_lib.js";
// GET /api/ai/status — ready when Whisper binding + OpenAI secret exist.
export async function onRequestGet({env}){return json({ready:Boolean(env.AI&&env.OPENAI_API_KEY)});}
export async function onRequestOptions(){return new Response(null,{headers:CORS});}
