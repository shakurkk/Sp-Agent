import {CORS,json} from "./_lib.js";
// GET /api/ai/status — ready only when the Workers AI binding exists.
export async function onRequestGet({env}){return json({ready:Boolean(env.AI)});}
export async function onRequestOptions(){return new Response(null,{headers:CORS});}
