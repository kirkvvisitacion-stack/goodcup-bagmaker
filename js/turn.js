// Turn video (added 2 Dec 2026): renders the finished 3D bag as a 360 degree turn and encodes it in the browser.
// 1080x1350 (IG 4:5), 30 fps, one full turn in 8 s. H.264 MP4 through WebCodecs + mp4-muxer where the browser has it,
// otherwise a real-time MediaRecorder capture (MP4 on Safari and new Chrome, WebM elsewhere).
// three 0.163.0, GLTFLoader and mp4-muxer 5.1.3 are vendored under site/vendor (no CDN at run time); the bare "three" inside GLTFLoader resolves through the import map in index.html.
const THREE_URL = new URL("../vendor/three/three.module.js", import.meta.url).href;
const GLTF_URL = new URL("../vendor/three/examples/jsm/loaders/GLTFLoader.js", import.meta.url).href;
const MUX_URL = new URL("../vendor/mp4-muxer/mp4-muxer.mjs", import.meta.url).href;
// a failed module import is tagged so the page can say "check the connection" instead of blaming the browser
async function loadMod(url) { try { return await import(url); } catch (e) { const x = new Error("a page file could not be loaded"); x.isImport = true; x.cause = e; throw x; } }
const abortErr = () => { const e = new Error("cancelled"); e.name = "AbortError"; return e; };
export const W = 1080, H = 1350, FPS = 30, SECONDS = 8, FRAMES = FPS * SECONDS;
const BG = 0xF4F3EF;   // the studio ground of the stills (244, 243, 239)

// soft studio light like the Blender stills: a large even dome, a broad key from the front left and a fill from the right, no hard panels
function studioEnv(THREE, o) {
  const sc = new THREE.Scene(), geo = new THREE.SphereGeometry(10, 64, 32), col = [], pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) { const y = pos.getY(i) / 10, v = y > 0 ? o.top - (o.top - o.mid) * (1 - y) : o.mid - (o.mid - o.low) * Math.min(1, -y * 2); col.push(v, v, v); }
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  sc.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const box = (w, h, x, y, z, k) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0.5, 0); sc.add(m); };
  box(9, 9, -5, 4, 6, o.key); box(9, 9, 7, 2, 2, o.fill);
  return sc;
}
// look K (2 Dec 2026): front crinkle 0.69 vs 0.73 on the Blender front still, paper 224 vs 223 (lower front panel, fixed crop)
export const LOOK = { env: "studio", top: 1.0, mid: 0.88, low: 0.6, key: 1.4, fill: 0.8, blur: 0.6, exposure: 1.13, spec: 0.1, cc: 0.15, rough: 0.9 };

async function scene(glbBytes, look = LOOK) {
  const THREE = await loadMod(THREE_URL), { GLTFLoader } = await loadMod(GLTF_URL);
  const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, alpha: false });
  r.setPixelRatio(1); r.setSize(W, H, false); r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = look.exposure; r.setClearColor(BG, 1);
  const sc = new THREE.Scene(); sc.background = new THREE.Color(BG);
  const pm = new THREE.PMREMGenerator(r); sc.environment = pm.fromScene(studioEnv(THREE, look), look.blur).texture;
  const buf = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);
  let gltf; try { gltf = await new Promise((ok, no) => new GLTFLoader().parse(buf, "", ok, no)); } catch (e) { pm.dispose(); r.dispose(); r.forceContextLoss(); throw e; }
  // paper sheen: a lower, broader shine so the bag's small crinkles read as softly as in the Blender stills
  const mats = new Set(); gltf.scene.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) mats.add(m); });   // each material once, even when meshes share it
  for (const m of mats) { if ("specularIntensity" in m) m.specularIntensity *= look.spec; if ("clearcoat" in m) m.clearcoat *= look.cc;
    if (m.roughness != null && !m.roughnessMap) m.roughness = Math.max(m.roughness, look.rough); m.needsUpdate = true; }
  const pivot = new THREE.Group(), model = gltf.scene; pivot.add(model); sc.add(pivot);
  const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  model.position.set(-c.x, -box.min.y, -c.z);   // stand the bag on the floor, turning about its own centre
  // soft contact shadow: a radial fade under the bag
  const sh = document.createElement("canvas"); sh.width = sh.height = 256; const g = sh.getContext("2d"), grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grd.addColorStop(0, "rgba(0,0,0,0.30)"); grd.addColorStop(0.45, "rgba(0,0,0,0.14)"); grd.addColorStop(1, "rgba(0,0,0,0)"); g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
  const st = new THREE.CanvasTexture(sh); st.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: st, transparent: true, depthWrite: false, toneMapped: false }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0.0005; floor.scale.set(Math.max(size.x, size.z) * 1.9, Math.max(size.x, size.z) * 1.9, 1); sc.add(floor);
  // camera: slightly above, the whole bag in frame with room for the corners as it turns
  const cam = new THREE.PerspectiveCamera(24, W / H, 0.01, 100), diag = Math.hypot(size.x, size.z);
  const fitH = Math.max(size.y * 1.18, diag * 1.18 / cam.aspect), dist = fitH / 2 / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) + diag / 2;
  const el = THREE.MathUtils.degToRad(9), ty = size.y * 0.47;
  cam.position.set(0, ty + Math.sin(el) * dist, Math.cos(el) * dist); cam.lookAt(0, ty, 0);
  const draw = i => { pivot.rotation.y = (i / FRAMES) * Math.PI * 2; r.render(sc, cam); };
  const dispose = () => {
    sc.traverse(o => { if (o.geometry) o.geometry.dispose(); for (const m of [].concat(o.material || [])) { for (const k in m) if (m[k] && m[k].isTexture) m[k].dispose(); m.dispose(); } });
    if (sc.environment) sc.environment.dispose(); pm.dispose(); st.dispose(); r.dispose(); r.forceContextLoss();
  };
  return { canvas, draw, dispose };
}

async function pickCodec() {
  if (!("VideoEncoder" in window) || !("VideoFrame" in window)) return null;
  for (const codec of ["avc1.640028", "avc1.4d0028", "avc1.42003e", "avc1.42002a"]) {
    const cfg = { codec, width: W, height: H, bitrate: 12e6, framerate: FPS, avc: { format: "avc" } };
    try { const s = await VideoEncoder.isConfigSupported(cfg); if (s.supported) return s.config; } catch { }
  }
  return null;
}

async function viaWebCodecs(S, cfg, onProgress, signal) {
  const { Muxer, ArrayBufferTarget } = await loadMod(MUX_URL);
  const target = new ArrayBufferTarget(), mux = new Muxer({ target, video: { codec: "avc", width: W, height: H, frameRate: FPS }, fastStart: "in-memory" });
  let err = null; const enc = new VideoEncoder({ output: (chunk, meta) => mux.addVideoChunk(chunk, meta), error: e => { err = e; } });
  enc.configure(cfg);
  try {
  for (let i = 0; i < FRAMES; i++) {
    if (err) throw err; if (signal && signal.aborted) throw abortErr();
    S.draw(i); const f = new VideoFrame(S.canvas, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
    try { enc.encode(f, { keyFrame: i % FPS === 0 }); } finally { f.close(); }
    if (enc.encodeQueueSize > 8) await new Promise(res => { const t = () => enc.encodeQueueSize > 2 ? setTimeout(t, 5) : res(); t(); });
    if (i % 6 === 0) { onProgress(i / FRAMES); await new Promise(res => setTimeout(res, 0)); }
  }
  await enc.flush();
  } finally { if (enc.state !== "closed") enc.close(); }
  if (err) throw err; mux.finalize();
  return { bytes: new Uint8Array(target.buffer), ext: "mp4", mime: "video/mp4" };
}

async function viaRecorder(S, onProgress, signal) {
  const mime = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error("this browser cannot record video");
  const probe = S.canvas.captureStream(0), manual = typeof probe.getVideoTracks()[0].requestFrame === "function";
  if (!manual) probe.getTracks().forEach(t => t.stop());
  const stream = manual ? probe : S.canvas.captureStream(FPS), track = stream.getVideoTracks()[0], rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12e6 }), parts = [];
  rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
  let recErr = null; rec.onerror = e => { recErr = e.error || new Error("recording failed"); };
  const done = new Promise(res => rec.onstop = res); rec.start();
  const t0 = performance.now();
  for (let i = 0; i < FRAMES; i++) {
    if (signal && signal.aborted) { try { rec.stop(); await done; } catch { } stream.getTracks().forEach(t => t.stop()); throw abortErr(); }
    S.draw(i); if (manual) track.requestFrame(); onProgress(i / FRAMES);
    const wait = t0 + (i + 1) * 1000 / FPS - performance.now(); await new Promise(res => setTimeout(res, Math.max(0, wait)));
  }
  rec.stop(); await done; stream.getTracks().forEach(t => t.stop()); if (recErr) throw recErr;
  if (!parts.length) throw new Error("the recording came out empty");
  const type = mime.split(";")[0];
  return { bytes: new Uint8Array(await new Blob(parts, { type }).arrayBuffer()), ext: type === "video/mp4" ? "mp4" : "webm", mime: type };
}

// glbBytes: the finished bag model (with the new sticker). Returns { bytes, ext, mime }.
// signal: an AbortSignal checked once per frame; abort rejects with name "AbortError" after the GPU objects are freed.
export async function turnVideo(glbBytes, onProgress = () => { }, look = LOOK, signal = null) {
  if (signal && signal.aborted) throw abortErr();
  const S = await scene(glbBytes, look);
  try {
    if (signal && signal.aborted) throw abortErr();
    const cfg = await pickCodec();
    if (cfg) { try { return await viaWebCodecs(S, cfg, onProgress, signal); } catch (e) { if (e.name === "AbortError") throw e; console.warn("WebCodecs failed, recording instead", e); } }
    return await viaRecorder(S, onProgress, signal);
  }
  finally { S.dispose(); }
}

// for the checks in tests: PNG stills of chosen frames
export async function stills(glbBytes, frames, look = LOOK) {
  const S = await scene(glbBytes, look), out = [];
  try { for (const i of frames) { S.draw(i); out.push(await new Promise(res => S.canvas.toBlob(res, "image/png"))); } } finally { S.dispose(); }
  return out;
}
