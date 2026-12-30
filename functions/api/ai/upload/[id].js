import {CORS,json} from "../_lib.js";
// DELETE /api/ai/upload/:id — nothing is stored server-side.
export async function onRequestDelete(){return json({ok:true});}
export async function onRequestOptions(){return new Response(null,{headers:CORS});}
