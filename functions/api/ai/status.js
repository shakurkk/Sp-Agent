import { CORS, json } from "./_lib.js";
// GET /api/ai/status — ready only when the server secret exists.
export async function onRequestGet({ env }) {
  return json({ ready: Boolean(env.GEMINI_API_KEY) });
}
export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}
