import { CORS, json, b64urlDecode } from "../_lib.js";
// DELETE /api/ai/upload/:id — remove the Gemini file after use/stop.
export async function onRequestDelete({ params, env }) {
  try {
    const { name } = b64urlDecode(params.id);
    if (env.GEMINI_API_KEY && /^files\/[\w-]+$/.test(name)) {
      await fetch(`https://generativelanguage.googleapis.com/v1beta/${name}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      }).catch(() => null);
    }
  } catch { /* already gone */ }
  return json({ ok: true });
}
export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}
