// SP AGENT server AI — Cloudflare Pages Functions (SPNo-api logic).
// The Gemini key lives ONLY here, as the Pages secret
// GEMINI_API_KEY (Settings -> Variables and Secrets). Visitors never
// see or enter a key: no Key button, no key sheet, no fallback.
// Flow: transcript first (exact words + [MM:SS] times), then the
// Somali translation of that transcript — never word-by-word, never
// shortened, nothing removed or added.
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
export const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
export const noKey = () =>
  json({ ready: false, error: "Turjumaadda server-ka wali lama diyaarin. Mar kale isku day." }, 503);

const GEMINI_API = "https://generativelanguage.googleapis.com";
// Server model order: env override first, then flash fallbacks. A
// busy/quota/missing model moves to the next; the visitor sees none
// of this, only short Somali notes.
const models = (env) =>
  [env.GEMINI_MODEL, "gemini-flash-latest", "gemini-2.5-flash", "gemini-2.5-flash-lite"]
    .filter(Boolean)
    .filter((m, i, a) => a.indexOf(m) === i);

export const SOMALI_RULES = `AF-SOOMAALI SAX AH IYO DHAWAAQ — follow ALL of these rules:
1. Use fluent, correct, natural Af-Soomaali (fasiix ah, sax ah oo dabiici u dhigan).
2. Write foreign people's names, cities and countries the way they are pronounced in Somali; never leave them in English spelling.
3. Examples: Michael → Maykal, Australia → Ostaraaliya, Chicago → Shikaago.
4. Write ALL numbers as Somali words; never use digit numbers.
5. Keep every number's exact value. Seven years = toddoba sano, never toddobaatan sano.
6. Do not change the story's meaning, the names, the relationships between people, or the events.
7. Do not translate word by word. Translate the exact meaning in beautiful, natural Somali speech.
8. Before delivering the script, re-read it and correct every grammar, spelling and meaning error.
9. Preserve the timestamps and the order of events so the voice and the video stay in sync.
10. The final script must be ready to be turned directly into a Somali voice (Muuse/Ubax TTS).
11. Keep one fixed pronunciation glossary, so editing never reverts these words to English: subscribe → sabskaraayb, like → laayk, share → sheer, comment → koment, follow → foolow, link → liink, click → kilik, notification → nootifikeeshan. Never revert these spellings to English or to a stiff translation.`;

export function transcriptPrompt(durationSec) {
  const dur = durationSec > 0 ? ` The video is about ${Math.round(durationSec)} seconds long.` : "";
  return `Watch and listen to the ENTIRE video from beginning to end.${dur}
Write the exact transcript of everything spoken, in its original language, in order.
Rules:
- Every paragraph MUST start with the exact video time where that speech begins, as [MM:SS], e.g. [00:00], [00:09]. Times must increase.
- Paragraphs of 5 to 15 seconds of video, separated by a blank line.
- Keep names, numbers, dates and facts exact. Do not summarize, skip, or invent anything. Nothing left out, nothing added.
- If a part has no speech, briefly describe in [brackets] what is happening on screen at that time, with its [MM:SS] time.
- No headings, no speaker labels, no comments.
Return ONLY the transcript text.`;
}

export function translatePrompt(transcript, durationSec) {
  const target = durationSec > 0
    ? `The video is about ${Math.round(durationSec)} seconds long. The narration must cover all of it, about ${Math.round(durationSec * 3)} Somali words in total.`
    : "The narration must cover the whole video length.";
  return `You are a professional video translator, Somali language expert and documentary scriptwriter.
Below is the exact transcript of a video, with [MM:SS] times. Translate it into ONE complete, accurate, natural Somali narration script (sheeko Af-Soomaali fasiix ah oo isku xiran) ready to be read aloud as a voice-over.
Rules:
${SOMALI_RULES}
- Follow the exact order of events. Do not summarize, skip, or invent anything. Nothing left out, nothing added.
- Clear, natural Af-Soomaali with simple words and short sentences, as a native speaker writes.
- Storytelling narration; turn dialogue into third person where possible; avoid repetitive "wuxuu yiri".
- NUMBERS: keep the exact value, never change the size of a number. seven = toddoba, seventeen = toddoba iyo toban, seventy = toddobaatan, seven hundred = toddoba boqol.
- CONCRETE WORDS: translate food and everyday things exactly, never swap in a similar item. porridge = boorash (never caano), bread = rooti, meat = hilib, soup = maraq, rice = bariis, milk = caano.
- WHO DOES WHAT: keep every person's role the same from start to end (mother, father, sister, brother, grandmother, sister-in-law = dumaashi, clan leader = odaygii reerka). Never mix up who acts or speaks.
- FEELINGS: keep the exact feeling. despise/look down on = quudhsan (not qoomameyn), be touched/moved = qiirootay, hesitate = ka labalabayn.
- NATURAL SOMALI: write the way a native storyteller speaks, not word-for-word. No literal calques, no stiff phrases.
- No English next to Somali, no translator comments, no headings, no speaker labels.
- One flowing story split into paragraphs, separated by a blank line. EVERY paragraph MUST start with the same [MM:SS] time as the transcript paragraph it translates. Times must increase.
- Aim for about 3 Somali words per second in each paragraph.
- ${target}
Review twice for missing information, wrong translation, spelling and order before answering.
Return ONLY a JSON object: {"duration":"MM:SS","script":"the full Somali narration"} where duration is the total length of the video.

Transcript:
${transcript}`;
}

export function fixPrompt(script, instruction) {
  return (
    "Edit this Somali narration script following the user's instruction. Change only what the " +
    "instruction requires; keep everything else, keep numbers written as Somali words, keep it " +
    "one flowing script. Keep every [MM:SS] time marker exactly as it is, at the start of its paragraph. " +
    SOMALI_RULES +
    " Preserve those Somali phonetic spellings (sabskaraayb, laayk, sheer, koment, foolow, liink, kilik, nootifikeeshan) exactly; " +
    'never revert them to English or to a stiff translation. Return ONLY a JSON object: {"script":"the full edited script"}.\n' +
    "Instruction: " + instruction + "\nScript:\n" + script
  );
}

// Script-so-far inside a still-streaming JSON answer.
export function partialScriptFromJson(raw) {
  const trimmed = raw.trimStart();
  if (!trimmed) return "";
  if (!trimmed.startsWith("{")) return trimmed.replace(/^```(json)?\s*/i, "");
  const keyIdx = raw.indexOf('"script"');
  if (keyIdx < 0) return "";
  let i = raw.indexOf(":", keyIdx + 8);
  if (i < 0) return "";
  i++;
  while (i < raw.length && /\s/.test(raw[i])) i++;
  if (raw[i] !== '"') return "";
  i++;
  const escapes = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", '"': '"', "\\": "\\", "/": "/" };
  let out = "";
  while (i < raw.length) {
    const c = raw[i];
    if (c === '"') break;
    if (c === "\\") {
      const n = raw[i + 1];
      if (n === undefined) break;
      if (n === "u") {
        const hex = raw.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      out += escapes[n] ?? n;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

export function extractScript(raw) {
  const text = String(raw ?? "").trim().replace(/^```(json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    const obj = JSON.parse(text);
    const script = String(obj.script ?? obj.text ?? "").trim();
    if (script) {
      const parts = String(obj.duration ?? "").split(":").map((x) => parseFloat(x) || 0);
      const duration = parts.reduce((a, b) => a * 60 + b, 0);
      return { script, duration: duration > 10 ? duration : undefined };
    }
  } catch { /* plain text answer */ }
  if (text) return { script: text };
  throw new Error("Qoraal lama helin. Isku day mar kale.");
}

const busyError = () => {
  const e = new Error("AI-gu hadda waa buuxaa. Daqiiqad sug oo mar kale isku day.");
  e.status = 503;
  return e;
};

// One streaming Gemini call with model fallback. onPartial receives
// the raw text-so-far; returns the full raw text.
export async function generateStream(env, parts, onPartial) {
  let lastErr = null;
  for (const model of models(env)) {
    let res;
    try {
      res = await fetch(
        `${GEMINI_API}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: JSON.stringify({ contents: [{ role: "user", parts }] }),
        },
      );
    } catch {
      lastErr = busyError();
      continue;
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      if ([400, 401, 403].includes(res.status) && /api key|API_KEY/i.test(text)) {
        const e = new Error("Turjumaadda server-ka wali lama diyaarin. Mar kale isku day.");
        e.status = 503;
        throw e;
      }
      if (res.status === 400) {
        const e = new Error("Linkiga ama faylka lama akhrin karin. Faylka muqaalka soo geli.");
        e.status = 400;
        throw e;
      }
      lastErr = busyError(); // 404/429/500/503: next model
      continue;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "", raw = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          nl = buf.indexOf("\n");
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const ev = JSON.parse(payload);
            const text = (ev.candidates?.[0]?.content?.parts ?? [])
              .map((p) => p.text ?? "")
              .join("");
            if (text) {
              raw += text;
              if (onPartial) await onPartial(raw);
            }
          } catch { /* partial SSE line */ }
        }
      }
    } catch {
      if (raw.trim()) return raw;
      lastErr = busyError();
      continue;
    }
    if (raw.trim()) return raw;
    lastErr = busyError();
  }
  throw lastErr ?? busyError();
}

export const b64urlEncode = (obj) =>
  btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const b64urlDecode = (s) =>
  JSON.parse(atob(s.replace(/-/g, "+").replace(/_/g, "/")));
