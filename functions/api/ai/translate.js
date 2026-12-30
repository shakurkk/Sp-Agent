import {
  CORS, json, noKey, b64urlDecode, generateJson, SOMALI_RULES,
  normalizeSomali, hasForeignLeak, isAllowedYouTube, parseMMSS, fmtTag, fmtMMSS,
} from "./_lib.js";
// POST /api/ai/translate {url|uploadId, durationSec} — SSE stage/progress/note/partial/done.
// SPNo-api 3 stages: 1 transcript segments, 2 batch Somali translation
// (12/batch, 3 concurrent, full context), 3 polish proofread (non-fatal).
export async function onRequestPost({ request, env }) {
  if (!env.GEMINI_API_KEY) return noKey();
  let body;
  try { body = await request.json(); } catch { return json({ error: "Codsigu waa qaldan yahay." }, 400); }
  const durationSec = Number(body.durationSec) || 0;
  let part, uploadName = null;
  if (body.uploadId) {
    try {
      const f = b64urlDecode(body.uploadId);
      part = { fileData: { mimeType: f.mimeType || "video/mp4", fileUri: f.uri } };
      uploadName = f.name || null;
    } catch { return json({ error: "Faylka lama helin. Mar kale soo geli." }, 400); }
  } else if (body.url && isAllowedYouTube(body.url)) {
    part = { fileData: { mimeType: "video/mp4", fileUri: body.url.trim() } };
  } else if (body.url) {
    return json({ error: "Linkigan lama akhrin karo. Fadlan soo geli faylka muuqaalka." }, 400);
  } else {
    return json({ error: "Soo geli muuqaal ama link." }, 400);
  }
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => { try { controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch {} };
      const keepalive = setInterval(() => { try { controller.enqueue(enc.encode(": keepalive\n\n")); } catch {} }, 6000);
      try {
        // Stage 1: exact timestamped transcript segments
        send({ stage: "transcript", progress: 12, note: "Transcript-ka muuqaalka ayaa si sax ah loo soo saarayaa…" });
        const durHint = durationSec > 0
          ? `The video is ${Math.round(durationSec)} seconds (${fmtMMSS(durationSec)}) long. Cover from 00:00 all the way to ${fmtMMSS(Math.max(0, durationSec - 5))}.`
          : "Cover the ENTIRE narration from 00:00 to the VERY END.";
        const txPrompt = `You are an expert transcriptionist. Transcribe ALL spoken dialogue/narration in the ORIGINAL language accurately from the very beginning to the VERY END. ${durHint}
Rules: every sentence in exact chronological order; do NOT translate yet; do NOT summarize or skip the ending; if no speech, briefly describe on-screen action chronologically; group into story beats of roughly 7 to 14 seconds; each segment exact starting timestamp "MM:SS".
Return ONLY valid JSON: {"duration":"MM:SS","language":"original language","segments":[{"time":"00:00","text":"exact transcript"}]}`;
        const tx = await generateJson(env, [part, { text: txPrompt }], {
          task: "audio", timeoutMs: 28000,
          validate: (o) => {
            if (!o || !Array.isArray(o.segments) || !o.segments.length) return "empty";
            if (o.segments.map(s => String(s?.text || "")).join(" ").trim().length < 10) return "short";
            if (durationSec >= 45 && o.segments.length < 2) return "incomplete";
            return null;
          },
        });
        const rawSegments = tx.segments
          .map(s => ({ sec: parseMMSS(s?.time || "0:00"), text: String(s?.text || "").trim() }))
          .filter(s => s.text)
          .sort((a, b) => a.sec - b.sec)
          .map(s => ({ ...s, time: fmtTag(s.sec) }));
        if (rawSegments.length) { rawSegments[0].sec = 0; rawSegments[0].time = "[00:00]"; }
        const totalDur = durationSec > 0 ? durationSec
          : parseMMSS(tx.duration || "0:00") || ((rawSegments.at(-1)?.sec || 0) + 10);

        // Stage 2: parallel batch translation with full context
        send({ stage: "translate", progress: 38, note: `Qoraalka Af-Soomaali ayaa loo turjumayaa (${rawSegments.length} qaybood)…` });
        const context = rawSegments.map(s => `${s.time} ${s.text}`).join("\n").slice(0, 6000);
        const batches = [];
        for (let i = 0; i < rawSegments.length; i += 12) batches.push({ start: i, items: rawSegments.slice(i, i + 12) });
        const translated = new Array(rawSegments.length);
        let doneBatches = 0;
        const oneBatch = async ({ start, items }) => {
          const input = items.map((s, k) => ({ id: k + 1, time: s.time, source: s.text }));
          const prompt = `You are SP AGENT, a master Somali Movie Recap translator and native storyteller.\n${SOMALI_RULES}\nFULL STORY CONTEXT (names, gender, family roles stay exact):\n${context}\nTASK: Translate EVERY item into fluent, accurate, natural Af-Soomaali narration. Return EXACTLY ${items.length} items, same order, matching id and time. Do NOT merge, skip, summarize or drop any sentence. Natural flowing voice-over, never repeat same noun every sentence. Gender agreement every verb/pronoun. NEVER Arabic/English sentences/Chinese/invented words.\nINPUT: ${JSON.stringify(input)}\nReturn ONLY valid JSON: {"items":[{"id":1,"time":"[00:00]","somali":"..."}]}`;
          const out = await generateJson(env, [{ text: prompt }], {
            task: "text", timeoutMs: 20000,
            validate: (o) => {
              if (!o || !Array.isArray(o.items) || o.items.length !== items.length) return "count";
              for (const it of o.items) {
                const t = String(it?.somali || "").trim();
                if (t.length < 3 || hasForeignLeak(t)) return "bad item";
              }
              return null;
            },
          });
          items.forEach((s, k) => {
            translated[start + k] = { time: s.time, sec: s.sec, text: normalizeSomali(String(out.items[k]?.somali || "").replace(/^\s*\[\d{1,2}:\d{2}\]\s*/, "")) };
          });
          doneBatches++;
          send({
            stage: "translate",
            progress: 38 + Math.round((doneBatches / batches.length) * 46),
            note: `Turjumaadda Af-Soomaali: qaybta ${doneBatches}/${batches.length} waa diyaar…`,
            partial: translated.filter(Boolean).map(s => `${s.time} ${s.text}`).join("\n\n"),
          });
        };
        for (let i = 0; i < batches.length; i += 3) await Promise.all(batches.slice(i, i + 3).map(oneBatch));

        // Stage 3: polish proofread (non-fatal)
        send({ stage: "polish", progress: 88, note: "Naxwaha iyo fasiixnimada Af-Soomaaliga ayaa la hubinayaa…" });
        let finalSegments = translated;
        try {
          const draft = translated.map((s, i) => ({ id: i + 1, time: s.time, somali: s.text }));
          const prompt = `You are a strict native Somali language editor proofreading a Movie Recap narration. Fix EVERY grammar, gender-agreement, spelling and awkward-word error WITHOUT deleting information or changing meaning: feminine waxay/way/markii ay/-tay, masculine wuxuu/wuu/markii uu/-ay; replace garbled/invented/literal words with natural everyday Somali; reduce repetition of Gabadhii yarayd/Aabbaha with pronouns; consistent spelling (aabbaha, yarayd, raalli-gelin); keep numbers as Somali words, exact family roles, concrete animals/foods/ages (never generalize doofaarro to xoolo; young woman=gabadh dhalinyaro ah), exact glossary spellings. Return EXACTLY ${draft.length} items, same id/time order, no non-Somali script.\nDRAFT: ${JSON.stringify(draft)}\nReturn ONLY valid JSON: {"items":[{"id":1,"time":"[00:00]","somali":"..."}]}`;
          const out = await generateJson(env, [{ text: prompt }], {
            task: "text", timeoutMs: 22000,
            validate: (o) => {
              if (!o || !Array.isArray(o.items) || o.items.length !== draft.length) return "count";
              for (const it of o.items) { const t = String(it?.somali || "").trim(); if (t.length < 3 || hasForeignLeak(t)) return "bad"; }
              return null;
            },
          });
          finalSegments = translated.map((s, i) => ({ ...s, text: normalizeSomali(String(out.items[i]?.somali || s.text).replace(/^\s*\[\d{1,2}:\d{2}\]\s*/, "")) }));
        } catch { /* keep stage-2 translation */ }

        const script = finalSegments.map(s => `${s.time} ${s.text}`).join("\n\n");
        send({ stage: "done", progress: 100, done: true, duration: fmtMMSS(totalDur), durationSec: totalDur, script, segments: finalSegments });
        try { controller.enqueue(enc.encode("data: [DONE]\n\n")); } catch {}
      } catch (e) {
        send({ error: e?.status === 429 ? "Adeegga AI-ga hadda wuu mashquulsan yahay. Daqiiqad sug oo mar kale isku day." : (e instanceof Error && e.message.length <= 120 ? e.message : "Turjumaadda lama dhammaystiri karin. Mar kale isku day.") });
      } finally {
        clearInterval(keepalive);
        if (uploadName) fetch(`https://generativelanguage.googleapis.com/v1beta/${uploadName}`, { method: "DELETE", headers: { "x-goog-api-key": env.GEMINI_API_KEY } }).catch(() => {});
        try { controller.close(); } catch {}
      }
    },
  });
  return new Response(stream, { headers: { ...CORS, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" } });
}
export async function onRequestOptions() { return new Response(null, { headers: CORS }); }
