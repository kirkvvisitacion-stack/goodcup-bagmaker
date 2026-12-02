// Turn video (added 2 Dec 2026): renders the finished 3D bag as a 360 degree turn and encodes it in the browser.
// 1080x1350 (IG 4:5), 30 fps, one full turn in 8 s. H.264 MP4 through WebCodecs + mp4-muxer where the browser has it,
// otherwise a real-time MediaRecorder capture (MP4 on Safari and new Chrome, WebM elsewhere).
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.163.0/+esm";
const GLTF_URL = "https://cdn.jsdelivr.net/npm/three@0.163.0/examples/jsm/loaders/GLTFLoader.js/+esm";
const ROOM_URL = "https://cdn.jsdelivr.net/npm/three@0.163.0/examples/jsm/environments/RoomEnvironment.js/+esm";
const MUX_URL = "https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/+esm";
export const W = 1080, H = 1350, FPS = 30, SECONDS = 8, FRAMES = FPS * SECONDS;
const BG = 0xF4F3EF;   // the studio ground of the stills (244, 243, 239)

async function scene(glbBytes) {
  const THREE = await import(THREE_URL), { GLTFLoader } = await import(GLTF_URL), { RoomEnvironment } = await import(ROOM_URL);
  const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, alpha: false });
  r.setPixelRatio(1); r.setSize(W, H, false); r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 1; r.setClearColor(BG, 1);
  const sc = new THREE.Scene(); sc.background = new THREE.Color(BG);
  const pm = new THREE.PMREMGenerator(r); sc.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  const buf = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);
  const gltf = await new Promise((ok, no) => new GLTFLoader().parse(buf, "", ok, no));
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
  const dispose = () => { r.dispose(); pm.dispose(); st.dispose(); };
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

async function viaWebCodecs(S, cfg, onProgress) {
  const { Muxer, ArrayBufferTarget } = await import(MUX_URL);
  const target = new ArrayBufferTarget(), mux = new Muxer({ target, video: { codec: "avc", width: W, height: H, frameRate: FPS }, fastStart: "in-memory" });
  let err = null; const enc = new VideoEncoder({ output: (chunk, meta) => mux.addVideoChunk(chunk, meta), error: e => { err = e; } });
  enc.configure(cfg);
  for (let i = 0; i < FRAMES; i++) {
    if (err) throw err;
    S.draw(i); const f = new VideoFrame(S.canvas, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
    enc.encode(f, { keyFrame: i % FPS === 0 }); f.close();
    if (enc.encodeQueueSize > 8) await new Promise(res => { const t = () => enc.encodeQueueSize > 2 ? setTimeout(t, 5) : res(); t(); });
    if (i % 6 === 0) { onProgress(i / FRAMES); await new Promise(res => setTimeout(res, 0)); }
  }
  await enc.flush(); enc.close(); if (err) throw err; mux.finalize();
  return { bytes: new Uint8Array(target.buffer), ext: "mp4", mime: "video/mp4" };
}

async function viaRecorder(S, onProgress) {
  const mime = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error("this browser cannot record video");
  const stream = S.canvas.captureStream(0), track = stream.getVideoTracks()[0], rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12e6 }), parts = [];
  rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
  const done = new Promise(res => rec.onstop = res); rec.start();
  const t0 = performance.now();
  for (let i = 0; i < FRAMES; i++) {
    S.draw(i); track.requestFrame ? track.requestFrame() : null; onProgress(i / FRAMES);
    const wait = t0 + (i + 1) * 1000 / FPS - performance.now(); await new Promise(res => setTimeout(res, Math.max(0, wait)));
  }
  rec.stop(); await done;
  const type = mime.split(";")[0];
  return { bytes: new Uint8Array(await new Blob(parts, { type }).arrayBuffer()), ext: type === "video/mp4" ? "mp4" : "webm", mime: type };
}

// glbBytes: the finished bag model (with the new sticker). Returns { bytes, ext, mime }.
export async function turnVideo(glbBytes, onProgress = () => { }) {
  const S = await scene(glbBytes);
  try { const cfg = await pickCodec(); return cfg ? await viaWebCodecs(S, cfg, onProgress) : await viaRecorder(S, onProgress); }
  finally { S.dispose(); }
}
