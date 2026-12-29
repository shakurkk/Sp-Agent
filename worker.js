// SP AGENT voice — Cloudflare Worker (free tier), same origin.
// Why: Microsoft Edge TTS refuses browser WebSockets whose
// User-Agent is plain Chrome (403 Forbidden, verified 2026-12-29);
// browsers cannot set that header. This function opens the same
// WebSocket with an Edge User-Agent and returns the MP3, so the
// site works in Chrome and Edge. POST {text, voice}.
const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
const rol16 = (x) => ((x << 16) | (x >>> 16)) | 0;
const hexOf = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
async function sha256(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(total); let off = 0;
  for (const p of parts) { all.set(p, off); off += p.length; }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", all));
}
async function gecV2() {
  let secs = Math.floor(Date.now() / 1000) + 11644473600; secs -= secs % 300;
  const enc = new TextEncoder();
  const data = enc.encode(`${BigInt(secs) * 10000000n}${EDGE_TOKEN}`);
  const prefix = enc.encode("Copyright (C) Microsoft Corporation. All rights reserved.");
  const sha = await sha256([prefix, data]);
  const sv = new DataView(sha.buffer, sha.byteOffset, sha.byteLength);
  const keyA = (sv.getInt32(0, true) | 1) | 0, keyB = (sv.getInt32(4, true) | 1) | 0;
  const factors = [Math.imul(keyA, 0x82893933), Math.imul(keyB, 0x82893933)];
  const coeff = [[0xe82e91b1,0xb32700d0],[0x44de24c6,0x88dff51d],[0x3beb65bc,0x29514038],[0xc89c5933,0xb328cbdf],[0x8d1ec211,0xd405b4d5],[0x314ef5d5,0x26e55f3c],[0xe92491b1,0x607801c6],[0xf0a5b9d5,0x82b2c1fb],[0x06064cf3,0xfa51a3da],[0xda79fa60,0x207cc464],[0xbed20560,0x3c3c74f3],[0x89f9c9f8,0xd2d14b61],[0x35fa38c6,0xbb04a2c1],[0xcb49e3c6,0xc5626167]];
  const terms = [], offsets = [];
  coeff.forEach(([c, o], i) => { terms.push(Math.imul(c | 0, factors[i % 2])); offsets.push(o | 0); });
  const words = (Math.ceil((data.length + 1) / 8) * 8) / 4;
  for (let i = 0; i < words; i++) {
    let word = 0;
    for (let j = 0; j < 4; j++) { const idx = i * 4 + j - 1; if (idx >= 0 && idx < data.length) word |= data[idx] << (8 * j); }
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB);
    let o = Math.imul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db);
    if (i === 0) { term = (term + Math.imul(0xf2f90b1a, factors[0])) | 0; o = (o + 0x0b1a0000) | 0; }
    terms.push(term); offsets.push(o);
  }
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0;
  for (let i = 0; i + 1 < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1];
    let q = Math.imul(rol16((offsets[i] + x) | 0), 0x76f50f34);
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) | 0)) | 0;
    q = Math.imul(rol16((offsets[i + 1] + y) | 0), 0x1881ce3c);
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) | 0; swapAcc = (swapAcc + swapLast) | 0;
    state = (Math.imul(state, keyA) + x) | 0;
    state = Math.imul(rol16(state), 0xcf98b111); state = Math.imul(rol16(state), 0x87085b9f);
    state = Math.imul(rol16(state), 0x12ceb96d); state = Math.imul(rol16(state), 0x257e1d83);
    acc = (acc + state) | 0;
    let t = (Math.imul(state, keyB) + y) | 0;
    t = Math.imul(rol16(t), 0xa27416f5); t = Math.imul(rol16(t), 0xd38396ff);
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89)), 0xbfa49f69);
    acc = (acc + state) | 0;
  }
  const cs = new Uint8Array(8); const cv = new DataView(cs.buffer);
  cv.setInt32(0, (swapLast ^ state) | 0, true); cv.setInt32(4, (swapAcc ^ acc) | 0, true);
  return `${hexOf(cs)}-${hexOf(sha)}`;
}
const escXml = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const EDGE_UA_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.4283.45";
const EDGE_UA_ANDROID = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36 EdgA/143.0.3650.75";
const cleanDiag = (s) => String(s || "").replaceAll(EDGE_TOKEN, "…").replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
async function attempt(label, url, headers, text, voice) {
  let resp;
  try { resp = await fetch(url, { headers }); }
  catch (e) { throw new Error(`${label}:fetch-${cleanDiag(e?.message) || "error"}`); }
  const ws = resp.webSocket;
  if (!ws) {
    let snippet = "";
    try { snippet = cleanDiag(await resp.text()); } catch {}
    throw new Error(`${label}:upstream-${resp.status}${snippet ? ":" + snippet : ""}`);
  }
  // Workers compat >= 2026-03-17 delivers binary frames as Blob by
  // default; without this every audio frame was silently dropped and
  // synthesis ended with "no audio" (the live 502). Blob frames are
  // also handled below in case binaryType is ignored.
  try { ws.binaryType = "arraybuffer"; } catch {}
  ws.accept();
  const pending = [];
  return await new Promise((resolve, reject) => {
    let settled = false;
    const fail = (msg) => { if (!settled) { settled = true; clearTimeout(timer); try { ws.close(); } catch {} reject(new Error(`${label}:${msg}`)); } };
    const finish = async () => {
      if (settled) return; settled = true; clearTimeout(timer);
      try {
        const parts = (await Promise.all(pending)).filter(Boolean);
        const audio = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
        let at = 0; for (const c of parts) { audio.set(c, at); at += c.length; }
        try { ws.close(); } catch {}
        audio.length ? resolve(audio) : reject(new Error(`${label}:no-audio(frames=${pending.length})`));
      } catch (e) { reject(new Error(`${label}:decode-${cleanDiag(e?.message) || "error"}`)); }
    };
    const timer = setTimeout(() => fail(`timeout(frames=${pending.length})`), 20000);
    ws.addEventListener("message", (e) => {
      if (typeof e.data === "string") {
        if (e.data.includes("Path:turn.end")) finish();
      } else {
        pending.push((async () => {
          const buf = e.data instanceof Blob ? new Uint8Array(await e.data.arrayBuffer()) : new Uint8Array(e.data);
          if (buf.length > 2) { const hl = (buf[0] << 8) | buf[1]; if (2 + hl < buf.length) return buf.slice(2 + hl); }
          return null;
        })());
      }
    });
    ws.addEventListener("close", (e) => { pending.length ? finish() : fail(`closed-${e?.code || 0}${e?.reason ? ":" + cleanDiag(e.reason) : ""}`); });
    ws.addEventListener("error", () => fail("ws-error"));
    try {
      const ts = new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");
      ws.send(`X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":false,"wordBoundaryEnabled":false},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`);
      const vname = voice === "dumar" ? "UbaxNeural" : "MuuseNeural";
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='so-SO'><voice name='Microsoft Server Speech Text to Speech Voice (so-SO, ${vname})'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escXml(text)}</prosody></voice></speak>`;
      ws.send(`X-RequestId:${crypto.randomUUID().replaceAll("-", "")}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`);
    } catch (e) { fail(`send-${cleanDiag(e?.message) || "error"}`); }
  });
}
async function synthesize(text, voice) {
  const gec = await gecV2();
  const muid = crypto.randomUUID().replaceAll("-", "").toUpperCase();
  const conn = () => crypto.randomUUID().replaceAll("-", "");
  const v2 = () => `https://api.msedgeservices.com/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${EDGE_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=2-155.0.4283.45&ConnectionId=${conn()}`;
  const attempts = [
    // Desktop Edge UA matching the 155 token version + read-aloud origin.
    ["v2-edge", v2(), { Upgrade: "websocket", "User-Agent": EDGE_UA_DESKTOP, Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold", Cookie: `muid=${muid};` }],
    // Android Edge UA + site origin (proven from a browser earlier).
    ["v2-edga", v2(), { Upgrade: "websocket", "User-Agent": EDGE_UA_ANDROID, Origin: "https://spagent.pages.dev" }],
    // Legacy host fallback: api.msedgeservices.com sometimes answers a
    // Workers fetch upgrade with a plain HTTP 200 instead of 101.
    ["v1-bing", `https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=2-155.0.4283.45&ConnectionId=${conn()}`, { Upgrade: "websocket", "User-Agent": EDGE_UA_DESKTOP, Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold", Cookie: `muid=${muid};` }],
  ];
  const errors = [];
  for (const [label, url, headers] of attempts) {
    try { return await attempt(label, url, headers, text, voice); }
    catch (e) { errors.push(cleanDiag(e?.message) || `${label}:error`); }
  }
  throw new Error(errors.join(" | "));
}

const jsonErr = (msg, status) => new Response(msg, { status, headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8" } });
async function handleVoice(req) {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return jsonErr("Habkan lama oggola.", 405);
  let body;
  try { body = await req.json(); } catch { return jsonErr("Codka lama samayn karin. Mar kale isku day.", 400); }
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 2000) : "";
  const voice = body?.voice;
  if (!text) return jsonErr("Qoraal ma jiro.", 400);
  if (voice !== "lab" && voice !== "dumar") return jsonErr("Codka lama samayn karin. Mar kale isku day.", 400);
  try {
    const mp3 = await synthesize(text, voice);
    return new Response(mp3, { headers: { ...CORS, "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
  } catch (e) {
    // Temporary diagnostic (no secrets): reveals upstream status per
    // attempt so the live failure can be identified; remove once fixed.
    const diag = cleanDiag(e?.message).slice(0, 300);
    console.error("voice failed:", diag);
    return jsonErr(`Codka lama samayn karin. Mar kale isku day. [diag: ${diag}]`, 502);
  }
}


export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/voice") return handleVoice(request);
    return env.ASSETS.fetch(request);
  },
};
