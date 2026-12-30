import {
  CORS, json, noKey, b64urlDecode, generateStream,
  transcriptPrompt, translatePrompt, partialScriptFromJson, extractScript,
} from "./_lib.js";
// POST /api/ai/translate {url|uploadId, durationSec} — SSE:
// data: {note} / {partial} / {done,script,durationSec} / {error}.
// Transcript first, then the Somali translation of the transcript.
const YOUTUBE_RE = /^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch\?|shorts\/|live\/|embed\/)|youtu\.be\/)/i;
export async function onRequestPost({ request, env }) {
  if (!env.GEMINI_API_KEY) return noKey();
  let body;
  try { body = await request.json(); } catch { return json({ error: "Codsigu waa qaldan yahay." }, 400); }
  const durationSec = Number(body.durationSec) || 0;
  let part;
  if (body.uploadId) {
    try {
      const f = b64urlDecode(body.uploadId);
      part = { fileData: { mimeType: f.mimeType || "video/mp4", fileUri: f.uri } };
    } catch { return json({ error: "Faylka lama helin. Mar kale soo geli." }, 400); }
  } else if (body.url && YOUTUBE_RE.test(body.url)) {
    part = { fileData: { mimeType: "video/mp4", fileUri: body.url } };
  } else {
    return json({ error: "Linkigan lama akhrin karo. Faylka muqaalka soo geli." }, 400);
  }
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
      try {
        send({ note: "AI-ga ayaa muuqaalka daawanaya oo qoraalka asalka ah soo saaraya…" });
        const transcript = await generateStream(env, [part, { text: transcriptPrompt(durationSec) }]);
        if (!transcript.trim()) throw new Error("Qoraal lama helin. Isku day mar kale.");
        send({ note: "Hadda Af-Soomaali ayaa loo turjumayaa…" });
        let lastPartial = "";
        const raw = await generateStream(
          env,
          [{ text: translatePrompt(transcript, durationSec) }],
          async (rawSoFar) => {
            const partial = partialScriptFromJson(rawSoFar);
            if (partial && partial !== lastPartial) {
              lastPartial = partial;
              send({ partial });
            }
          },
        );
        const { script, duration } = extractScript(raw);
        send({ done: true, script, durationSec: duration || durationSec || 0 });
      } catch (e) {
        send({ error: e instanceof Error ? e.message : "Turjumaadda lama dhammaystiri karin. Mar kale isku day." });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { ...CORS, "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
  });
}
export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}
