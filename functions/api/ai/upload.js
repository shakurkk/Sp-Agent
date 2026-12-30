import { CORS, json, noKey, b64urlEncode } from "./_lib.js";
// POST /api/ai/upload — raw video bytes in, Gemini Files API upload
// with the server key, {id} out. The id carries the Gemini file
// name/uri (no secret), so translate/delete need no server storage.
const GEMINI_API = "https://generativelanguage.googleapis.com";
export async function onRequestPost({ request, env }) {
  if (!env.GEMINI_API_KEY) return noKey();
  const mimeType = (request.headers.get("Content-Type") || "video/mp4").split(";")[0];
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength) return json({ error: "Fayl lama helin." }, 400);
  if (bytes.byteLength > 50 * 1024 * 1024)
    return json({ error: "Faylku aad buu u weyn yahay (ugu badnaan 50 MB)." }, 413);
  try {
    const start = await fetch(`${GEMINI_API}/upload/v1beta/files`, {
      method: "POST",
      headers: {
        "x-goog-api-key": env.GEMINI_API_KEY,
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(bytes.byteLength),
        "X-Goog-Upload-Header-Content-Type": mimeType,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: "sp-agent-video" } }),
    });
    const uploadUrl = start.headers.get("x-goog-upload-url");
    if (!start.ok || !uploadUrl) throw new Error("upload start failed");
    const fin = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        "Content-Length": String(bytes.byteLength),
        "X-Goog-Upload-Offset": "0",
        "X-Goog-Upload-Command": "upload, finalize",
      },
      body: bytes,
    });
    if (!fin.ok) throw new Error("upload failed");
    let file = (await fin.json())?.file;
    if (!file?.uri) throw new Error("upload failed");
    // Wait until Gemini has processed the file (ACTIVE).
    for (let i = 0; i < 30 && file.state === "PROCESSING"; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const check = await fetch(`${GEMINI_API}/v1beta/${file.name}`, {
        headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      });
      if (check.ok) file = await check.json();
    }
    if (file.state === "FAILED")
      return json({ error: "Faylkan lama akhrin karin. Muuqaal kale dooro." }, 400);
    return json({
      id: b64urlEncode({ name: file.name, uri: file.uri, mimeType: file.mimeType || mimeType }),
      durationSec: 0,
    });
  } catch {
    return json({ error: "Faylka lama diyaarin karin. Mar kale isku day." }, 502);
  }
}
export async function onRequestOptions() {
  return new Response(null, { headers: CORS });
}
