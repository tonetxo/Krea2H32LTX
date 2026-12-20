// ltxh3.js — LTXH3: pipeline híbrido LTX-2.5 ⇄ MiniMax H3 (base + refinado latente).
// Injected AFTER common.js. CONFIG must be defined before initCommon().
//
// Dos grafos embebidos (BASE_GRAPH = LTX→H3, BASE_GRAPH_H3_LTX = H3→LTX). Cada
// dirección tiene su mapa de nodos en DIRS; los ajustes de modelo (UNet, CLIP,
// VAEs, LoRAs) viajan con su familia y los de muestreo dependen del papel del
// modelo en esa dirección (pase 1 = base, pase 2 = refinado).

const CONFIG = {
  PROMPTS_KEY: 'ltxh3_prompts',
  LORA_STATE_KEY: 'ltxh3_common_loras',
  ENHANCER_SYSKEY: 'ltxh3_enhancer_sysprompts',
  SERVERURL_KEY: 'ltxh3_serverUrl',
  PREVIEW_METHOD_KEY: 'ltxh3_preview_method',
  DEFAULT_BACKEND_PORT: "7821",
  UI_TYPE: "ltxh3",
  DEFAULT_MODEL: "",
  // Ids fijos de las salidas (buildGraph renombra el SaveVideo del grafo base).
  N: { FIRST_SAVE: "p1_save", FINAL_SAVE: "final_save" },
  // Las LoRAs de esta UI van por familia (ver state.models); el bloque común no se usa.
  loras: [],
  ENHANCER_DEFAULT_PROMPTS: {
    text: {
      A: { name: "Idea → escena (breve)", prompt: "You help a user describe a short video scene for an audio-video model. Rewrite the user's idea as 2-4 vivid sentences: subjects, setting, the main action in chronological order, camera feel and the sounds of the scene. Always write in English, translating the idea if needed. Output ONLY the rewritten idea." },
    },
    vision: {
      A: { name: "Imagen + idea → escena", prompt: "The image will be the first frame of a short video. If the user gives an idea, it is the main instruction: write the scene that idea describes, starting from this image (keep its subjects, setting and look; only change what the idea asks for). Without an idea, propose a natural continuation. Write 2-4 vivid sentences: the main action in chronological order, camera movement and the sounds of the scene. Always write in English, translating the idea if needed. Output ONLY the scene." },
    },
  },
};

const N = CONFIG.N;
initCommon();

// --- MAPAS DE NODOS POR DIRECCIÓN ---
// Deben coincidir con LTXH3_LTX_to_H3.json / LTXH3_H3_to_LTX.json.
const DIRS = {
  ltx_h3: {
    graph: BASE_GRAPH,
    p1: "ltx", p2: "h3",
    ltx: { UNET: "1", LORAS: ["2", "3"], LORA_SINK: ["13", "model"], CLIP: "4", VAE_V: "5", VAE_A: "6",
           POS: "7", NEG: "8", GUIDER: "13", SAMPLER_SEL: "14", SIGMAS: "15", NOISE: "16", SAMPLER: "17",
           IMG_LATENT: ["12", "video_latent"] },
    h3:  { UNET: "28", LORAS: ["29"], LORA_SINK: ["30", "model"], SHIFT: "30", SPARSE: "42", SPARSE_SINK: ["33", "model"],
           CLIP: "31", VAE_V: "21", VAE_A: "22", COND: "32", GUIDER: "33", SAMPLER_SEL: "34", SIGMAS: "35", NOISE: "36", SAMPLER: "37" },
    UPS_LOADER: "26", UPS: "27", P1_DEC_V: "19", P1_DEC_A: "20", DEC_V: "38", DEC_A: "39", CREATE: "40", SAVE: "41",
  },
  h3_ltx: {
    graph: BASE_GRAPH_H3_LTX,
    p1: "h3", p2: "ltx",
    h3:  { UNET: "1", LORAS: ["2"], LORA_SINK: ["3", "model"], SHIFT: "3", SPARSE: "4", SPARSE_SINK: ["9", "model"],
           CLIP: "5", VAE_V: "6", VAE_A: "7", COND: "8", GUIDER: "9", SAMPLER_SEL: "10", SIGMAS: "11", NOISE: "12", SAMPLER: "13" },
    ltx: { UNET: "23", LORAS: ["24", "25"], LORA_SINK: ["30", "model"], CLIP: "26", VAE_V: "16", VAE_A: "17",
           POS: "27", NEG: "28", GUIDER: "30", SAMPLER_SEL: "31", SIGMAS: "32", NOISE: "33", SAMPLER: "34",
           IMG_LATENT: ["22", "video_latent"] },
    UPS_LOADER: "19", UPS: "20", P1_DEC_V: "14", P1_DEC_A: "15", DEC_V: "36", DEC_A: "37", CREATE: "38", SAVE: "39",
  },
};
// Comunes a ambos grafos.
const NC = { IDEA: "48", CONN: "49", OPTS: "50", LLM_H3: "51", LLM_LTX: "52", PREV_H3: "53", PREV_LTX: "54", FRAMES: "55" };
const MODEL_LABEL = { ltx: "LTX-2.5", h3: "MiniMax H3" };
const FPS = 24;
const roleOf = (dir, model) => DIRS[dir].p1 === model ? "p1" : "p2";

// --- LISTAS DE MODELOS POR FAMILIA ---
const isH3Name = n => /minimax|fasth3|(^|\/)h3[\/_-]/i.test(n);
const isLtxName = n => /ltx/i.test(n) && !isH3Name(n);
const uniq = arr => [...new Set(arr || [])];
function familyList(list, model, extra){
  const out = uniq(list).filter(n => (model === "h3" ? isH3Name(n) : isLtxName(n)) && (!extra || extra(n)));
  return out.length ? out : uniq(list);
}
const MODEL_LISTS = {
  unet:  m => familyList(AVAILABLE_UNETS, m, n => !/h3_image|minimax_h3_image/i.test(n)),
  // Encoders y upscalers no siempre llevan la familia en el nombre (p.ej. gemma-3 sin "ltx").
  clip:  m => {
    const clips = uniq(AVAILABLE_CLIPS);
    if(m !== "h3") return clips.filter(n => /gemma/i.test(n));
    const q32 = clips.filter(n => /qwen3vl_32b/i.test(n));
    return q32.length ? q32 : clips.filter(n => /qwen3vl/i.test(n));
  },
  vaeV:  m => familyList(AVAILABLE_VAES, m, n => !/image_vae|h3_image/i.test(n) && (/video/i.test(n) || (m === "ltx" && !/audio/i.test(n)))),
  vaeA:  m => familyList(AVAILABLE_VAES, m, n => /audio/i.test(n)),
  lora:  m => familyList(AVAILABLE_LORAS, m),
  upscaler: m => uniq(AVAILABLE_LATENT_UPSCALERS).filter(n => m === "h3" ? isH3Name(n) : /ltx/i.test(n) && /spatial/i.test(n)),
};

function resolveExisting(val, list, preferred = []){
  if(!list || !list.length) return val;
  if(val && list.includes(val)) return val;
  for(const pat of preferred){
    const hit = list.find(n => pat.test(n));
    if(hit) return hit;
  }
  return list[0];
}

// keep_percent VSA con el que se entrenó cada checkpoint FastH3; null = no es FastH3.
function fastH3TrainedKeep(unetName){
  const u = (unetName || "").toLowerCase();
  if(!u.includes("fasth3")) return null;
  if(u.includes("omniref") || u.includes("preview")) return 10;
  return 20;
}
function isH3BuiltinTurbo(unetName){
  return /10eros.*turbo|turbo\d|fasth3/i.test(unetName || "");
}
function isH3TurboLora(loraName){
  return /turbo|3step|4step|8step|hyperflow/i.test(loraName || "");
}

// --- ESTADO POR DEFECTO (leído de los grafos) ---
function samplingFromGraph(dir, model){
  const d = DIRS[dir], m = d[model], g = d.graph;
  const sigmas = g[m.SIGMAS]?.inputs?.sigmas || "";
  const steps = Math.max(1, sigmas.split(",").length - 1);
  const role = roleOf(dir, model);
  const s = {
    sampler: g[m.SAMPLER_SEL]?.inputs?.sampler_name || "euler",
    mode: "manual",
    sigmas,
    scheduler: model === "ltx" ? "ltxv" : "simple",
    steps,
    denoise: parseFloat(sigmas.split(",")[0]) || 1.0,
    attnBackend: "comfy kitchen attention",
  };
  if(model === "ltx"){
    s.videoCfg = g[m.GUIDER]?.inputs?.video_cfg ?? 1.0;
    s.audioCfg = g[m.GUIDER]?.inputs?.audio_cfg ?? 1.0;
  }
  if(model === "h3"){
    const sp = g[m.SPARSE]?.inputs || {};
    s.tiledDecode = false;
    s.sparse = {
      mode: sp.selection === "vsa" ? "bsvsa" : (sp.selection || "sol-attn"),
      tau: sp["selection.tau"] ?? 1.3,
      keep: sp["selection.keep_percent"] ?? 10,
      vsaKeep: 20,
      budget: 0.30,
      h3Backend: "Kitchen INT8 64Q x 32KV (Quality)",
      earlySteps: role === "p1" ? 2 : 0,
      earlyKv: 0.6833,
      headBudgets: "Calibrated",
      start: sp.start_percent ?? (role === "p1" ? 0.15 : 0.0),
      end: sp.end_percent ?? 1.0,
      minTokens: sp.min_tokens ?? 12288,
      memOpt: false,
      memMode: "Standard",
      aimdoResidency: "stock",
    };
  }
  return s;
}
function modelsFromGraph(dir, model){
  const m = DIRS[dir][model], g = DIRS[dir].graph;
  const turboPref = [/fl2v_turbo_8step_v1\.2/i, /fl2v_turbo_8step/i, /turbo/i];
  return {
    unet: resolveExisting(g[m.UNET].inputs.unet_name, MODEL_LISTS.unet(model)),
    clip: resolveExisting(g[m.CLIP].inputs.clip_name, MODEL_LISTS.clip(model)),
    vaeV: resolveExisting(g[m.VAE_V].inputs.vae_name, MODEL_LISTS.vaeV(model)),
    vaeA: resolveExisting(g[m.VAE_A].inputs.vae_name, MODEL_LISTS.vaeA(model)),
    ...(model === "h3" ? { loraMode: "smart" } : {}),
    loras: m.LORAS.map(id => {
      const raw = g[id].inputs.lora_name;
      const lora = model === "h3" ? resolveExisting(raw, MODEL_LISTS.lora(model), turboPref) : resolveExisting(raw, MODEL_LISTS.lora(model));
      return { on: true, lora, strength: g[id].inputs.strength_model };
    }),
  };
}
function defaultVideoConcat(){
  return {
    enabled: false,
    sectionCount: 2,
    sections: [{ prompt: "", promptLtx: "", promptH3: "", duration: "", enhanceMode: "text", refineText: "" }],
    durationUnit: "seconds",
    h3GuideFrames: 0,
    llmImage: false,
    transitionFrames: 12,
    transitionMode: "crossfade",
    frameMode: "exclude_overlap",
    enableColorMatch: true,
    colorStrength: 0.5,
    enableTemporalBlend: true,
    temporalStrength: 0.5,
    enableAudioFade: true,
    audioCrossfadeFrames: 8,
  };
}
function defaultState(){
  const g = BASE_GRAPH;
  const opts = g[NC.OPTS].inputs;
  return {
    dir: "ltx_h3",
    idea: "",
    width: g["10"].inputs.width, height: g["10"].inputs.height,
    frames: g[NC.FRAMES].inputs.value, batch: 1,
    seedMode: "random", seed: g["16"].inputs.noise_seed,
    promptMode: "ollama",
    llm: { model: "", url: "", temp: opts.temperature, ctx: opts.num_ctx, keepAlive: g[NC.CONN].inputs.keep_alive },
    sp: { ltx: "graph", h3: "graph" },
    promptLtx: "", promptH3: "",
    negLtx: g["8"].inputs.text,
    models: { ltx: modelsFromGraph("ltx_h3", "ltx"), h3: modelsFromGraph("ltx_h3", "h3") },
    sampling: {
      ltx: { p1: samplingFromGraph("ltx_h3", "ltx"), p2: samplingFromGraph("h3_ltx", "ltx") },
      h3:  { p1: samplingFromGraph("h3_ltx", "h3"),  p2: samplingFromGraph("ltx_h3", "h3") },
    },
    upscaler: {
      ltx_h3: g[DIRS.ltx_h3.UPS_LOADER].inputs.model_name,
      h3_ltx: BASE_GRAPH_H3_LTX[DIRS.h3_ltx.UPS_LOADER].inputs.model_name,
    },
    upscaleBy: 2,
    upscaleSharpness: 1,
    evolveAuto: false,
    audio: { mode: "none", guide: null, music: null, musicDb: -12 },
    savePass1: false, pass1Only: false,
    previewProfile: "light",
    autoTune: true,
    i2v: { strength: 1.0, fitRes: true, llmImage: true },
    rife: { enabled: false, engine: "rtx", multiplier: 2, model: "rife_v4.26.safetensors" },
    rtx: { enabled: false, engine: "rtx", quality: "HIGHBITRATE_ULTRA", scale: 2, detail: 1.0 },
    faceRefine: { enabled: false, target: "face", canvas: 512, steps: 4, denoise: 0.35, feather: 16, cropFactor: null, select: "largest_face", adaptiveDenoise: false },
    postfx: { enabled: false, lut: { enabled: true, name: "", strength: 0.8 }, vignette: { enabled: false, intensity: 0.25 }, grain: { enabled: false, power: 0.15 } },
    videoConcat: defaultVideoConcat(),
    prefix: "video/LTXH3",
  };
}

// Fusión profunda: conserva claves nuevas de los defaults si el estado guardado es antiguo.
function mergeState(base, saved){
  if(!saved || typeof saved !== "object" || Array.isArray(saved)) return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for(const [k, v] of Object.entries(saved)){
    if(v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k])){
      out[k] = mergeState(base[k], v);
    } else if(v !== undefined){
      out[k] = v;
    }
  }
  return out;
}

const STATE_KEY = "ltxh3_ui_state_v1";
const startupModelMigrations = [];
const QUANT_SUFFIX_RE = /(?:_pruned|_w\d+a\d+|_g\d+|_int\d+|_fp\d+|_bf16|_convrot|_awq|_nvfp\d+)+$/i;
function modelStem(name){
  const base = String(name || "").split("/").pop().replace(/\.[^.]+$/, "");
  return base.replace(QUANT_SUFFIX_RE, "").toLowerCase();
}
function migrateMissingSavedModels(st){
  for(const model of ["ltx", "h3"]){
    const mm = st.models?.[model];
    if(!mm) continue;
    for(const field of ["unet", "clip", "vaeV", "vaeA"]){
      const list = MODEL_LISTS[field](model);
      const cur = mm[field];
      if(!list.length || !cur || list.includes(cur)) continue;
      const oldStem = modelStem(cur);
      const next = (oldStem && list.find(n => modelStem(n) === oldStem || String(n).split("/").pop().toLowerCase().startsWith(oldStem)))
        || resolveExisting(cur, list);
      if(next && next !== cur){
        mm[field] = next;
        startupModelMigrations.push(`${MODEL_LABEL[model]} · ${field}: ${cur.split("/").pop()} → ${next.split("/").pop()}`);
      }
    }
  }
}
let state = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(STATE_KEY) || "null");
    const st = mergeState(defaultState(), saved);
    // Migrar modelos y LoRA Turbo H3 v1.0 guardados en localStorage si ya no existen en disco.
    migrateMissingSavedModels(st);
    if(st.models?.h3?.loras){
      const h3Loras = MODEL_LISTS.lora("h3");
      for(const l of st.models.h3.loras){
        if(l && l.lora && !h3Loras.includes(l.lora) && /fl2v_turbo_8step_v1\.0/i.test(l.lora)){
          l.lora = resolveExisting(l.lora, h3Loras, [/fl2v_turbo_8step_v1\.2/i, /fl2v_turbo_8step/i]);
        }
      }
    }
    return st;
  } catch(_){ return defaultState(); }
})();
let _saveTimer = null;
function saveState(){
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => {
    state.idea = $("prompt").value;
    try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch(_){}
  }, 300);
}

// --- SYSTEM PROMPTS DEL LLM (por familia; por defecto los del grafo + I2V) ---
// Estilo "Movimiento de cámara": geometría y reglas comunes a los dos modelos.
const CAM_GEOMETRY = `WHEN THE USER ASKS THE CAMERA TO TRAVEL SOMEWHERE, work out the geometry first (silently, never output this reasoning):
1. Destination: find in the image where the camera must end. Note its screen side (left or right) and whether it is nearer or farther than the subject.
2. Path: the camera travels toward that screen side, forward or backward as needed. If the subject must stay framed, the camera pans toward the opposite side while it travels.
3. Parallax: the destination grows and enters the foreground on its own side of the frame. It never slides behind the subject. The background behind the subject slides toward the destination side and leaves the frame there, while the opposite side of the set enters from the other edge.
4. End frame: decide what is large in the foreground, where the subject stands in the frame and at what size, and what is behind. After a long move the first-frame background is no longer behind the subject: the opposite side of the set is.
For anything else (push in, tilt, handheld, static shot, no camera instruction) skip these steps.

EXAMPLE (a man in front of a bookcase, a fireplace far on the right; the user asks to circle to the fireplace keeping him framed): "The camera travels right and forward, all the way to the fireplace, while panning left to keep the man in frame. The bookcase behind him slides off the right edge and the opposite side of the room enters from the left. The camera stops beside the fireplace: its mantel is large and close on the right, the man stands in the left third, smaller, full figure, with the opposite side of the room behind him. He stays still, looking straight into the lens."`;
const CAM_RULES = `- Give directions only by screen side (left, right, forward, back) and by landmarks visible in the image. The words "clockwise", "counter-clockwise", "circular", "orbit" and "arc" are forbidden in your output, even if the user writes them: replace them with the side the camera travels toward and the pan. If they conflict with the destination, follow the destination.
- Camera treatment: follow the user's words literally and keep their intensity (handheld, shoulder-mounted micro-movements, locked-off tripod, slow drift...). If the user does not mention the camera, freely choose the treatment that best serves the action (handheld, a slight reframe, a gentle push, a static frame), but stay in the same spot: never send the camera to another part of the set on your own.
- A move with a destination covers the whole distance and reaches the end frame before the shot ends. For those moves, never write "small amplitude", "subtle" or an opening static hold unless the user asks for it.
- Always state the end frame explicitly, keeping the end point and the subject position the user asked for.
- Background check for moves that travel around the subject: list what is behind the subject in the first image (windows, plants, furniture). Those things must be written as sliding out of the frame on the destination side, and must NOT be named behind the subject in the end frame. There, write "the opposite side of the room" (or street, garden...), naming only what a mirror or the image edge reveals of it.
- If the subject must stay still, say it once and plainly. If the user wants the subject to follow the camera with their eyes, write that they keep looking straight into the lens; never that they look or turn toward the destination.
- Do not invent gestures, steps, hand movements or dialogue that the user did not ask for.
- Do not inventory the room: the image already provides it. Name only the subject and the landmarks the camera uses.`;
const SP_DEFAULTS = {
  ltx: {
    graph: { name: "T2V (grafo)", prompt: BASE_GRAPH[NC.LLM_LTX].inputs.system },
    i2v: { name: "I2V (primer frame dado)", prompt: `You are an expert Video Prompt Engineer and Cinematographer for the LTX-2.5 Audio-Video model (Image-to-Video mode).
You receive the starting reference image and the user's instructions (in Spanish or English).
Write a single, cohesive, dense paragraph in English that directs the temporal evolution of the scene starting from the provided image.

Follow these strict rules for LTX-2.5:
1. Start by briefly anchoring the shot type, visual style, lighting, and the subjects visible in the reference frame (their appearance, wardrobe/materials, and spatial positions).
2. Describe the chronological physical action and motion clearly: who moves, which body parts or mechanical parts move, how they interact, and the resulting environmental physics (sparks, steam, water jets, smoke, lighting shifts).
3. Specify camera behavior in natural cinematographic language (e.g., static shot with subtle handheld tremor, slow dolly in, smooth pan).
4. Include rich diegetic audio and foley cues at the end of the paragraph (ambient sounds, mechanical clanks, fire crackling, water hissing, footsteps, alarms, or voice tone and quoted dialogue if requested) so LTX-2.5 synthesizes synchronized audio.
5. Output ONLY a single paragraph in plain English. Do NOT include titles, bullet points, section headers, timestamps, markdown, or introductory remarks.` },
    cam: { name: "I2V · Movimiento de cámara", prompt: `You are a camera director writing prompts for the LTX-2.5 Audio-Video model (Image-to-Video mode). The shot is defined by the camera move the user asks for; everything else supports it.
You receive the first-frame image and the user's instructions (in Spanish or English).

${CAM_GEOMETRY}

Write one paragraph in plain English, 90 to 160 words, in this order: visual style and "one continuous shot"; the subject and their starting position in one short sentence; the camera move or treatment (direction, path and pan if it travels); how the landmarks shift on screen, only if it travels; the end frame; what the subject does; one short closing sentence with the ambient sound.

RULES:
${CAM_RULES}
- Output ONLY the paragraph: no titles, lists, timestamps, markdown or introductory remarks.` },
  },
  h3: {
    graph: { name: "T2VA (grafo)", prompt: BASE_GRAPH[NC.LLM_H3].inputs.system },
    i2v: { name: "I2VA (primer frame dado)", prompt: `You are an expert video prompt director for MiniMax H3 Image-to-Video with Audio (I2VA).
You receive the reference first-frame image (<Picture 1>) and the user's scene instructions (which may be in Spanish or English).
Translate and expand the user's instructions into a production-ready English prompt strictly following the official MiniMax H3 I2VA format.

Your output MUST follow this exact structure and section order, with no markdown fences, no commentary, and no extra text:

For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.

integrated_multimodal_description: [Shot 1] <Visual style, e.g. 3D CG, cinematic / Live-action, cinematic>, <shot framing> frames the scene from <Picture 1>, preserving <describe the key subjects, colors, materials, positions, and environment visible in the image>. <Camera movement using official grammar: e.g. The camera holds a static shot / The camera pushes in with small amplitude at slow speed> as <describe the chronological physical actions, body part movements, interactions, and environmental reactions requested by the user>.

overall_soundscape: <1 to 3 English sentences summarizing continuous ambient sound, physical foley, impacts, water/fire/mechanical/movement sounds across the video>.

non_diegetic_music: <1 to 2 English sentences describing background score instrumentation, tempo, and dynamics, or N/A if only natural diegetic sound fits>.

RULES:
- Always write the descriptive sections in English.
- Ground every visual detail in the attached image (<Picture 1>) and the user's instructions.
- Describe concrete, observable physical movements; never use abstract psychological fillers.
- Output ONLY the final prompt text starting with "For the target video...".` },
    cam: { name: "I2VA · Movimiento de cámara", prompt: `You are a camera director writing prompts for MiniMax H3 Image-to-Video with Audio (I2VA). The shot is defined by the camera move the user asks for; everything else supports it.
You receive the first-frame image (<Picture 1>) and the user's instructions (in Spanish or English).

${CAM_GEOMETRY}

Your output MUST follow this exact structure and section order, in English, with no markdown fences, no commentary and no extra text:

For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.

integrated_multimodal_description: [Shot 1] <Visual style>, one continuous shot. <The subject and their starting position in <Picture 1>, in one short sentence>. <The camera move or treatment: direction, path and pan if it travels>. <How the landmarks shift on screen, only if it travels>. <The end frame>. <What the subject does>.

overall_soundscape: <1 or 2 sentences of continuous ambient sound and foley>.

non_diegetic_music: <1 sentence, or N/A if the user does not ask for music>.

RULES:
${CAM_RULES}
- Output ONLY the final prompt text, in the structure above.` },
  },
};
// Con último fotograma, se añade al system prompt elegido (sirve para cualquier estilo).
function endFrameSystemNote(model, frames, imagesAttached){
  const seen = imagesAttached ? " The attached images are, in this order, the first frame and the last frame." : "";
  if(model === "ltx") return `\n\nLAST FRAME: the video must end exactly on a second reference image.${seen} Describe the continuous path that leads from the first frame to it, and finish on that composition. If it differs from the user's text, the last image wins.`;
  return `\n\nLAST FRAME: the video must end exactly on a second reference image, <Picture 2>.${seen} Replace the first line of the output with this exact line:
${h3EndFrameLine(frames)}
In [Shot 1], describe the continuous path that leads from <Picture 1> to <Picture 2>, and finish on the composition of <Picture 2>. If it differs from the user's text, <Picture 2> wins.`;
}
// Línea oficial FL2VA; la duración es la real de H3 (17k+5 fotogramas).
function h3EndFrameLine(frames){
  return `How the reference pictures align with the target video — <Picture 1> (from Shot 1) aligns with the 0.00-second mark of the target video; <Picture 2> (from Shot 1) aligns with the ${(alignH3Frames(frames) / FPS).toFixed(2)}-second mark of the target video.`;
}
const SP_KEY = "ltxh3_sysprompts_v1";
function loadSpStore(){
  try { const s = JSON.parse(localStorage.getItem(SP_KEY) || "{}"); return { ltx: s.ltx || {}, h3: s.h3 || {} }; }
  catch(_){ return { ltx: {}, h3: {} }; }
}
let spStore = loadSpStore();
function saveSpStore(){ try { localStorage.setItem(SP_KEY, JSON.stringify(spStore)); } catch(_){} }
function spAll(model){ return { ...SP_DEFAULTS[model], ...spStore[model] }; }
function spText(model, key){ return (spAll(model)[key] || SP_DEFAULTS[model].graph).prompt; }
const SP_IDS = { ltx: ["spLtxSelect", "spLtxText"], h3: ["spH3Select", "spH3Text"] };

function renderSp(model){
  const [selId, txtId] = SP_IDS[model];
  const all = spAll(model);
  if(!all[state.sp[model]]) state.sp[model] = "graph";
  const sel = $(selId);
  sel.innerHTML = "";
  for(const [k, v] of Object.entries(all)){
    const o = document.createElement("option");
    o.value = k;
    o.textContent = v.name + (SP_DEFAULTS[model][k] ? (spStore[model][k] ? " (editado)" : "") : " ✎");
    sel.appendChild(o);
  }
  sel.value = state.sp[model];
  $(txtId).value = spText(model, state.sp[model]);
}
let _spTimer = null;
for(const model of ["ltx", "h3"]){
  const [selId, txtId] = SP_IDS[model];
  $(selId).addEventListener("change", () => { state.sp[model] = $(selId).value; renderSp(model); saveState(); });
  $(txtId).addEventListener("input", () => {
    clearTimeout(_spTimer);
    _spTimer = setTimeout(() => {
      const key = state.sp[model];
      const cur = spAll(model)[key];
      spStore[model][key] = { name: cur.name, prompt: $(txtId).value };
      saveSpStore();
      // Solo cambia la etiqueta "(editado)", no el texto.
      const opt = $(selId).querySelector(`option[value="${CSS.escape(key)}"]`);
      if(opt && SP_DEFAULTS[model][key]) opt.textContent = cur.name + " (editado)";
    }, 400);
  });
}
document.querySelectorAll("[data-sp-action]").forEach(btn => btn.addEventListener("click", () => {
  const model = btn.dataset.model, action = btn.dataset.spAction, key = state.sp[model];
  if(action === "new"){
    const name = prompt(`Nombre del nuevo estilo (${MODEL_LABEL[model]}):`, spAll(model)[key].name + " (copia)");
    if(!name) return;
    const newKey = "u" + Date.now().toString(36);
    spStore[model][newKey] = { name, prompt: $(SP_IDS[model][1]).value };
    state.sp[model] = newKey;
    log(`✅ Estilo "${name}" creado para ${MODEL_LABEL[model]}.`, "l-ok");
  } else if(action === "reset"){
    if(!SP_DEFAULTS[model][key]){ log("ℹ️ Los estilos propios no tienen texto por defecto.", "l-info"); return; }
    delete spStore[model][key];
    log(`↺ Estilo "${SP_DEFAULTS[model][key].name}" restaurado.`, "l-ok");
  } else if(action === "delete"){
    if(SP_DEFAULTS[model][key]){ log("ℹ️ Los estilos por defecto no se borran (usa ↺ para restaurarlos).", "l-info"); return; }
    if(!confirm(`¿Eliminar el estilo "${spAll(model)[key].name}"?`)) return;
    delete spStore[model][key];
    state.sp[model] = "graph";
  }
  saveSpStore(); renderSp(model); renderVcSectionCards(); saveState();
}));

// --- SAMPLERS / SCHEDULERS (del backend; lista corta de respaldo) ---
let SAMPLERS = ["euler", "euler_ancestral", "res_multistep", "res_2s", "dpmpp_2m", "dpmpp_sde", "lcm"];
let SCHEDULERS = ["simple", "normal", "beta", "karras", "exponential", "sgm_uniform", "linear_quadratic", "kl_optimal"];
async function loadSamplerLists(){
  try {
    const [rs, rb] = await Promise.all([
      fetchComfyBackend("/object_info/KSamplerSelect"),
      fetchComfyBackend("/object_info/BasicScheduler"),
    ]);
    const ss = rs?.ok ? (await rs.json())?.KSamplerSelect?.input?.required?.sampler_name?.[0] : null;
    const bs = rb?.ok ? (await rb.json())?.BasicScheduler?.input?.required?.scheduler : null;
    if(Array.isArray(ss) && ss.length) SAMPLERS = ss;
    const schedList = Array.isArray(bs?.[0]) ? bs[0] : bs?.[1]?.options;
    if(Array.isArray(schedList) && schedList.length) SCHEDULERS = schedList;
    renderSampling("ltx"); renderSampling("h3");
  } catch(e){ console.warn("No se pudieron leer samplers/schedulers:", e); }
}

// --- UI: SELECTORES DE MODELO ---
function fillSelect(sel, list, value){
  sel.innerHTML = "";
  const items = list.slice();
  if(value && !items.includes(value)) items.unshift(value);
  for(const n of items){
    const o = document.createElement("option");
    const missing = value && !list.includes(value) && n === value;
    o.value = n;
    o.textContent = (missing ? "⚠️ [no encontrado] " : "") + n.split("/").pop();
    o.title = n;
    sel.appendChild(o);
  }
  sel.value = value || items[0] || "";
}
const MODEL_FIELDS = { unet: "Unet", clip: "Clip", vaeV: "VaeV", vaeA: "VaeA" };
function renderLoraHints(){
  const ltxNotes = [];
  if(roleOf(state.dir, "ltx") === "p1" && state.models.ltx.loras.some(l => l.on && /crisp_enhance/i.test(l.lora || ""))){
    ltxNotes.push("ℹ️ LTX2.3_Crisp_Enhance en pase 1 puede sobre-enfocar antes de que H3 escale a 2× (prueba desactivarla si ves halos).");
  }
  const missLtx = state.models.ltx.loras.filter(l => l.on && l.lora && !(AVAILABLE_LORAS || []).includes(l.lora));
  if(missLtx.length) ltxNotes.push("⚠️ Falta en disco: " + missLtx.map(l => l.lora.split("/").pop()).join(", "));
  $("ltxLoraHint").textContent = ltxNotes.join(" ");

  const h3Notes = [];
  const h3LorasOn = state.models.h3.loras.filter(l => l.on && l.lora);
  if(isH3BuiltinTurbo(state.models.h3.unet) && h3LorasOn.some(l => isH3TurboLora(l.lora))){
    h3Notes.push("⚠️ UNet con Turbo integrado + LoRA Turbo activa: riesgo de doble destilación.");
  }
  const sp = h3Sparse();
  const loraMode = state.models.h3.loraMode || "smart";
  const h3OptActive = sp.mode === "h3sparse" || memOptApplies(sp, state.models.h3.unet);
  if(h3LorasOn.length && h3OptActive){
    if(loraMode === "smart" || loraMode === "merge"){
      h3Notes.push("ℹ️ Con H3-Optimizations se usa quantized_layers=\"merge\" para que las LoRAs no sean ignoradas por los kernels fusionados.");
    } else {
      h3Notes.push(`⚠️ Con H3 Sparse o Memory Optimization, "${loraMode}" puede hacer que los kernels fusionados ignoren las capas en rama (usa "Merge" o "Automático" si la LoRA no aplica).`);
    }
  } else if(h3LorasOn.length && loraMode === "merge"){
    h3Notes.push("ℹ️ Merge forzado: evita el branch bank en VRAM, pero pierde fidelidad en bases W4A8/INT4.");
  } else if(h3LorasOn.length && loraMode === "branch"){
    h3Notes.push("ℹ️ Branch estricto: no modifica pesos base; omite las capas cuantizadas sin ruta de rama.");
  }
  const missH3 = h3LorasOn.filter(l => !(AVAILABLE_LORAS || []).includes(l.lora));
  if(missH3.length) h3Notes.push("⚠️ Falta en disco: " + missH3.map(l => l.lora.split("/").pop()).join(", "));
  $("h3LoraHint").textContent = h3Notes.join(" ");
}
function renderModels(model){
  for(const [field, suffix] of Object.entries(MODEL_FIELDS)){
    fillSelect($(model + suffix), MODEL_LISTS[field](model), state.models[model][field]);
  }
  if(model === "h3") $("h3LoraMode").value = state.models.h3.loraMode || "smart";
  renderLoraList(model);
}
$("h3LoraMode").addEventListener("change", (e) => { state.models.h3.loraMode = e.target.value; renderLoraHints(); saveState(); });
for(const model of ["ltx", "h3"]){
  for(const [field, suffix] of Object.entries(MODEL_FIELDS)){
    $(model + suffix).addEventListener("change", (e) => {
      state.models[model][field] = e.target.value;
      if(model === "h3" && field === "unet"){
        const turboSteps = detectH3TurboLoraSteps(state.models.h3.loras);
        const p = h3ModelPreset(e.target.value, turboSteps);
        let disabledTurbo = false;
        if(p.builtinTurbo){
          for(const l of state.models.h3.loras){
            if(l.on && isH3TurboLora(l.lora)){ l.on = false; disabledTurbo = true; }
          }
          if(disabledTurbo) renderLoraList("h3");
        }
        const s1 = state.sampling.h3.p1, s2 = state.sampling.h3.p2;
        s1.sampler = p.sampler; s1.scheduler = p.scheduler; s1.steps = p.steps; s1.attnBackend = p.attnBackend;
        if(p.sigmasP1){ s1.mode = "manual"; s1.sigmas = p.sigmasP1; }
        else { s1.mode = "scheduler"; s1.denoise = 1.0; }
        s2.sampler = p.sampler; s2.scheduler = p.scheduler; s2.attnBackend = p.attnBackend;
        s2.mode = "manual"; s2.sigmas = p.sigmasP2; s2.steps = 4;
        if(p.optimizer !== "vsa"){
          for(const role of ["p1", "p2"]){
            if(state.sampling.h3[role].sparse.mode !== "h3sparse"){
              state.sampling.h3[role].sparse.mode = "h3sparse";
            }
          }
          if(state.autoTune) applyDynamicTuning({ silent: true });
        }
        applyFastH3Rule();
        renderSampling("h3");
        log(`⚙️ Preset ${p.label}: ${p.sampler}, ${p.steps} pasos (${p.sigmasP1 ? "sigmas manuales" : p.scheduler}), ${p.optimizer === "vsa" ? `VSA ${p.vsaKeep}%` : "H3 Sparse"}${disabledTurbo ? " (LoRA turbo desactivada)" : ""}.`, "l-info");
      } else if(model === "ltx" && field === "unet"){
        const p = ltxModelPreset(e.target.value);
        const s1 = state.sampling.ltx.p1, s2 = state.sampling.ltx.p2;
        s1.sampler = p.sampler; s1.scheduler = p.scheduler; s1.steps = p.steps;
        s1.videoCfg = p.videoCfg; s1.audioCfg = p.audioCfg; s1.attnBackend = p.attnBackend;
        s1.mode = p.modeP1;
        if(p.modeP1 === "manual") s1.sigmas = p.sigmasP1;
        else s1.denoise = 1.0;
        s2.sampler = p.sampler; s2.scheduler = p.scheduler;
        s2.videoCfg = 1.0; s2.audioCfg = 1.0; s2.attnBackend = p.attnBackend;
        s2.mode = "manual"; s2.sigmas = p.sigmasP2; s2.steps = 3;
        renderSampling("ltx");
        log(`⚙️ Preset ${p.label}: ${p.sampler}, ${p.steps} pasos, CFG ${p.videoCfg}/${p.audioCfg} (${p.modeP1 === "manual" ? "sigmas manuales" : p.scheduler}).`, "l-info");
      }
      renderLoraHints();
      saveState();
    });
  }
}

function renderLoraList(model){
  const wrap = $(model + "Loras");
  const list = MODEL_LISTS.lora(model);
  const loras = state.models[model].loras;
  wrap.innerHTML = "";
  if(!loras.length) wrap.innerHTML = `<div class="hint" style="font-size:10px;">Sin LoRAs.</div>`;
  loras.forEach((l, i) => {
    const box = document.createElement("div");
    box.className = "lora" + (l.on ? "" : " off");
    const opts = (list.includes(l.lora) || !l.lora ? list : [l.lora, ...list])
      .map(p => `<option value="${escapeHtml(p)}" ${p === l.lora ? "selected" : ""} title="${escapeHtml(p)}">${escapeHtml(p.split("/").pop())}${list.includes(p) ? "" : " (no encontrado)"}</option>`).join("");
    box.innerHTML = `<div class="lora-top"><div class="switch ${l.on ? "on" : ""}"><i></i></div><div class="lname">LoRA ${i + 1}</div><button class="ghost btn-mini lora-del" title="Quitar">✕</button></div>
      <div class="row" style="margin-bottom:8px;"><select>${opts}</select></div>
      <div class="slider-row"><input type="range" min="-2" max="2" step="0.05" value="${l.strength}"><div class="slider-val">${Number(l.strength).toFixed(2)}</div></div>`;
    box.querySelector(".switch").addEventListener("click", () => { l.on = !l.on; renderLoraList(model); saveState(); });
    box.querySelector(".lora-del").addEventListener("click", () => { loras.splice(i, 1); renderLoraList(model); saveState(); });
    box.querySelector("select").addEventListener("change", (e) => { l.lora = e.target.value; renderLoraHints(); saveState(); });
    const rng = box.querySelector('input[type="range"]');
    rng.addEventListener("input", () => { l.strength = parseFloat(rng.value); box.querySelector(".slider-val").textContent = l.strength.toFixed(2); saveState(); });
    wrap.appendChild(box);
  });
  renderLoraHints();
}
document.querySelectorAll("[data-lora-add]").forEach(btn => btn.addEventListener("click", () => {
  const model = btn.dataset.loraAdd;
  state.models[model].loras.push({ on: true, lora: MODEL_LISTS.lora(model)[0] || "", strength: 1.0 });
  renderLoraList(model); saveState();
}));

const SIGMA_PRESETS = {
  ltx: {
    p1: [
      { label: "8p destilado", sampler: "euler_ancestral", sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0" },
      { label: "6p rápido", sampler: "euler_ancestral", sigmas: "1.0, 0.99, 0.975, 0.909375, 0.725, 0.421875, 0.0" },
    ],
    p2: [
      { label: "3p refinado", sampler: "euler_ancestral", sigmas: "0.909375, 0.725, 0.421875, 0.0" },
      { label: "4p refinado", sampler: "euler_ancestral", sigmas: "0.95, 0.85, 0.65, 0.35, 0.0" },
    ],
  },
  h3: {
    p1: [
      { label: "8p turbo (euler)", sampler: "euler", sigmas: "1.0000, 0.9882, 0.9730, 0.9524, 0.9231, 0.8780, 0.8000, 0.6316, 0.0000" },
      { label: "8p (res_multistep)", sampler: "res_multistep", sigmas: "1.0000, 0.9882, 0.9730, 0.9524, 0.9231, 0.8780, 0.8000, 0.6316, 0.0000" },
      { label: "4p turbo", sampler: "euler", sigmas: "1.0000, 0.9600, 0.8800, 0.7000, 0.0000" },
      { label: "3p TaoMate", sampler: "euler", sigmas: "1.0000, 0.9350, 0.7500, 0.0000" },
    ],
    p2: [
      { label: "4p refinado", sampler: "euler", sigmas: "0.9035, 0.8000, 0.6316, 0.3158, 0.0000" },
      { label: "4p (res_multistep)", sampler: "res_multistep", sigmas: "0.9035, 0.8000, 0.6316, 0.3158, 0.0000" },
      { label: "3p largo (0.80)", sampler: "euler", sigmas: "0.8000, 0.6316, 0.3158, 0.0000" },
      { label: "3p rápido", sampler: "euler", sigmas: "0.8500, 0.6316, 0.3158, 0.0000" },
    ],
  },
};

function updateNegLtxHint(){
  const s = state.sampling.ltx[roleOf(state.dir, "ltx")];
  const cfg1 = Math.abs((s.videoCfg ?? 1) - 1) < 1e-4 && Math.abs((s.audioCfg ?? 1) - 1) < 1e-4;
  $("negLtxHint").textContent = cfg1 ? "(omitido con CFG 1.0 · ahorra 1 pasada de Gemma-4)" : "(activo con CFG > 1)";
}

// --- UI: MUESTREO (por familia y papel) ---
function renderSampling(model){
  const wrap = document.querySelector(`.sampling-block[data-model="${model}"]`);
  const role = roleOf(state.dir, model);
  const s = state.sampling[model][role];
  const schedOpts = (model === "ltx" ? ["ltxv", ...SCHEDULERS] : SCHEDULERS)
    .map(n => `<option value="${n}" ${n === s.scheduler ? "selected" : ""}>${n === "ltxv" ? "ltxv (LTXVScheduler)" : n}</option>`).join("");
  const samplerOpts = (SAMPLERS.includes(s.sampler) ? SAMPLERS : [s.sampler, ...SAMPLERS])
    .map(n => `<option value="${n}" ${n === s.sampler ? "selected" : ""}>${n}</option>`).join("");
  const nSig = Math.max(0, s.sigmas.split(",").filter(x => x.trim()).length - 1);
  const presets = (SIGMA_PRESETS[model]?.[role] || []).map((p, idx) => `<button type="button" class="ghost btn-mini" data-sig-preset="${idx}">${escapeHtml(p.label)}</button>`).join("");
  if(model === "ltx"){
    $("ltxAttnBackend").value = s.attnBackend || "comfy kitchen attention";
    $("ltxVideoCfg").value = s.videoCfg ?? 1.0;
    $("ltxAudioCfg").value = s.audioCfg ?? 1.0;
    updateNegLtxHint();
  } else {
    $("h3AttnBackend").value = s.attnBackend || "comfy kitchen attention";
    $("h3TiledDecode").checked = !!s.tiledDecode;
  }
  wrap.innerHTML = `
    <div class="row"><label>Sampler <span class="hint">(${role === "p1" ? "pase 1 · base" : "pase 2 · refinado"})</span></label><select data-f="sampler">${samplerOpts}</select></div>
    <div class="seed-toggle"><div class="seg ${s.mode === "manual" ? "on" : ""}" data-mode="manual">Sigmas manuales</div><div class="seg ${s.mode === "scheduler" ? "on" : ""}" data-mode="scheduler">Scheduler + steps</div></div>
    <div data-show="manual" style="${s.mode === "manual" ? "" : "display:none"}">
      ${presets ? `<div class="sig-presets">${presets}</div>` : ""}
      <div class="row"><label>Sigmas <span class="hint" data-f="sigHint">(${nSig} pasos)</span> <button class="ghost btn-mini" data-act="resetSig" title="Restaurar las sigmas del workflow">↺</button></label><textarea class="sigmas-text" data-f="sigmas" spellcheck="false">${escapeHtml(s.sigmas)}</textarea></div>
    </div>
    <div data-show="scheduler" style="${s.mode === "scheduler" ? "" : "display:none"}">
      <div class="two-col"><div class="row"><label>Scheduler</label><select data-f="scheduler">${schedOpts}</select></div><div class="row"><label>Steps</label><input type="number" data-f="steps" min="1" max="200" step="1" value="${s.steps}"></div></div>
      <div class="row slider-row"><label>Denoise</label><input type="range" data-f="denoise" min="0.05" max="1" step="0.01" value="${s.denoise}"><div class="slider-val" data-f="denoiseVal">${Number(s.denoise).toFixed(2)}</div></div>
    </div>`;
  wrap.querySelector('[data-f="sampler"]').addEventListener("change", e => { s.sampler = e.target.value; saveState(); });
  wrap.querySelectorAll("[data-mode]").forEach(seg => seg.addEventListener("click", () => { s.mode = seg.dataset.mode; renderSampling(model); saveState(); }));
  wrap.querySelectorAll("[data-sig-preset]").forEach(btn => btn.addEventListener("click", () => {
    const p = SIGMA_PRESETS[model][role][parseInt(btn.dataset.sigPreset, 10)];
    if(!p) return;
    s.mode = "manual"; s.sigmas = p.sigmas; s.sampler = p.sampler;
    renderSampling(model); saveState();
  }));
  const sig = wrap.querySelector('[data-f="sigmas"]');
  sig.addEventListener("input", () => {
    s.sigmas = sig.value;
    wrap.querySelector('[data-f="sigHint"]').textContent = `(${Math.max(0, s.sigmas.split(",").filter(x => x.trim()).length - 1)} pasos)`;
    saveState();
  });
  wrap.querySelector('[data-act="resetSig"]').addEventListener("click", (e) => {
    e.preventDefault();
    const dir = Object.keys(DIRS).find(d => roleOf(d, model) === role);
    s.sigmas = samplingFromGraph(dir, model).sigmas;
    renderSampling(model); saveState();
  });
  wrap.querySelector('[data-f="scheduler"]').addEventListener("change", e => { s.scheduler = e.target.value; saveState(); });
  wrap.querySelector('[data-f="steps"]').addEventListener("change", e => { s.steps = Math.max(1, parseInt(e.target.value, 10) || 1); saveState(); });
  const dn = wrap.querySelector('[data-f="denoise"]');
  dn.addEventListener("input", () => { s.denoise = parseFloat(dn.value); wrap.querySelector('[data-f="denoiseVal"]').textContent = s.denoise.toFixed(2); saveState(); });
  if(model === "h3") renderSparse();
}
$("ltxAttnBackend").addEventListener("change", e => { state.sampling.ltx[roleOf(state.dir, "ltx")].attnBackend = e.target.value; saveState(); });
$("h3AttnBackend").addEventListener("change", e => { state.sampling.h3[roleOf(state.dir, "h3")].attnBackend = e.target.value; saveState(); });
$("h3TiledDecode").addEventListener("change", e => { state.sampling.h3[roleOf(state.dir, "h3")].tiledDecode = e.target.checked; saveState(); });
$("ltxVideoCfg").addEventListener("change", e => { state.sampling.ltx[roleOf(state.dir, "ltx")].videoCfg = Math.max(1, parseFloat(e.target.value) || 1); updateNegLtxHint(); saveState(); });
$("ltxAudioCfg").addEventListener("change", e => { state.sampling.ltx[roleOf(state.dir, "ltx")].audioCfg = Math.max(1, parseFloat(e.target.value) || 1); updateNegLtxHint(); saveState(); });

// --- UI: SPARSE (H3, por papel) ---
function h3Sparse(){ return state.sampling.h3[roleOf(state.dir, "h3")].sparse; }
function sliderRow(label, f, min, max, step, val, fmt){
  return `<div class="row slider-row"><label>${label}</label><input type="range" data-sp="${f}" min="${min}" max="${max}" step="${step}" value="${val}"><div class="slider-val" data-spv="${f}">${fmt(val)}</div></div>`;
}
const H3_SPARSE_BACKENDS = [
  ["Kitchen INT8 64Q x 32KV (Quality)", "Kitchen INT8 64Q×32KV (calidad, recomendado 5070 Ti)"],
  ["Kitchen INT8 64Q x 128KV (Faster)", "Kitchen INT8 64Q×128KV (rápido)"],
  ["Kitchen INT8 64Q x 64KV (Quality)", "Kitchen INT8 64Q×64KV"],
  ["auto", "Auto (fallback automático)"],
];
function renderSparse(){
  const sp = h3Sparse();
  $("h3Sparse").value = sp.mode;
  const f2 = v => Number(v).toFixed(2), pct = v => `${Number(v).toFixed(1)}%`;
  let html = "";
  if(sp.mode === "sol-attn" || sp.mode === "sla" || sp.mode === "bsvsa"){
    html += sp.mode === "sol-attn" ? sliderRow("Tau (más alto = más disperso)", "tau", 0, 4, 0.05, sp.tau, f2) : sliderRow("keep_percent", "keep", 0.5, 95, 0.5, sp.keep, pct);
    html += sliderRow("Inicio (start_percent)", "start", 0, 1, 0.01, sp.start, f2);
    html += sliderRow("Fin (end_percent)", "end", 0, 1, 0.01, sp.end, f2);
    html += `<div class="row"><label>min_tokens <span class="hint">(por debajo, atención densa)</span></label><input type="number" data-sp="minTokens" min="0" step="512" value="${sp.minTokens}"></div>`;
  } else if(sp.mode === "vsa"){
    html += sliderRow("keep_percent VSA", "vsaKeep", 1, 100, 0.5, sp.vsaKeep, pct);
  } else if(sp.mode === "h3sparse"){
    const bOpts = H3_SPARSE_BACKENDS.map(([val, lbl]) => `<option value="${escapeHtml(val)}" ${(sp.h3Backend || "Kitchen INT8 64Q x 32KV (Quality)") === val ? "selected" : ""}>${escapeHtml(lbl)}</option>`).join("");
    const hb = sp.headBudgets || "Calibrated";
    html += `<div class="row"><label>Backend sparse</label><select data-sp="h3Backend">${bOpts}</select></div>`;
    html += sliderRow("video_budget", "budget", 0.05, 1, 0.01, sp.budget, f2);
    html += `<div class="two-col">
      <div class="row"><label>Early steps <span class="hint">(rampa)</span></label><input type="number" data-sp="earlySteps" min="0" max="20" step="1" value="${sp.earlySteps ?? 2}"></div>
      <div class="row"><label>Per-head budgets</label><select data-sp="headBudgets"><option value="Calibrated" ${hb === "Calibrated" ? "selected" : ""}>Calibrated (recomendado)</option><option value="Off" ${hb === "Off" ? "selected" : ""}>Off</option></select></div>
    </div>`;
  }
  $("sparseParams").innerHTML = html;
  $("sparseParams").querySelectorAll("[data-sp]").forEach(inp => inp.addEventListener("input", () => {
    const f = inp.dataset.sp;
    if(f === "h3Backend" || f === "headBudgets") sp[f] = inp.value;
    else sp[f] = (f === "minTokens" || f === "earlySteps") ? (parseInt(inp.value, 10) || 0) : parseFloat(inp.value);
    const v = $("sparseParams").querySelector(`[data-spv="${f}"]`);
    if(v) v.textContent = (f === "keep" || f === "vsaKeep") ? pct(sp[f]) : f2(sp[f]);
    saveState();
  }));
  const keep = fastH3TrainedKeep(state.models.h3.unet);
  $("h3MemOpt").checked = sp.memOpt;
  $("h3MemMode").value = sp.memMode || "Standard";
  $("h3MemModeRow").style.display = sp.memOpt ? "" : "none";
  $("h3AimdoResidency").value = sp.aimdoResidency || "stock";
  const memSkipped = sp.memOpt && !memOptApplies(sp, state.models.h3.unet);
  $("sparseHint").textContent = [
    keep != null ? `Checkpoint FastH3: entrenado con VSA al ${keep}% (otros modos degradan el resultado).` : (sp.mode === "vsa" ? "VSA solo funciona con FastH3 (al generar hará fallback automático a H3 Sparse)." : ""),
    sp.mode === "bsvsa" ? "VSA de ComfyUI: sin capas to_gate_compress solo corre la fase fina (lo que usa el workflow oficial de 10Eros Max, al 10%)." : "",
    memSkipped ? "⚠️ Memory Optimization se omite con Block Sparse (usa H3 Sparse, VSA o atención densa)." : "",
  ].filter(Boolean).join(" ");
  renderLoraHints();
}
// Block Sparse core usa su propio productor por chunks; H3-Optimizations compone con H3 Sparse, VSA (FastH3) y densa.
function memOptApplies(sp){ return sp.memOpt && (sp.mode === "h3sparse" || sp.mode === "none" || sp.mode === "vsa"); }
$("h3Sparse").addEventListener("change", (e) => {
  _autoPrevSparseMode[roleOf(state.dir, "h3")] = null;
  h3Sparse().mode = e.target.value;
  renderSparse(); renderAutoTuneHint(); saveState();
});
$("h3MemOpt").addEventListener("change", (e) => { h3Sparse().memOpt = e.target.checked; renderSparse(); renderAutoTuneHint(); saveState(); });
$("h3MemMode").addEventListener("change", (e) => { h3Sparse().memMode = e.target.value; renderAutoTuneHint(); saveState(); });
$("h3AimdoResidency").addEventListener("change", (e) => { h3Sparse().aimdoResidency = e.target.value; renderAutoTuneHint(); saveState(); });
// FastH3 se entrenó con VSA: al elegirlo se fija VSA con su keep_percent en ambos papeles;
// al volver a un checkpoint estándar, VSA hace fallback a H3 Sparse para no fallar.
function applyFastH3Rule(){
  const keep = fastH3TrainedKeep(state.models.h3.unet);
  if(keep != null){
    for(const role of ["p1", "p2"]){
      state.sampling.h3[role].sparse.mode = "vsa";
      state.sampling.h3[role].sparse.vsaKeep = keep;
    }
    log(`ℹ️ Checkpoint FastH3: atención fijada en VSA con keep_percent ${keep}% (valor entrenado).`, "l-info");
  } else {
    let switched = false;
    for(const role of ["p1", "p2"]){
      if(state.sampling.h3[role].sparse.mode === "vsa"){
        state.sampling.h3[role].sparse.mode = "h3sparse";
        switched = true;
      }
    }
    if(switched){
      log("ℹ️ Checkpoint estándar (sin FastH3): VSA cambiado automáticamente a H3 Sparse Advanced.", "l-info");
      if(state.autoTune) applyDynamicTuning({ silent: true });
    }
  }
  renderSparse();
  renderAutoTuneHint();
}

// --- UI: DIRECCIÓN ---
function renderDirection(){
  const d = DIRS[state.dir];
  $("segDirL2H").classList.toggle("on", state.dir === "ltx_h3");
  $("segDirH2L").classList.toggle("on", state.dir === "h3_ltx");
  $("roleLtx").textContent = roleOf(state.dir, "ltx") === "p1" ? "pase 1 · base" : "pase 2 · refinado";
  $("roleH3").textContent = roleOf(state.dir, "h3") === "p1" ? "pase 1 · base" : "pase 2 · refinado";
  $("chainP1").textContent = `${MODEL_LABEL[d.p1]} · pase 1`;
  $("chainP2").textContent = `${MODEL_LABEL[d.p2]} · refinado`;
  $("dirHint").textContent = `${MODEL_LABEL[d.p1]} genera la base; ${MODEL_LABEL[d.p2]} la refina (upscaler latente ${d.p2 === "h3" ? "H3 3D o 2D" : "LTX espacial"}).`;
  // Paneles en el orden del pipeline.
  const col = $("panelLtx").parentNode;
  if(d.p1 === "h3") col.insertBefore($("panelH3"), $("panelLtx"));
  else col.insertBefore($("panelLtx"), $("panelH3"));
  $("upscalerLabel").textContent = `Upscaler (${MODEL_LABEL[d.p2]})`;
  fillSelect($("latentUpscaler"), MODEL_LISTS.upscaler(d.p2), state.upscaler[state.dir]);
  renderUpscaleSharpness();
  renderSampling("ltx"); renderSampling("h3");
  renderLoraHints();
  updateResHint();
  if(typeof updateVcGuideControl === "function") updateVcGuideControl();
  if(typeof updateVideoConcatHints === "function") updateVideoConcatHints();
}
function setDirection(dir){
  if(dir === state.dir) return;
  state.dir = dir;
  renderDirection();
  applyDynamicTuning({ allowScaleAdjust: true });
  saveState();
  log(`⇄ Dirección: ${MODEL_LABEL[DIRS[dir].p1]} → ${MODEL_LABEL[DIRS[dir].p2]}.`, "l-ok");
}
$("segDirL2H").addEventListener("click", () => setDirection("ltx_h3"));
$("segDirH2L").addEventListener("click", () => setDirection("h3_ltx"));
$("btnSwapDir").addEventListener("click", () => setDirection(state.dir === "ltx_h3" ? "h3_ltx" : "ltx_h3"));
// La nitidez solo existe en el upscaler H3 2D.
function renderUpscaleSharpness(){
  $("upscaleSharpRow").style.display = isH3LatentUp2D($("latentUpscaler").value) ? "" : "none";
  $("upscaleSharp").value = state.upscaleSharpness; $("upscaleSharpVal").textContent = state.upscaleSharpness;
}
$("latentUpscaler").addEventListener("change", e => { state.upscaler[state.dir] = e.target.value; renderUpscaleSharpness(); saveState(); });
$("upscaleSharp").addEventListener("input", e => { state.upscaleSharpness = parseInt(e.target.value, 10); $("upscaleSharpVal").textContent = state.upscaleSharpness; saveState(); });
$("upscaleBy").addEventListener("input", () => {
  _autoClampedScale = false;
  state.upscaleBy = parseFloat($("upscaleBy").value);
  $("upscaleByVal").textContent = state.upscaleBy.toFixed(2) + "x";
  applyDynamicTuning({ allowScaleAdjust: false, silent: true });
  saveState();
});

// --- UI: RESOLUCIÓN, FRAMES, AUTO-AJUSTE 16 GB, SEMILLA ---
const nearest32 = v => Math.max(256, Math.round(v / 32) * 32);
function isLtxFrames(n){ return n >= 9 && (n - 1) % 8 === 0; }
function isH3Frames(n){ return n >= 5 && (n - 5) % 17 === 0; }
function alignH3Frames(n){
  let f = Math.max(5, Math.round(n));
  while((f - 5) % 17 !== 0) f++;
  return f;
}
function h3TokenStats(w, h, upscaleBy, frames, dir){
  const w2 = nearest32(w * upscaleBy), h2 = nearest32(h * upscaleBy);
  const h3W = dir === "ltx_h3" ? w2 : w, h3H = dir === "ltx_h3" ? h2 : h;
  const h3F = alignH3Frames(frames);
  const latT = h3F <= 5 ? 2 : Math.floor((h3F - 5) / 17) * 5 + 2;
  const tokens = latT * Math.floor(h3W / 32) * Math.floor(h3H / 32);
  const tier = tokens < 60000 ? "Ligero" : tokens < 105000 ? "Medio" : tokens < 155000 ? "Alto" : "Extremo";
  return { w2, h2, h3W, h3H, h3F, latT, tokens, tier };
}

const H3_P2_STD_SIGMAS = "0.9035, 0.8000, 0.6316, 0.3158, 0.0000";
const H3_P2_LONG_SIGMAS = "0.8000, 0.6316, 0.3158, 0.0000";
let _autoClampedScale = false;
const _autoPrevSparseMode = { p1: null, p2: null };

function renderAutoTuneHint(){
  const st = h3TokenStats(state.width, state.height, state.upscaleBy, state.frames, state.dir);
  const k = Math.round(st.tokens / 1000);
  if(state.pass1Only && state.dir === "ltx_h3"){
    $("autoTuneHint").textContent = "Solo pase 1 (LTX): H3 no se ejecuta.";
    return;
  }
  const h3Smp = state.sampling.h3[roleOf(state.dir, "h3")];
  const sp = h3Smp.sparse;
  const parts = [`H3: ~${k}k tokens (${st.tier}, ${st.h3W}×${st.h3H}·${st.h3F}f)`];
  if(!state.autoTune){
    parts.push("auto-ajuste desactivado");
  } else {
    const spDesc = sp.mode === "sol-attn" ? `tau ${Number(sp.tau).toFixed(2)}`
      : (sp.mode === "h3sparse" ? `budget ${Math.round(sp.budget * 100)}%` : sp.mode);
    parts.push(spDesc);
    if(sp.memOpt) parts.push(`MemOpt (${sp.memMode === "Lower VRAM (slower)" ? "Lower VRAM" : "Standard"})`);
    if(sp.aimdoResidency && sp.aimdoResidency !== "stock") parts.push(`AIMDO ${sp.aimdoResidency}`);
    if(h3Smp.tiledDecode) parts.push("decode tiled");
  }
  $("autoTuneHint").textContent = parts.join(" · ");
}

function applyDynamicTuning({ allowScaleAdjust = false, silent = false } = {}){
  if(!state.autoTune){ renderAutoTuneHint(); return; }
  const changes = [];
  if(allowScaleAdjust && state.dir === "ltx_h3" && !state.pass1Only){
    const cur = h3TokenStats(state.width, state.height, state.upscaleBy, state.frames, state.dir);
    if(cur.tokens > 155000 && state.upscaleBy > 1.25){
      let best = 1.25;
      for(let s = Math.round(state.upscaleBy * 20) / 20; s >= 1.25; s = Math.round((s - 0.05) * 20) / 20){
        if(h3TokenStats(state.width, state.height, s, state.frames, state.dir).tokens <= 140000){ best = s; break; }
      }
      if(best < state.upscaleBy){
        state.upscaleBy = best;
        _autoClampedScale = true;
        $("upscaleBy").value = best;
        $("upscaleByVal").textContent = best.toFixed(2) + "x";
        changes.push(`escala ${best.toFixed(2)}x`);
      }
    } else if(_autoClampedScale && state.upscaleBy < 2.0){
      if(h3TokenStats(state.width, state.height, 2.0, state.frames, state.dir).tokens <= 140000){
        state.upscaleBy = 2.0;
        _autoClampedScale = false;
        $("upscaleBy").value = 2.0;
        $("upscaleByVal").textContent = "2.00x";
        changes.push("escala 2.00x");
      }
    }
  }

  const st = h3TokenStats(state.width, state.height, state.upscaleBy, state.frames, state.dir);
  const role = roleOf(state.dir, "h3");
  const h3Smp = state.sampling.h3[role];
  const sp = h3Smp.sparse;
  const isFastH3 = fastH3TrainedKeep(state.models.h3.unet) != null;
  const prevSummary = `${sp.mode}|${sp.tau}|${sp.budget}|${sp.memOpt}|${sp.memMode}|${sp.aimdoResidency}|${h3Smp.tiledDecode}|${h3Smp.sigmas}|${state.previewProfile}`;

  const restoreSparseMode = () => {
    if(_autoPrevSparseMode[role] && !isFastH3){
      sp.mode = _autoPrevSparseMode[role];
      _autoPrevSparseMode[role] = null;
      changes.push(`sparse ${sp.mode}`);
    }
  };
  const promoteToH3Sparse = () => {
    if((sp.mode === "sol-attn" || sp.mode === "sla" || sp.mode === "bsvsa") && !isFastH3){
      if(!_autoPrevSparseMode[role]) _autoPrevSparseMode[role] = sp.mode;
      sp.mode = "h3sparse";
      changes.push("H3 Sparse + MemOpt");
    }
  };

  if(st.tokens < 60000){
    restoreSparseMode();
    sp.memOpt = false; sp.memMode = "Standard"; sp.aimdoResidency = "stock"; h3Smp.tiledDecode = false;
    if(sp.mode === "sol-attn") sp.tau = 1.3;
    if(sp.mode === "h3sparse") sp.budget = 0.30;
  } else if(st.tokens < 105000){
    restoreSparseMode();
    h3Smp.tiledDecode = (st.h3F >= 209 && st.h3W * st.h3H >= 1536 * 896);
    sp.aimdoResidency = st.tokens >= 85000 ? "0 blocks" : "stock";
    if(memOptApplies({ ...sp, memOpt: true })){ sp.memOpt = true; sp.memMode = "Standard"; }
    if(sp.mode === "sol-attn") sp.tau = 1.45;
    if(sp.mode === "h3sparse") sp.budget = 0.25;
  } else if(st.tokens < 155000){
    promoteToH3Sparse();
    h3Smp.tiledDecode = true;
    state.previewProfile = "light";
    sp.aimdoResidency = "0 blocks";
    if(memOptApplies({ ...sp, memOpt: true })){
      sp.memOpt = true;
      sp.memMode = st.tokens > 130000 ? "Lower VRAM (slower)" : "Standard";
    }
    if(sp.mode === "sol-attn") sp.tau = 1.60;
    if(sp.mode === "h3sparse") sp.budget = 0.20;
  } else {
    promoteToH3Sparse();
    h3Smp.tiledDecode = true;
    state.previewProfile = "light";
    sp.aimdoResidency = "0 blocks";
    if(memOptApplies({ ...sp, memOpt: true })){ sp.memOpt = true; sp.memMode = "Lower VRAM (slower)"; }
    if(sp.mode === "sol-attn") sp.tau = 1.75;
    if(sp.mode === "h3sparse") sp.budget = 0.15;
  }

  // En clips > 345f (p. ej. 481f), bajar sigma inicial de H3 en LTX->H3 para evitar deriva RoPE.
  if(state.dir === "ltx_h3" && h3Smp.mode === "manual"){
    const curSig = (h3Smp.sigmas || "").trim();
    if(state.frames > 345 && curSig === H3_P2_STD_SIGMAS){
      h3Smp.sigmas = H3_P2_LONG_SIGMAS;
      changes.push("sigmas H3 0.80 (coherencia >15s)");
    } else if(state.frames <= 345 && curSig === H3_P2_LONG_SIGMAS){
      h3Smp.sigmas = H3_P2_STD_SIGMAS;
      changes.push("sigmas H3 estándar");
    }
  }

  $("previewProfile").value = state.previewProfile || "light";
  renderSampling("h3");
  updateResHint();

  const nextSummary = `${sp.mode}|${sp.tau}|${sp.budget}|${sp.memOpt}|${sp.memMode}|${sp.aimdoResidency}|${h3Smp.tiledDecode}|${h3Smp.sigmas}|${state.previewProfile}`;
  if(!silent && (changes.length || prevSummary !== nextSummary)){
    const spDesc = sp.mode === "sol-attn" ? `tau ${sp.tau.toFixed(2)}`
      : (sp.mode === "h3sparse" ? `H3 Sparse ${Math.round(sp.budget * 100)}%` : sp.mode);
    const aimdoDesc = sp.aimdoResidency && sp.aimdoResidency !== "stock" ? `, AIMDO ${sp.aimdoResidency}` : "";
    log(`⚙️ Auto-ajuste 16 GB (${st.tier}, ~${Math.round(st.tokens / 1000)}k tokens H3): ${changes.length ? changes.join(", ") + " · " : ""}${h3Smp.tiledDecode ? "decode tiled, " : ""}${spDesc}${sp.memOpt ? `, MemOpt ${sp.memMode}` : ""}${aimdoDesc}.`, "l-info");
  }
}

function updateResHint(){
  const w = state.width, h = state.height;
  const w2 = nearest32(w * state.upscaleBy), h2 = nearest32(h * state.upscaleBy);
  let final = `${w2}×${h2}`;
  if(state.rtx.enabled && (state.rtx.engine === "relayvsr" || !/^(DENOISE|DEBLUR)_/.test(state.rtx.quality))){
    final += ` → ${state.rtx.engine === "relayvsr" ? "RelayVSR" : "RTX"} ${state.rtx.scale}x ≈ ${Math.round(w2 * state.rtx.scale)}×${Math.round(h2 * state.rtx.scale)}`;
  }
  $("resHint").textContent = $("upscaleResHint").textContent = state.pass1Only
    ? `Solo pase 1: ${w}×${h} px (${getFriendlyRatio(w, h)})`
    : `Pase 1: ${w}×${h} · refinado: ${final} px (${getFriendlyRatio(w, h)})`;
  const f = state.frames, fps = state.rife.enabled ? FPS * state.rife.multiplier : FPS;
  const notes = [];
  if(!isLtxFrames(f)) notes.push("⚠️ LTX necesita 8n+1");
  if(!isH3Frames(f)) notes.push("H3 lo ajusta a 17k+5 (válidos para ambos: 73, 209, 345, 481)");
  $("framesHint").textContent = `${(f / FPS).toFixed(2)} s a ${FPS} fps${state.rife.enabled ? ` · ${fps} fps tras interpolar` : ""}${notes.length ? " · " + notes.join(" · ") : ""}`;
  renderAutoTuneHint();
  if(typeof updateVideoConcatHints === "function") updateVideoConcatHints();
}
function setRes(w, h){
  state.width = nearest32(w); state.height = nearest32(h);
  $("width").value = state.width; $("height").value = state.height;
  applyDynamicTuning({ allowScaleAdjust: true });
  saveState();
}
$("width").addEventListener("change", () => setRes(parseInt($("width").value, 10) || 768, state.height));
$("height").addEventListener("change", () => setRes(state.width, parseInt($("height").value, 10) || 448));
document.querySelectorAll("#resPresets [data-w]").forEach(b => b.addEventListener("click", () => setRes(+b.dataset.w, +b.dataset.h)));
document.querySelectorAll("#framePresets [data-frames]").forEach(b => b.addEventListener("click", () => {
  state.frames = parseInt(b.dataset.frames, 10) || 73;
  $("frames").value = state.frames; applyDynamicTuning({ allowScaleAdjust: true }); saveState();
}));
$("frames").addEventListener("change", () => {
  let f = Math.max(9, parseInt($("frames").value, 10) || 73);
  if(!isLtxFrames(f)){ f = Math.round((f - 1) / 8) * 8 + 1; log(`ℹ️ Fotogramas ajustados a ${f} (LTX necesita 8n+1).`, "l-info"); }
  state.frames = f; $("frames").value = f; applyDynamicTuning({ allowScaleAdjust: true }); saveState();
});
$("autoTune").addEventListener("change", () => {
  state.autoTune = $("autoTune").checked;
  if(state.autoTune) applyDynamicTuning({ allowScaleAdjust: true });
  else renderAutoTuneHint();
  saveState();
});
$("batchSize").addEventListener("change", () => { state.batch = Math.max(1, parseInt($("batchSize").value, 10) || 1); saveState(); });
function setSeedMode(mode){
  state.seedMode = mode;
  $("segRandom").classList.toggle("on", mode === "random");
  $("segFixed").classList.toggle("on", mode === "fixed");
  $("seedVal").disabled = mode === "random";
  saveState();
}
$("segRandom").addEventListener("click", () => setSeedMode("random"));
$("segFixed").addEventListener("click", () => setSeedMode("fixed"));
$("seedVal").addEventListener("change", () => { state.seed = parseInt($("seedVal").value, 10) || 0; saveState(); });

// --- UI: PROMPTS Y LLM ---
function setPromptMode(mode){
  state.promptMode = mode;
  $("segPromptOllama").classList.toggle("on", mode === "ollama");
  $("segPromptManual").classList.toggle("on", mode === "manual");
  $("llmControls").style.display = mode === "ollama" ? "" : "none";
  document.querySelectorAll(".sysprompt-block").forEach(b => b.style.display = mode === "ollama" ? "" : "none");
  const hint = mode === "ollama" ? "(lo rellena Ollama al generar)" : "(se envía tal cual)";
  $("promptLtxHint").textContent = hint; $("promptH3Hint").textContent = hint;
  if($("vcLlmImageRow")) $("vcLlmImageRow").style.display = mode === "ollama" ? "" : "none";
  if(typeof renderVcSectionCards === "function") renderVcSectionCards();
  saveState();
}
$("segPromptOllama").addEventListener("click", () => setPromptMode("ollama"));
$("segPromptManual").addEventListener("click", () => setPromptMode("manual"));
for(const [id, key] of [["promptLtx", "promptLtx"], ["promptH3", "promptH3"], ["negLtx", "negLtx"]]){
  $(id).addEventListener("input", () => { state[key] = $(id).value; saveState(); });
}
$("prompt").addEventListener("input", saveState);
function updateLlmKeepAliveHint(){
  const val = $("llmModel").value || "";
  const isCpp = val.startsWith("llamacpp:");
  const isBasalt = val.startsWith("basalt:");
  const el = $("llmKeepAliveHint");
  el.style.display = (isCpp || isBasalt) ? "block" : "none";
  if(isBasalt){
    el.textContent = "ℹ️ Basalt ignora keep_alive y libera la VRAM automáticamente al quedar inactivo.";
  } else if(isCpp){
    el.textContent = "ℹ️ llama.cpp ignora keep_alive y mantiene el modelo en VRAM/RAM hasta detener el servidor.";
  } else {
    el.textContent = "";
  }
}
$("llmModel").addEventListener("change", () => { state.llm.model = $("llmModel").value; updateLlmKeepAliveHint(); saveState(); });
$("llmUrl").addEventListener("change", () => { state.llm.url = $("llmUrl").value.trim(); saveState(); });
$("llmTemp").addEventListener("input", () => { state.llm.temp = parseFloat($("llmTemp").value); $("llmTempVal").textContent = state.llm.temp.toFixed(2); saveState(); });
$("llmCtx").addEventListener("change", () => { state.llm.ctx = parseInt($("llmCtx").value, 10) || 8192; saveState(); });
$("llmKeepAlive").addEventListener("change", () => { state.llm.keepAlive = parseInt($("llmKeepAlive").value, 10) || 0; saveState(); });

// Modelos de Ollama, llama.cpp y Basalt vistos a través del proxy de serve.py.
async function loadLlmModels(){
  const sel = $("llmModel");
  const get = async (url, pick) => {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(3500) }); return r.ok ? pick(await r.json()) : []; }
    catch(_){ return []; }
  };
  const [bas, cpp, oll] = await Promise.all([
    get("/basalt/v1/models", d => (d.data || []).map(m => m.id || m.name)),
    get("/llamacpp/v1/models", d => (d.data || []).map(m => m.id || m.name)),
    get("/api/tags", d => (d.models || []).map(m => m.name)),
  ]);
  sel.innerHTML = '<option value="">-- Seleccionar modelo --</option>';
  for(const [label, prefix, names] of [["Basalt", "basalt", bas], ["llama.cpp", "llamacpp", cpp], ["Ollama", "ollama", oll]]){
    if(!names.length) continue;
    const grp = document.createElement("optgroup");
    grp.label = label;
    for(const n of names){ const o = document.createElement("option"); o.value = `${prefix}:${n}`; o.textContent = n; grp.appendChild(o); }
    sel.appendChild(grp);
  }
  const saved = state.llm.model;
  if(saved && !sel.querySelector(`option[value="${CSS.escape(saved)}"]`)){
    const o = document.createElement("option"); o.value = saved; o.textContent = saved.replace(/^[a-z]+:/, "") + " (no disponible ahora)"; sel.appendChild(o);
  }
  sel.value = saved || (sel.querySelector("optgroup option")?.value || "");
  state.llm.model = sel.value;
  updateLlmKeepAliveHint();
}
// URL que usará el nodo OllamaConnectivityV2 (vista desde ComfyUI).
function llmTarget(llm){
  const [kind, ...rest] = (llm.model || "").split(":");
  const model = rest.join(":");
  let defaultUrl = LLM_LLAMACPP_URL;
  if(kind === "ollama") defaultUrl = LLM_OLLAMA_URL;
  else if(kind === "basalt") defaultUrl = (typeof LLM_BASALT_URL !== "undefined" ? LLM_BASALT_URL : "http://127.0.0.1:8090");
  const url = llm.url || defaultUrl;
  return { url, model: model || llm.model };
}

// --- UI: REFINADO DE ELEMENTOS (ComfyUI-H3-FaceRefine) ---
const ELEMENT_REFINE = {
  face:  { label: "Rostro", detector: "face_yolov8m.pt", cropFactor: 3.0, prompt: "same person, same facial expression, natural skin texture, ultra high detail, sharp focus" },
  hands: { label: "Manos", detector: "hand_yolov8s.pt", cropFactor: 2.8, prompt: "detailed realistic hands, 5 distinct fingers, natural fingernails, high quality skin texture, sharp focus" },
  hair:  { label: "Cabello", detector: "hair_yolov8n-seg_60.pt", cropFactor: 2.2, prompt: "detailed strands of hair, natural hair flow, clean scalp, high definition, sharp focus" },
  skin:  { label: "Piel", detector: "skin_yolov8m-seg_400.pt", cropFactor: 2.5, prompt: "smooth natural skin texture, realistic pores, fine details, sharp focus, 8k" },
  body:  { label: "Cuerpo", detector: "person_yolov8m-seg.pt", cropFactor: 1.3, prompt: "detailed clothing fabric, realistic anatomy, natural posture, ultra high definition" },
};
const REF_FACE_PROMPT = "<Picture 1> photorealistic face of this person, realistic eyes, detailed facial features, natural skin texture";
// Pasadas en cadena: una, o dos en el combo rostro + manos y con dos objetivos.
function refinePasses(fr){
  const combo = fr.target === "face_hands", dual = fr.select === "dual_faces";
  const el = combo ? "face" : fr.target;
  const ranked = ["centre_most", "left_most", "right_most"].includes(fr.select);
  const passes = [{ el, select: ranked ? fr.select : "largest_face", index: fr.select === "second_face" ? 1 : 0 }];
  if(combo) passes.push({ el: "hands", select: "largest_face", index: 0 });
  else if(dual) passes.push({ el, select: "largest_face", index: 1 });
  return passes;
}
const refineLabel = (fr) => [...new Set(refinePasses(fr).map(p => ELEMENT_REFINE[p.el].label))].join(" + ") + (fr.target !== "face_hands" && fr.select === "dual_faces" ? " ×2" : "");
function renderFaceRefine(){
  const fr = state.faceRefine;
  $("segFaceRefineOn").classList.toggle("on", fr.enabled);
  $("segFaceRefineOff").classList.toggle("on", !fr.enabled);
  $("faceRefineControls").style.display = fr.enabled ? "block" : "none";
  $("faceRefineTarget").value = fr.target;
  $("faceRefineCanvasMode").value = String(fr.canvas);
  $("faceRefineSteps").value = fr.steps; $("faceRefineStepsVal").textContent = fr.steps;
  $("faceRefineDenoise").value = fr.denoise; $("faceRefineDenoiseVal").textContent = fr.denoise.toFixed(2);
  $("faceRefineFeather").value = fr.feather; $("faceRefineFeatherVal").textContent = fr.feather + " px";
  const passes = refinePasses(fr);
  const crop = fr.cropFactor ?? ELEMENT_REFINE[passes[0].el].cropFactor;
  $("faceRefineCrop").value = crop; $("faceRefineCropVal").textContent = crop.toFixed(1) + "x";
  $("faceRefineCropHint").textContent = fr.cropFactor == null ? "(por defecto)" : "(doble clic: por defecto)";
  $("faceRefineSelectMode").value = fr.select;
  $("faceRefineAdaptiveToggle").checked = !!fr.adaptiveDenoise;
  // Las referencias de identidad solo valen para rostros; la segunda, con dos objetivos.
  $("refFaceRow").style.display = passes[0].el === "face" ? "" : "none";
  $("refFace2Dropzone").style.display = passes[1]?.el === "face" ? "" : "none";
}
const refineSet = (fn) => () => { fn(state.faceRefine); renderFaceRefine(); saveState(); };
$("segFaceRefineOn").addEventListener("click", refineSet(fr => fr.enabled = true));
$("segFaceRefineOff").addEventListener("click", refineSet(fr => fr.enabled = false));
$("faceRefineTarget").addEventListener("change", refineSet(fr => { fr.target = $("faceRefineTarget").value; fr.cropFactor = null; }));
$("faceRefineCanvasMode").addEventListener("change", refineSet(fr => fr.canvas = parseInt($("faceRefineCanvasMode").value, 10)));
$("faceRefineSteps").addEventListener("input", refineSet(fr => fr.steps = parseInt($("faceRefineSteps").value, 10)));
$("faceRefineDenoise").addEventListener("input", refineSet(fr => fr.denoise = parseFloat($("faceRefineDenoise").value)));
$("faceRefineFeather").addEventListener("input", refineSet(fr => fr.feather = parseInt($("faceRefineFeather").value, 10)));
$("faceRefineCrop").addEventListener("input", refineSet(fr => fr.cropFactor = parseFloat($("faceRefineCrop").value)));
$("faceRefineCrop").addEventListener("dblclick", refineSet(fr => fr.cropFactor = null));
$("faceRefineSelectMode").addEventListener("change", refineSet(fr => fr.select = $("faceRefineSelectMode").value));
$("faceRefineAdaptiveToggle").addEventListener("change", refineSet(fr => fr.adaptiveDenoise = $("faceRefineAdaptiveToggle").checked));

// Caras de referencia (identidad), guardadas en IndexedDB como la imagen de inicio.
const refFaces = [null, null];
function showRefFace(slot){
  const face = refFaces[slot - 1], img = $(`refFace${slot}Img`);
  if(face) img.src = face.dataUrl; else img.removeAttribute("src");
  $(`refFace${slot}Preview`).style.display = face ? "" : "none";
  $(`refFace${slot}Placeholder`).style.display = face ? "none" : "";
}
function handleRefFaceFile(slot, file, opts = {}){
  if(!file || !/^image\//.test(file.type || "image/png")){ log("⚠️ Solo se admiten imágenes como cara de referencia.", "l-warn"); return; }
  const reader = new FileReader();
  reader.onload = () => {
    refFaces[slot - 1] = { file, dataUrl: reader.result, uploaded: null };
    showRefFace(slot);
    if(opts.restored) return;
    storeInputImage(file, `refFace${slot}`);
    log(`👤 Cara de referencia ${slot} cargada: ${file.name || "imagen"}.`, "l-ok");
  };
  reader.readAsDataURL(file);
}
function clearRefFace(slot){ refFaces[slot - 1] = null; storeInputImage(null, `refFace${slot}`); showRefFace(slot); }
async function loadRefFaceFromComfy(slot, media){
  try {
    const r = await fetch(mediaViewUrl(media));
    if(!r.ok) throw new Error("HTTP " + r.status);
    const blob = await r.blob();
    const file = new File([blob], media.filename, { type: blob.type || "image/png" });
    handleRefFaceFile(slot, file, { restored: true });
    storeInputImage(file, `refFace${slot}`);
  } catch(e){ clearRefFace(slot); log(`⚠️ No se pudo recuperar la cara de referencia ${slot}: ${e.message}`, "l-warn"); }
}
[1, 2].forEach(slot => {
  const dz = $(`refFace${slot}Dropzone`), input = $(`refFace${slot}FileInput`);
  dz.addEventListener("click", () => input.click());
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("change", () => { if(input.files[0]) handleRefFaceFile(slot, input.files[0]); input.value = ""; });
  $(`refFace${slot}Clear`).addEventListener("click", (e) => { e.stopPropagation(); clearRefFace(slot); });
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("drag"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag"));
  dz.addEventListener("drop", (e) => {
    dz.classList.remove("drag");
    if(e.dataTransfer.files && e.dataTransfer.files.length){ e.preventDefault(); handleRefFaceFile(slot, e.dataTransfer.files[0]); }
  });
  enableInterUIDrop(dz, (file) => handleRefFaceFile(slot, file));
});

// --- UI: POST (INTERPOLACIÓN / RTX / COLOR GRADING) ---
$("postFxLutSelect").innerHTML = `<option value="">${AVAILABLE_LUTS.length ? "-- Seleccionar LUT (.cube) --" : "-- Sin LUTs (.cube) disponibles --"}</option>`
  + AVAILABLE_LUTS.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n.replace(/\.cube$/i, ""))}</option>`).join("");
function renderPost(){
  $("segRifeOn").classList.toggle("on", state.rife.enabled);
  $("segRifeOff").classList.toggle("on", !state.rife.enabled);
  $("rifeControls").style.display = state.rife.enabled ? "block" : "none";
  $("rifeEngine").value = state.rife.engine;
  $("rifeMultiplier").value = String(state.rife.multiplier);
  $("rifeModelRow").style.display = state.rife.engine === "rife" ? "" : "none";
  fillSelect($("rifeModel"), AVAILABLE_INTERP_MODELS, state.rife.model);
  $("segRtxOn").classList.toggle("on", state.rtx.enabled);
  $("segRtxOff").classList.toggle("on", !state.rtx.enabled);
  $("rtxControls").style.display = state.rtx.enabled ? "block" : "none";
  const relay = state.rtx.engine === "relayvsr";
  $("rtxEngine").value = state.rtx.engine;
  $("rtxQualityRow").style.display = relay ? "none" : "";
  $("relayDetailRow").style.display = $("relayHint").style.display = relay ? "" : "none";
  $("rtxQuality").value = state.rtx.quality;
  $("rtxScale").value = String(state.rtx.scale);
  $("relayDetail").value = String(state.rtx.detail);
  $("relayDetailVal").textContent = state.rtx.detail.toFixed(2);
  const fx = state.postfx;
  $("segPostFxOn").classList.toggle("on", fx.enabled);
  $("segPostFxOff").classList.toggle("on", !fx.enabled);
  $("postFxControls").style.display = fx.enabled ? "block" : "none";
  $("postFxLutSelect").value = AVAILABLE_LUTS.includes(fx.lut.name) ? fx.lut.name : "";
  $("postFxLutToggle").checked = fx.lut.enabled;
  $("postFxLutStrength").value = fx.lut.strength;
  $("postFxLutVal").textContent = Math.round(fx.lut.strength * 100) + "%";
  $("postFxVigToggle").checked = fx.vignette.enabled;
  $("postFxVigIntensity").value = fx.vignette.intensity;
  $("postFxVigVal").textContent = fx.vignette.intensity.toFixed(2);
  $("postFxGrainToggle").checked = fx.grain.enabled;
  $("postFxGrainPower").value = fx.grain.power;
  $("postFxGrainVal").textContent = fx.grain.power.toFixed(2);
  updateResHint();
}
const postSet = (fn) => () => { fn(); renderPost(); saveState(); };
$("segRifeOn").addEventListener("click", postSet(() => state.rife.enabled = true));
$("segRifeOff").addEventListener("click", postSet(() => state.rife.enabled = false));
$("segRtxOn").addEventListener("click", postSet(() => state.rtx.enabled = true));
$("segRtxOff").addEventListener("click", postSet(() => state.rtx.enabled = false));
$("rifeEngine").addEventListener("change", postSet(() => state.rife.engine = $("rifeEngine").value));
$("rifeMultiplier").addEventListener("change", postSet(() => state.rife.multiplier = parseInt($("rifeMultiplier").value, 10)));
$("rifeModel").addEventListener("change", postSet(() => state.rife.model = $("rifeModel").value));
$("rtxEngine").addEventListener("change", postSet(() => state.rtx.engine = $("rtxEngine").value));
$("relayDetail").addEventListener("input", postSet(() => state.rtx.detail = parseFloat($("relayDetail").value)));
$("rtxQuality").addEventListener("change", postSet(() => state.rtx.quality = $("rtxQuality").value));
$("rtxScale").addEventListener("change", postSet(() => state.rtx.scale = parseFloat($("rtxScale").value)));
$("segPostFxOn").addEventListener("click", postSet(() => state.postfx.enabled = true));
$("segPostFxOff").addEventListener("click", postSet(() => state.postfx.enabled = false));
$("postFxLutSelect").addEventListener("change", postSet(() => state.postfx.lut.name = $("postFxLutSelect").value));
$("postFxLutToggle").addEventListener("change", postSet(() => state.postfx.lut.enabled = $("postFxLutToggle").checked));
$("postFxLutStrength").addEventListener("input", postSet(() => state.postfx.lut.strength = parseFloat($("postFxLutStrength").value)));
$("postFxVigToggle").addEventListener("change", postSet(() => state.postfx.vignette.enabled = $("postFxVigToggle").checked));
$("postFxVigIntensity").addEventListener("input", postSet(() => state.postfx.vignette.intensity = parseFloat($("postFxVigIntensity").value)));
$("postFxGrainToggle").addEventListener("change", postSet(() => state.postfx.grain.enabled = $("postFxGrainToggle").checked));
$("postFxGrainPower").addEventListener("input", postSet(() => state.postfx.grain.power = parseFloat($("postFxGrainPower").value)));
$("savePass1").addEventListener("change", () => { state.savePass1 = $("savePass1").checked; saveState(); });
$("pass1Only").addEventListener("change", () => { state.pass1Only = $("pass1Only").checked; applyDynamicTuning({ allowScaleAdjust: !state.pass1Only, silent: true }); saveState(); });
$("previewProfile").addEventListener("change", () => { state.previewProfile = $("previewProfile").value; saveState(); });
$("filenamePrefix").addEventListener("change", () => { state.prefix = $("filenamePrefix").value.trim() || "video/LTXH3"; saveState(); });

// --- IMAGEN DE INICIO (I2V) ---
// { file, dataUrl, w, h, uploaded: {name, subfolder, type} | null }
let inputImage = null;
function handleImageFile(file, opts = {}){
  if(!file || !/^image\//.test(file.type || "image/png")){ log("⚠️ Solo se admiten imágenes como inicio.", "l-warn"); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      inputImage = { file, dataUrl: reader.result, w: img.naturalWidth, h: img.naturalHeight, uploaded: null };
      showInputImage();
      if(opts.restored) return;
      storeInputImage(file);
      syncSpWithImage(true);
      if(state.i2v.fitRes){
        const area = state.width * state.height, ar = img.naturalWidth / img.naturalHeight;
        setRes(Math.sqrt(area * ar), Math.sqrt(area / ar));
        log(`📐 Resolución ajustada a la imagen: ${state.width}×${state.height}.`, "l-info");
      }
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}
const inputZoom = setupZoomPan("inputWrap", "inputImg", "btnResetZoomInput", "btnFullscreenInput");
function showInputImage(){
  const has = !!inputImage;
  inputZoom.resetZoom();
  $("inputWrap").style.display = has ? "flex" : "none";
  $("imgInputActions").style.display = has ? "flex" : "none";
  $("i2vControls").style.display = has ? "block" : "none";
  $("dzPlaceholder").textContent = has ? "cambiar imagen (arrastra o clic)" : "arrastra una imagen o clic (vacío = texto a vídeo)";
  $("dzInfo").textContent = has ? `${inputImage.file.name || "imagen"} · ${inputImage.w}×${inputImage.h} (${getFriendlyRatio(inputImage.w, inputImage.h)})` : "";
  if(has) $("inputImg").src = inputImage.dataUrl; else $("inputImg").removeAttribute("src");
}
$("dropzone").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", (e) => { if(e.target.files[0]) handleImageFile(e.target.files[0]); e.target.value = ""; });
$("dropzone").addEventListener("dragover", (e) => { e.preventDefault(); $("dropzone").classList.add("drag"); });
$("dropzone").addEventListener("dragleave", () => $("dropzone").classList.remove("drag"));
$("dropzone").addEventListener("drop", (e) => {
  $("dropzone").classList.remove("drag");
  if(e.dataTransfer.files && e.dataTransfer.files.length){ e.preventDefault(); handleImageFile(e.dataTransfer.files[0]); }
});
enableInterUIDrop($("dropzone"), (file) => handleImageFile(file));
$("btnClearInput").addEventListener("click", () => { inputImage = null; showInputImage(); storeInputImage(null); syncSpWithImage(false); log("Imagen de inicio quitada: texto a vídeo.", "l-ok"); });
// Con imagen, los estilos T2V por defecto pasan a su variante I2V (y al revés); los propios no se tocan.
function syncSpWithImage(hasImage){
  const [from, to] = hasImage ? [["graph"], "i2v"] : [["i2v", "cam"], "graph"];
  const changed = ["ltx", "h3"].filter(m => from.includes(state.sp[m]));
  changed.forEach(m => { state.sp[m] = to; renderSp(m); });
  if(changed.length){ saveState(); log(`ℹ️ System prompts en modo ${hasImage ? "I2V" : "T2V"} (${changed.map(m => MODEL_LABEL[m]).join(", ")}).`, "l-info"); }
}
$("i2vStrength").addEventListener("input", () => { state.i2v.strength = parseFloat($("i2vStrength").value); $("i2vStrengthVal").textContent = state.i2v.strength.toFixed(2); saveState(); });
$("i2vFitRes").addEventListener("change", () => { state.i2v.fitRes = $("i2vFitRes").checked; saveState(); });
$("i2vToLlm").addEventListener("change", () => { state.i2v.llmImage = $("i2vToLlm").checked; saveState(); });

// --- ÚLTIMO FOTOGRAMA (opcional, solo con imagen de inicio) ---
// Video Concatenation tiene su propia imagen final (vcFinalEndImage).
let endImage = null;
function showEndImage(){
  const has = !!endImage;
  if(has) $("endFrameImg").src = endImage.dataUrl; else $("endFrameImg").removeAttribute("src");
  $("endFramePreview").style.display = has ? "" : "none";
  $("endFramePlaceholder").style.display = has ? "none" : "";
}
function handleEndImageFile(file, opts = {}){
  if(!file || !/^image\//.test(file.type || "image/png")){ log("⚠️ Solo se admiten imágenes como último fotograma.", "l-warn"); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      endImage = { file, dataUrl: reader.result, w: img.naturalWidth, h: img.naturalHeight, uploaded: null };
      showEndImage();
      if(opts.restored) return;
      storeInputImage(file, "endImage");
      log(`🏁 Último fotograma cargado: ${file.name || "imagen"}.`, "l-ok");
      if(Math.abs((endImage.w / endImage.h) / (state.width / state.height) - 1) > 0.05) log("ℹ️ El último fotograma tiene otra proporción: se recortará al centro.", "l-info");
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}
function clearEndImage(){ endImage = null; storeInputImage(null, "endImage"); showEndImage(); }
async function loadEndImageFromComfy(media){
  try {
    const r = await fetch(mediaViewUrl(media));
    if(!r.ok) throw new Error("HTTP " + r.status);
    const blob = await r.blob();
    const file = new File([blob], media.filename, { type: blob.type || "image/png" });
    handleEndImageFile(file, { restored: true });
    storeInputImage(file, "endImage");
  } catch(e){ clearEndImage(); log("⚠️ No se pudo recuperar el último fotograma: " + e.message, "l-warn"); }
}
$("endFrameDropzone").addEventListener("click", () => $("endFrameFileInput").click());
$("endFrameFileInput").addEventListener("click", (e) => e.stopPropagation());
$("endFrameFileInput").addEventListener("change", (e) => { if(e.target.files[0]) handleEndImageFile(e.target.files[0]); e.target.value = ""; });
$("endFrameClear").addEventListener("click", (e) => { e.stopPropagation(); clearEndImage(); log("Último fotograma quitado.", "l-ok"); });
$("endFrameDropzone").addEventListener("dragover", (e) => { e.preventDefault(); $("endFrameDropzone").classList.add("drag"); });
$("endFrameDropzone").addEventListener("dragleave", () => $("endFrameDropzone").classList.remove("drag"));
$("endFrameDropzone").addEventListener("drop", (e) => {
  $("endFrameDropzone").classList.remove("drag");
  if(e.dataTransfer.files && e.dataTransfer.files.length){ e.preventDefault(); handleEndImageFile(e.dataTransfer.files[0]); }
});
enableInterUIDrop($("endFrameDropzone"), (file) => handleEndImageFile(file));

// La imagen de inicio sobrevive a recargas (IndexedDB: puede pesar varios MB).
function inputImageDB(){
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("ltxh3_media", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("media");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function storeInputImage(file, key = "inputImage"){
  try {
    const db = await inputImageDB();
    const tx = db.transaction("media", "readwrite");
    if(file) tx.objectStore("media").put(file, key); else tx.objectStore("media").delete(key);
  } catch(e){ console.warn("No se pudo guardar la imagen:", e); }
}
async function restoreInputImage(){
  if(new URLSearchParams(window.location.search).get("ref")) return;
  try {
    const db = await inputImageDB();
    const store = db.transaction("media").objectStore("media");
    const req = store.get("inputImage");
    req.onsuccess = () => { if(req.result && !inputImage) handleImageFile(req.result, { restored: true }); };
    const reqLast = store.get("endImage");
    reqLast.onsuccess = () => { if(reqLast.result && !endImage) handleEndImageFile(reqLast.result, { restored: true }); };
    [1, 2].forEach(slot => {
      const req = store.get(`refFace${slot}`);
      req.onsuccess = () => { if(req.result && !refFaces[slot - 1]) handleRefFaceFile(slot, req.result, { restored: true }); };
    });
    const reqEnd = store.get("vcFinalEndImage");
    reqEnd.onsuccess = () => { if(reqEnd.result && !vcFinalEndImage && typeof handleVcFinalEndFile === "function") handleVcFinalEndFile(reqEnd.result, { restored: true }); };
  } catch(e){ console.warn("No se pudo recuperar la imagen:", e); }
}

// Hash de 64 bits (cyrb53 sobre los bytes): crypto.subtle no existe en http:// de la LAN.
function contentHash(bytes){
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for(let i = 0; i < bytes.length; i++){ h1 = Math.imul(h1 ^ bytes[i], 2654435761); h2 = Math.imul(h2 ^ bytes[i], 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
// Nombre según el contenido: la misma imagen tras recargar o restaurar conserva el
// nombre, y ComfyUI reaprovecha la caché del pase 1 en vez de repetirlo.
async function uploadInputImage(img){
  if(img.uploaded) return img.uploaded;
  const ext = (img.file.type || "image/png").split("/")[1].replace("jpeg", "jpg");
  const name = `ltxh3_${contentHash(new Uint8Array(await img.file.arrayBuffer()))}.${ext}`;
  const fd = new FormData();
  fd.append("image", img.file, name);
  fd.append("overwrite", "true");
  const r = await fetch(server() + "/upload/image", { method: "POST", body: fd, signal: AbortSignal.timeout(120000) });
  if(!r.ok) throw new Error("fallo subiendo la imagen de inicio (HTTP " + r.status + ")");
  const d = await r.json();
  img.uploaded = { name: (d.subfolder ? d.subfolder + "/" : "") + d.name };
  return img.uploaded;
}

let inputLoadSeq = 0; // al navegar rápido, solo cuenta la última imagen pedida
// Abierta desde otra WebUI con ?ref=<subcarpeta/archivo> de output: imagen de inicio.
(async function loadRefFromUrl(){
  const ref = new URLSearchParams(window.location.search).get("ref");
  if(!ref) return;
  const parts = ref.split("/");
  loadMediaAsInput({ filename: parts.pop(), subfolder: parts.join("/"), type: "output" });
})();
// restored: viene de los metadatos de un vídeo; no recalcula la resolución ni los estilos ya restaurados.
async function loadMediaAsInput(media, opts = {}){
  const seq = ++inputLoadSeq;
  try {
    const r = await fetch(mediaViewUrl(media));
    if(!r.ok) throw new Error("HTTP " + r.status);
    const blob = await r.blob();
    if(seq !== inputLoadSeq) return;
    const file = new File([blob], media.filename, { type: blob.type || "image/png" });
    handleImageFile(file, opts);
    if(opts.restored) storeInputImage(file);
    log(`🖼️ Imagen recibida: ${media.filename}`, "l-ok");
  } catch(e){ log("⚠️ No se pudo cargar la imagen: " + e.message, "l-warn"); }
}

// --- IMÁGENES KREA2 RECIENTES ---
makeCollapsible("krea2RecentToggle", "krea2RecentBody", () => { if(!$("krea2RecentGrid").dataset.loaded) loadKrea2Recent(); });
let krea2Recent = [], krea2RecentIndex = -1, krea2NavTimer = null;
async function loadKrea2Recent(){
  const grid = $("krea2RecentGrid"), status = $("krea2RecentStatus");
  status.textContent = "Cargando...";
  try {
    const r = await fetch("/api/krea2_list");
    if(!r.ok) throw new Error("HTTP " + r.status);
    const data = await r.json();
    const items = krea2Recent = data.items || [];
    grid.innerHTML = "";
    if(!items.length){ status.textContent = `Sin imágenes en ${data.dir}. Genera alguna en Krea2 primero.`; return; }
    status.textContent = `${items.length} imagen(es) (${data.dir}):`;
    items.forEach((it, i) => {
      const div = document.createElement("div");
      div.className = "gallery-item";
      div.innerHTML = `<img src="${mediaViewUrl(it)}&t=${it.mtime}" loading="lazy" referrerpolicy="no-referrer"><div class="info-tag">${escapeHtml(new Date(it.mtime * 1000).toLocaleString())} · ${Math.round(it.size / 1024)}KB</div>`;
      div.addEventListener("click", () => { krea2RecentIndex = i; loadMediaAsInput(it); });
      grid.appendChild(div);
    });
    grid.dataset.loaded = "1";
  } catch(e){ status.textContent = "Error cargando: " + e.message; }
}
async function navigateKrea2Recent(dir){
  if(!$("krea2RecentGrid").dataset.loaded) await loadKrea2Recent();
  const n = krea2Recent.length;
  if(!n) return;
  const cur = krea2RecentIndex >= 0 ? krea2RecentIndex : krea2Recent.findIndex(it => it.filename === inputImage?.file.name);
  krea2RecentIndex = cur < 0 ? (dir > 0 ? 0 : n - 1) : (cur + dir + n) % n;
  loadMediaAsInput(krea2Recent[krea2RecentIndex]);
}
const inputIsFullscreen = () => document.fullscreenElement === $("inputWrap") || document.webkitFullscreenElement === $("inputWrap");
document.addEventListener("keydown", e => {
  if(!inputIsFullscreen() || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
  e.preventDefault();
  if(krea2NavTimer) return;
  navigateKrea2Recent(e.key === "ArrowRight" ? 1 : -1);
  krea2NavTimer = setTimeout(() => { krea2NavTimer = null; }, 250);
});
inputZoom.onSwipe(dir => { if(inputIsFullscreen()) navigateKrea2Recent(dir); });

// --- CONSTRUCCIÓN DEL GRAFO ---
// Conserva solo los nodos alcanzables desde las salidas: así lo que se desactiva
// (Ollama en modo manual, el refinado en "solo pase 1"...) no se ejecuta.
function applyModels(g, m, models, model, opts = {}){
  g[m.UNET].inputs.unet_name = models.unet;
  g[m.CLIP].inputs.clip_name = models.clip;
  g[m.VAE_V].inputs.vae_name = models.vaeV;
  g[m.VAE_A].inputs.vae_name = models.vaeA;
  // Cadena de LoRAs reconstruida: UNet -> [Atención densa] -> LoRA activas -> consumidor original.
  // H3 usa un único H3PowerLoraStack; LTX, la cadena estándar.
  m.LORAS.forEach(id => delete g[id]);
  let ref = [m.UNET, 0];
  const attn = opts.attnBackend || "comfy kitchen attention";
  if(attn && attn !== "default"){
    const attnId = `${m.UNET}_attn`;
    if(attn === "sageattn3"){
      g[attnId] = { class_type: "PathchSageAttentionKJ", inputs: { model: ref, sage_attention: "sageattn3", allow_compile: false }, _meta: { title: "SageAttention 3 (Blackwell)" } };
    } else {
      g[attnId] = { class_type: "ModelAttentionBackend", inputs: { model: ref, attention: attn }, _meta: { title: `Attention Backend (${attn})` } };
    }
    ref = [attnId, 0];
  }
  if(model === "h3"){
    const activeLoras = models.loras.filter(l => l.on && l.lora);
    if(activeLoras.length){
      const qMode = opts.quantizedLayers || "auto";
      const loraOpts = qMode !== "auto" ? { quantized_layers: qMode } : null;
      g[`${m.UNET}_lorastack`] = h3LoraStackNode(ref, activeLoras, "H3 Power LoRA Stack", loraOpts);
      ref = [`${m.UNET}_lorastack`, 0];
    }
    g[m.LORA_SINK[0]].inputs[m.LORA_SINK[1]] = ref;
    return;
  }
  models.loras.filter(l => l.on && l.lora).forEach((l, i) => {
    const id = `${m.UNET}_lora${i + 1}`;
    g[id] = { class_type: "LoraLoaderModelOnly", inputs: { model: ref, lora_name: l.lora, strength_model: l.strength }, _meta: { title: `LoRA ${i + 1}` } };
    ref = [id, 0];
  });
  g[m.LORA_SINK[0]].inputs[m.LORA_SINK[1]] = ref;
}

function applySparse(g, m, sp){
  const base = [m.SHIFT, 0];
  const sink = g[m.SPARSE_SINK[0]].inputs;
  if(sp.mode === "none") delete g[m.SPARSE];
  const prev = g[m.SPARSE]?.inputs || {};
  if(sp.mode === "sol-attn" || sp.mode === "sla" || sp.mode === "bsvsa"){
    g[m.SPARSE] = { class_type: "BlockSparseAttention", inputs: {
      model: base, selection: sp.mode === "bsvsa" ? "vsa" : sp.mode,
      ...(sp.mode === "sol-attn" ? { "selection.tau": sp.tau } : { "selection.keep_percent": sp.keep }),
      start_percent: sp.start, end_percent: sp.end, dense_blocks: prev.dense_blocks ?? "",
      min_tokens: sp.minTokens, extra_tokens: prev.extra_tokens ?? 256,
      sink_conditioning: prev.sink_conditioning || "exact_kv_and_rows", verbose: false,
    }, _meta: { title: `Block Sparse (${sp.mode === "bsvsa" ? "vsa" : sp.mode})` } };
  } else if(sp.mode === "vsa"){
    g[m.SPARSE] = { class_type: "H3VSAAttention", inputs: {
      model: base, keep_percent: sp.vsaKeep, dense_first_steps: 0, dense_layers: "",
      backend: "Auto", memory_mode: sp.memOpt ? (sp.memMode || "Standard") : "Standard", verbose: false,
    }, _meta: { title: `H3 VSA (${sp.vsaKeep}%)` } };
  } else if(sp.mode === "h3sparse"){
    g[m.SPARSE] = { class_type: "H3SparseAttentionAdvanced", inputs: {
      model: base,
      video_budget: sp.budget,
      early_steps: sp.earlySteps ?? 2,
      early_kv: sp.earlyKv ?? 0.6833,
      late_steps: 0,
      late_kv: 0.6833,
      backend: sp.h3Backend || "Kitchen INT8 64Q x 32KV (Quality)",
      early_schedule: "Ramp",
      video_token_order: "1x8x8",
      head_budgets: sp.headBudgets || "Calibrated",
    }, _meta: { title: "H3 Sparse Attention Advanced" } };
  }
  let out = sp.mode === "none" ? base : [m.SPARSE, 0];
  if(memOptApplies(sp)){
    g.h3_memopt = { class_type: "H3MemoryOptimization", inputs: {
      model: out, fused_qkv: "auto", mlp_memory: "auto", chunk_rows: 4096, preserve_precision: true,
      precision_mode: "Auto", qkv_streaming_mode: "Auto", embedding_memory_mode: "Auto", kitchen_v_memory_mode: sp.memMode || "Standard",
    }, _meta: { title: "H3 Memory Optimization" } };
    out = ["h3_memopt", 0];
  }
  if(sp.aimdoResidency && sp.aimdoResidency !== "stock"){
    g.h3_aimdo = { class_type: "H3AIMDOResidencyLimiter", inputs: {
      model: out, residency: sp.aimdoResidency,
    }, _meta: { title: `H3 AIMDO Limiter (${sp.aimdoResidency})` } };
    out = ["h3_aimdo", 0];
  }
  sink[m.SPARSE_SINK[1]] = out;
}

// VAEDecodeTiled trocea en el tiempo y deja un salto en cada unión; LTXVTiledVAEDecode solo
// trocea en el espacio. Baldosas según la estimación de ComfyUI (techo 10 GB seguro en 16 GB VRAM).
function fullTemporalDecode(g, id, w, h, frames){
  const cells = Math.floor((frames - 1) / 8) + 1, overlap = 2;
  const side = (n, tiles) => Math.floor((n / 32 + (tiles - 1) * overlap) / tiles);
  let ht = 1, vt = 1;
  while(1700 * 1024 * cells * side(w, ht) * side(h, vt) > 10e9 && (ht < 6 || vt < 6)){
    if(vt >= 6 || (ht < 6 && side(w, ht) >= side(h, vt))) ht++; else vt++;
  }
  const { vae, samples } = g[id].inputs;
  g[id] = { class_type: "LTXVTiledVAEDecode", inputs: { vae, latents: samples, horizontal_tiles: ht, vertical_tiles: vt, overlap, last_frame_fix: false, working_device: "auto", working_dtype: "auto" }, _meta: { title: `LTXV Tiled VAE Decode (${ht}×${vt})` } };
}

// Sustituye la pista del latente AV por la guía con máscara 0: el modelo la oye pero no la
// modifica. LTXVConcatAVLatent recorta o rellena; lo que falte de audio lo genera el modelo.
function lockAudioStream(g, m, model, audio){
  const id = `aud_lock_${model}`;
  g[`${id}_enc`] = model === "ltx"
    ? { class_type: "LTXVAudioVAEEncode", inputs: { audio, audio_vae: [m.VAE_A, 0] }, _meta: { title: "Guía → latente LTX" } }
    : { class_type: "VAEEncodeAudio", inputs: { audio, vae: [m.VAE_A, 0] }, _meta: { title: "Guía → latente H3" } };
  g[`${id}_zero`] = { class_type: "SolidMask", inputs: { value: 0, width: 64, height: 64 }, _meta: { title: "Máscara audio fijo" } };
  g[`${id}_mask`] = { class_type: "SetLatentNoiseMask", inputs: { samples: [`${id}_enc`, 0], mask: [`${id}_zero`, 0] }, _meta: { title: "Audio guía fijo" } };
  g[id] = { class_type: "LTXVConcatAVLatent", inputs: { video_latent: g[m.SAMPLER].inputs.latent_image, audio_latent: [`${id}_mask`, 0] }, _meta: { title: `Bloqueo de audio ${MODEL_LABEL[model]}` } };
  g[m.SAMPLER].inputs.latent_image = [id, 0];
}
// Devuelve la pista final, o null si el audio del vídeo es el que genera el modelo.
function applyExternalAudio(g, d, job, totalFrames){
  const a = job.audio;
  if(a.mode === "none") return null;
  const effFrames = totalFrames || job.frames;
  const load = slot => {
    if(!a[slot]) return null;
    g[`aud_${slot}_load`] = { class_type: "LoadAudio", inputs: { audio: a[slot].name }, _meta: { title: `Audio externo (${slot})` } };
    const start = a[slot].start || 0, videoDur = effFrames / FPS;
    g[`aud_${slot}`] = { class_type: "TrimAudioDuration", inputs: { audio: [`aud_${slot}_load`, 0], start_index: start, duration: a[slot].end ? Math.min(a[slot].end - start, videoDur) : videoDur }, _meta: { title: `Recorte de audio (${slot})` } };
    return [`aud_${slot}`, 0];
  };
  const guide = load("guide");
  let music = load("music");
  if(a.mode === "lock") for(const model of ["ltx", "h3"]) lockAudioStream(g, d[model], model, guide);
  if(music && a.musicDb !== 0){
    g.aud_music_vol = { class_type: "AudioAdjustVolume", inputs: { audio: music, volume: a.musicDb }, _meta: { title: "Volumen música" } };
    music = ["aud_music_vol", 0];
  }
  if(!guide || !music) return guide || music;
  g.aud_mix = { class_type: "AudioMerge", inputs: { audio1: guide, audio2: music, merge_method: "add" }, _meta: { title: "Mezcla final" } };
  return ["aud_mix", 0];
}

function applySampling(g, m, model, s){
  g[m.SAMPLER_SEL].inputs.sampler_name = s.sampler;
  if(s.mode === "manual"){
    g[m.SIGMAS] = { class_type: "ManualSigmas", inputs: { sigmas: s.sigmas }, _meta: { title: "Sigmas manuales" } };
    return;
  }
  const modelRef = g[m.GUIDER].inputs.model;  // modelo final (LoRAs / sparse ya aplicados)
  const denoise = Math.min(1, Math.max(0.01, s.denoise));
  if(model === "ltx" && s.scheduler === "ltxv"){
    const full = `${m.SIGMAS}_full`;
    g[full] = { class_type: "LTXVScheduler", inputs: { steps: s.steps, max_shift: 2.05, base_shift: 0.95, stretch: true, terminal: 0.1 }, _meta: { title: "LTXV Scheduler" } };
    if(denoise >= 1){
      delete g[m.SIGMAS];
      g[m.SAMPLER].inputs.sigmas = [full, 0];
    } else {
      g[m.SIGMAS] = { class_type: "SplitSigmasDenoise", inputs: { sigmas: [full, 0], denoise }, _meta: { title: `Sigmas denoise ${denoise}` } };
      g[m.SAMPLER].inputs.sigmas = [m.SIGMAS, 1];
    }
    return;
  }
  g[m.SIGMAS] = { class_type: "BasicScheduler", inputs: { model: modelRef, scheduler: s.scheduler, steps: s.steps, denoise }, _meta: { title: `${s.scheduler} · ${s.steps} pasos` } };
}

// Post-proceso común: interpolación (RTX Frame Gen / RIFE) y luego RTX VSR.
function appendPost(g, images, rife, rtx, prefixId, fx, seed){
  let ref = images;
  if(rife && rife.enabled){
    if(rife.engine === "rtx"){
      g[`${prefixId}_interp`] = { class_type: "RTXVideoFrameGeneration", inputs: {
        images: ref, generation_type: "frame rate multiplier", "generation_type.multiplier": rife.multiplier,
        mode: "HIGH", automatic_shot_change_detection: true, shot_change: false, image_encoding: "8-bit RGB",
      }, _meta: { title: `RTX Frame Gen ${rife.multiplier}x` } };
    } else {
      g[`${prefixId}_interp_loader`] = { class_type: "FrameInterpolationModelLoader", inputs: { model_name: rife.model }, _meta: { title: "Frame Interpolation Model" } };
      g[`${prefixId}_interp`] = { class_type: "FrameInterpolate", inputs: { images: ref, interp_model: [`${prefixId}_interp_loader`, 0], multiplier: rife.multiplier }, _meta: { title: `Interpolar ${rife.multiplier}x` } };
    }
    ref = [`${prefixId}_interp`, 0];
  }
  if(rtx && rtx.enabled && rtx.engine === "relayvsr"){
    ref = addRelayVsr(g, ref, rtx.scale, rtx.detail);
  } else if(rtx && rtx.enabled){
    const sameRes = /^(DENOISE|DEBLUR)_/.test(rtx.quality);
    g[`${prefixId}_rtx`] = { class_type: "RTXVideoSuperResolution", inputs: {
      images: ref, resize_type: "scale by multiplier", "resize_type.scale": sameRes ? 1.0 : rtx.scale,
      quality: rtx.quality, strength: 1.0, image_encoding: "8-bit RGB",
    }, _meta: { title: sameRes ? `RTX ${rtx.quality}` : `RTX VSR ${rtx.scale}x` } };
    ref = [`${prefixId}_rtx`, 0];
  }
  // LUT + viñeta + grano (nodo propio LTXWebVideoFX: vectorizado y por chunks).
  if(fx && fx.enabled){
    const lut = fx.lut.enabled && fx.lut.name ? fx.lut.name : "";
    // Slider de viñeta 0–0.6 ×4, como en LTXV/MiniMaxH3 (el nodo recorta la opacidad).
    const vignette = fx.vignette.enabled ? Math.min(2, fx.vignette.intensity * 4) : 0;
    const grain = fx.grain.enabled ? fx.grain.power : 0;
    if(lut || vignette > 0 || grain > 0){
      g[`${prefixId}_fx`] = { class_type: "LTXWebVideoFX", inputs: {
        image: ref, lut_name: lut, lut_strength: fx.lut.strength, vignette, vignette_cx: 0.5, vignette_cy: 0.5,
        grain, grain_size: 1.0, grain_seed: 1 + (Math.abs(seed | 0) % 1000), grain_mono: true, chunk_mb: 1024,
      }, _meta: { title: "LTXWeb Video FX (LUT/Viñeta/Grano)" } };
      ref = [`${prefixId}_fx`, 0];
    }
  }
  return ref;
}

// Recorta y sigue cada elemento, lo re-muestrea con H3 a denoise bajo y lo pega de vuelta.
// scene = { prompt, image } de la toma (null si hay varias secciones o es un clip ya generado).
function appendElementRefine(g, H, images, job, scene){
  const fr = job.faceRefine, model = h3RefineBranch(g, g[H.GUIDER].inputs.model);
  let ref = images;
  refinePasses(fr).forEach((pass, i) => {
    const el = ELEMENT_REFINE[pass.el], n = i + 1, id = (k) => `fr${n}_${k}`;
    const add = (k, class_type, inputs, title) => { g[id(k)] = { class_type, inputs, _meta: { title: `${title} (${el.label} ${n})` } }; };
    const faceName = pass.el === "face" ? job.refFaceNames?.[i] : null;
    if(faceName) add("ref", "LoadImage", { image: faceName }, "Cara de referencia");
    add("crop", "H3FaceTrackCrop", {
      images: ref, detector: el.detector, confidence: 0.35, crop_factor: fr.cropFactor ?? el.cropFactor,
      canvas_width: fr.canvas, canvas_height: fr.canvas, canvas_mode: "manual",
      smooth_window: 21, size_smooth_window: 51, smooth_method: "gaussian", size_mode: "per_frame",
      ...(faceName ? { identity_reference: [id("ref"), 0] } : {}),
      identity_track: !!faceName, identity_threshold: 0.28, identity_model: "insightface",
      select: pass.select, select_index: pass.index, fallback_detector: "none", fallback_head_frac: 0.5,
      cut_detection: "none", cut_threshold: 3.0, absent_shots: "off", X: 0, Y: 0, frame_index: 0,
    }, "Seguir y recortar");
    let prompt = faceName ? REF_FACE_PROMPT : el.prompt;
    const refImage = faceName ? [id("ref"), 0] : scene?.image;
    if(!faceName && Array.isArray(scene?.prompt)){
      add("prompt", "StringConcatenate", { string_a: scene.prompt, string_b: el.prompt, delimiter: ", " }, "Prompt de refinado");
      prompt = [id("prompt"), 0];
    } else if(!faceName && scene?.prompt) prompt = `${scene.prompt}, ${el.prompt}`;
    add("cond", "MiniMaxH3ReferenceToVideo", {
      clip: [H.CLIP, 0], vae: [H.VAE_V, 0], audio_vae: [H.VAE_A, 0], prompt,
      width: [id("crop"), 4], height: [id("crop"), 5], length: [id("crop"), 6], ref_image_size: "match",
      ...(refImage ? { "ref_images.ref_image_0": refImage } : {}),
    }, "Condicionamiento H3");
    add("inject", "H3InjectVideoLatent", { av_latent: [id("cond"), 1], images: [id("crop"), 0], vae: [H.VAE_V, 0] }, "Recorte → latente");
    add("denoise", "H3PerFrameDenoise", {
      model, av_latent: [id("inject"), 0], transform: [id("crop"), 1],
      denoise_multiplier_small_face: 1.0, denoise_multiplier_large_face: fr.adaptiveDenoise ? 0.45 : 1.0, scale_mode: "absolute_px",
      face_px_small: 30.0, face_px_large: 120.0, gamma: 1.0, smooth_frames: 9,
    }, "Denoise por fotograma");
    add("sigmas", "BasicScheduler", { model: [id("denoise"), 2], scheduler: "simple", steps: fr.steps, denoise: fr.denoise }, "Sigmas");
    add("guider", "BasicGuider", { model: [id("denoise"), 2], conditioning: [id("cond"), 0] }, "Guider");
    add("noise", "RandomNoise", { noise_seed: job.seed + 1 + n }, "Ruido");
    add("sampler", "SamplerCustomAdvanced", {
      noise: [id("noise"), 0], guider: [id("guider"), 0], sampler: h3RefineSampler(g), sigmas: [id("sigmas"), 0], latent_image: [id("denoise"), 0],
    }, "Refinar");
    add("decode", "VAEDecode", { samples: [id("sampler"), 0], vae: [H.VAE_V, 0] }, "Decode");
    add("stitch", "H3FaceStitch", {
      base_images: ref, refined_crops: [id("decode"), 0], transform: [id("crop"), 1], paste_region: "face_ellipse",
      mask_dilation: 6, feather: fr.feather, colour_match: 0.5, blend: 1.0, undetected_frames: "fade_out", feather_scales_with_crop: false,
    }, "Pegar en el vídeo");
    ref = [id("stitch"), 0];
  });
  return ref;
}

function saveNode(prefix, videoRef, title){
  return { class_type: "SaveVideo", inputs: { filename_prefix: prefix, format: "auto", "format.codec": "auto", codec: "auto", video: videoRef }, _meta: { title } };
}

// Encadena secciones 2..N sobre la Sección 1 en LTXH3 (soporta LTX→H3, H3→LTX y pass1Only).
function appendVideoConcat(g, d, job, ctx){
  const vc = normalizeVcState(job.videoConcat);
  if(!vc.enabled || vc.sectionCount < 2) return null;

  const {
    W, Hh, W2, H2, pass1Only, activeSections, totalFrames,
    ltxModelRef, h3ModelRef, ltxSigmasRef, h3SigmasRef,
    cfg1, vCfg, aCfg, h3Smp, audioOut,
  } = ctx;

  const L = d.ltx, H = d.h3;
  const overlapFrames = (job.dir === "h3_ltx" && vc.h3GuideFrames > 0)
    ? snapH3GuideFrames(vc.h3GuideFrames)
    : 1;
  const effectiveFrameMode = (vc.frameMode === "include_overlap" && overlapFrames === 1)
    ? "include_overlap"
    : "exclude_overlap";

  const videoChunks = [pass1Only ? [d.P1_DEC_V, 0] : [d.DEC_V, 0]];
  const audioChunks = [pass1Only ? [d.P1_DEC_A, 0] : [d.DEC_A, 0]];

  const finalEndName = job.vcFinalEndImageName || null;
  if(finalEndName){
    g.vc_final_end_img = {
      class_type: "LoadImage",
      inputs: { image: finalEndName },
      _meta: { title: "VideoConcat: Final End Image" }
    };
    const ltxIsP1 = roleOf(job.dir, "ltx") === "p1";
    const h3IsP1 = roleOf(job.dir, "h3") === "p1";
    const needLtx = !pass1Only || ltxIsP1;
    const needH3 = !pass1Only || h3IsP1;
    if(needLtx){
      g.vc_final_end_ltx_scale = {
        class_type: "ImageScale",
        inputs: { image: ["vc_final_end_img", 0], upscale_method: "lanczos", width: ltxIsP1 ? W : W2, height: ltxIsP1 ? Hh : H2, crop: "center" },
        _meta: { title: "Final End Image → LTX" }
      };
      g.vc_final_end_ltx_pre = {
        class_type: "LTXVPreprocess",
        inputs: { image: ["vc_final_end_ltx_scale", 0], img_compression: 33 },
        _meta: { title: "Final End Image Preprocess (LTX)" }
      };
    }
    if(needH3){
      g.vc_final_end_h3_scale = {
        class_type: "ImageScale",
        inputs: { image: ["vc_final_end_img", 0], upscale_method: "lanczos", width: h3IsP1 ? W : W2, height: h3IsP1 ? Hh : H2, crop: "center" },
        _meta: { title: "Final End Image → H3" }
      };
    }
  }

  const ltxClipRef = g[L.CLIP] ? [L.CLIP, 0] : [L.POS, 0];
  const ltxVaeVRef = [L.VAE_V, 0];
  const ltxVaeARef = [L.VAE_A, 0];
  const h3ClipRef = [H.CLIP, 0];
  const h3VaeVRef = [H.VAE_V, 0];
  const h3VaeARef = [H.VAE_A, 0];
  const ltxSamplerSelRef = [L.SAMPLER_SEL, 0];
  const h3SamplerSelRef = [H.SAMPLER_SEL, 0];

  const isOllama = job.promptMode !== "manual";
  const contSpLtx = job.sp?.ltx === "graph" ? SP_DEFAULTS.ltx.i2v.prompt : job.spLtx;
  const contSpH3 = job.sp?.h3 === "graph" ? SP_DEFAULTS.h3.i2v.prompt : job.spH3;

  const h3DecodeNode = (id, samplesRef, title) => {
    if(h3Smp.tiledDecode){
      return {
        class_type: "VAEDecodeTiled",
        inputs: { samples: samplesRef, vae: h3VaeVRef, tile_size: 512, overlap: 64, temporal_size: 64, temporal_overlap: 8 },
        _meta: { title: `${title} (Tiled)` }
      };
    }
    return {
      class_type: "VAEDecode",
      inputs: { samples: samplesRef, vae: h3VaeVRef },
      _meta: { title }
    };
  };

  for(let idx = 0; idx < activeSections.length; idx++){
    const sec = activeSections[idx];
    const secNum = sec.secNum;
    const p = `vc_s${secNum}`;
    const isLast = (idx === activeSections.length - 1);
    const prevVid = videoChunks[videoChunks.length - 1];
    const secFrames = sec.frames;
    const secSeed = (typeof job.seed === "number" ? job.seed : 42) + (secNum - 1) * 2;

    // 1. Últimos overlapFrames de la sección previa + limpieza dinámica VRAM
    g[`${p}_trail`] = {
      class_type: "ImageFromBatch",
      inputs: { image: prevVid, batch_index: -overlapFrames, length: overlapFrames },
      _meta: { title: `Sec ${secNum}: Últimos ${overlapFrames}f previos` }
    };
    g[`${p}_cleanup`] = {
      class_type: "VideoCacheCleanup",
      inputs: { images: [`${p}_trail`, 0], unload_models: true, free_memory: true, only_if_dynamic: true },
      _meta: { title: `Sec ${secNum}: Limpieza dinámica VRAM` }
    };
    const trailRef = [`${p}_cleanup`, 0];

    let startRef = trailRef;
    if(overlapFrames > 1){
      g[`${p}_start`] = {
        class_type: "ImageFromBatch",
        inputs: { image: trailRef, batch_index: 0, length: 1 },
        _meta: { title: `Sec ${secNum}: 1er frame de enlace` }
      };
      startRef = [`${p}_start`, 0];
    }

    // 2. Prompts (Ollama en grafo o manuales por modelo)
    let ltxPromptInput;
    let h3PromptInput;
    if(isOllama){
      const ideaText = sec.prompt || job.idea || "";
      g[`${p}_idea`] = {
        class_type: "PrimitiveStringMultiline",
        inputs: { value: `CONTINUATION SECTION ${secNum} (continue smoothly from the starting reference frame; do not restart the scene):\n${ideaText}` },
        _meta: { title: `Sec ${secNum}: Idea` }
      };
      let llmImgRef = null;
      if(vc.llmImage){
        g[`${p}_llm_img`] = {
          class_type: "ImageScale",
          inputs: { image: startRef, upscale_method: "lanczos", width: W, height: Hh, crop: "center" },
          _meta: { title: `Sec ${secNum}: Imagen para LLM` }
        };
        llmImgRef = [`${p}_llm_img`, 0];
      }
      const p1Model = d.p1;
      const p2Model = d.p2;
      const sysFor = (m) => job.vcSp?.[sec.index]?.[m] || (m === "ltx" ? contSpLtx : contSpH3);
      g[`${p}_llm_p1`] = {
        class_type: "OllamaGenerateV2",
        inputs: {
          system: sysFor(p1Model),
          prompt: [`${p}_idea`, 0],
          think: false,
          keep_context: false,
          format: "text",
          connectivity: [NC.CONN, 0],
          options: [NC.OPTS, 0],
          ...(llmImgRef ? { images: llmImgRef } : {})
        },
        _meta: { title: `Sec ${secNum}: Ollama (${MODEL_LABEL[p1Model]})` }
      };
      if(!pass1Only){
        g[`${p}_llm_p2`] = {
          class_type: "OllamaGenerateV2",
          inputs: {
            system: sysFor(p2Model),
            prompt: [`${p}_idea`, 0],
            think: false,
            keep_context: false,
            format: "text",
            meta: [`${p}_llm_p1`, 3],
            ...(llmImgRef ? { images: llmImgRef } : {})
          },
          _meta: { title: `Sec ${secNum}: Ollama (${MODEL_LABEL[p2Model]})` }
        };
      }
      if(p1Model === "ltx"){
        ltxPromptInput = [`${p}_llm_p1`, 0];
        h3PromptInput = !pass1Only ? [`${p}_llm_p2`, 0] : "";
      } else {
        h3PromptInput = [`${p}_llm_p1`, 0];
        ltxPromptInput = !pass1Only ? [`${p}_llm_p2`, 0] : "";
      }
    } else {
      ltxPromptInput = sec.promptLtx || job.promptLtx || "";
      h3PromptInput = sec.promptH3 || job.promptH3 || "";
    }

    // Helper local para construir la mitad LTX (Pass 1 o Pass 2 según w/h)
    const buildLtxCondAndGuider = (w, h, latentRef, includeEndFrame) => {
      g[`${p}_ltx_scale`] = {
        class_type: "ImageScale",
        inputs: { image: startRef, upscale_method: "lanczos", width: w, height: h, crop: "center" },
        _meta: { title: `Sec ${secNum}: Imagen → LTX` }
      };
      g[`${p}_ltx_pre`] = {
        class_type: "LTXVPreprocess",
        inputs: { image: [`${p}_ltx_scale`, 0], img_compression: 33 },
        _meta: { title: `Sec ${secNum}: LTXV Preprocess` }
      };
      if(includeEndFrame && finalEndName){
        g[`${p}_ltx_i2v`] = {
          class_type: "LTXVImgToVideoInplaceKJ",
          inputs: {
            num_images: "2",
            "num_images.strength_1": job.i2vStrength,
            "num_images.index_1": 0,
            "num_images.image_1": [`${p}_ltx_pre`, 0],
            "num_images.strength_2": job.i2vStrength,
            "num_images.index_2": -1,
            "num_images.image_2": ["vc_final_end_ltx_pre", 0],
            vae: ltxVaeVRef,
            latent: latentRef
          },
          _meta: { title: `Sec ${secNum}: LTX Img → Video (inicio + fin)` }
        };
      } else {
        g[`${p}_ltx_i2v`] = {
          class_type: "LTXVImgToVideoInplace",
          inputs: {
            vae: ltxVaeVRef,
            image: [`${p}_ltx_pre`, 0],
            latent: latentRef,
            strength: job.i2vStrength,
            bypass: false
          },
          _meta: { title: `Sec ${secNum}: LTX Img → Video (inplace)` }
        };
      }
      g[`${p}_ltx_pos`] = {
        class_type: "CLIPTextEncode",
        inputs: { clip: ltxClipRef, text: ltxPromptInput },
        _meta: { title: `Sec ${secNum}: Prompt LTX-2.5` }
      };
      g[`${p}_ltx_cond`] = {
        class_type: "LTXVConditioning",
        inputs: {
          positive: [`${p}_ltx_pos`, 0],
          negative: cfg1 ? [`${p}_ltx_pos`, 0] : [L.NEG, 0],
          frame_rate: 24.0
        },
        _meta: { title: `Sec ${secNum}: LTXV Conditioning` }
      };
      if(cfg1){
        g[`${p}_ltx_guider`] = {
          class_type: "BasicGuider",
          inputs: { model: ltxModelRef, conditioning: [`${p}_ltx_cond`, 0] },
          _meta: { title: `Sec ${secNum}: LTX Basic Guider` }
        };
      } else {
        g[`${p}_ltx_guider`] = {
          class_type: "LTXVDualCFGGuider",
          inputs: {
            model: ltxModelRef,
            positive: [`${p}_ltx_cond`, 0],
            negative: [`${p}_ltx_cond`, 1],
            video_cfg: vCfg,
            audio_cfg: aCfg
          },
          _meta: { title: `Sec ${secNum}: LTX Dual CFG Guider` }
        };
      }
    };

    if(job.dir === "ltx_h3"){
      // --- DIRECCIÓN LTX → H3 ---
      g[`${p}_ltx_empty_v`] = {
        class_type: "EmptyLTXVLatentVideo",
        inputs: { width: W, height: Hh, length: secFrames, batch_size: 1 },
        _meta: { title: `Sec ${secNum}: Empty LTX Video (${secFrames}f)` }
      };
      g[`${p}_ltx_empty_a`] = {
        class_type: "LTXVEmptyLatentAudio",
        inputs: { audio_vae: ltxVaeARef, frames_number: secFrames, frame_rate: 24, batch_size: 1 },
        _meta: { title: `Sec ${secNum}: Empty LTX Audio (${secFrames}f)` }
      };
      buildLtxCondAndGuider(W, Hh, [`${p}_ltx_empty_v`, 0], isLast && !!finalEndName);
      g[`${p}_ltx_av`] = {
        class_type: "LTXVConcatAVLatent",
        inputs: { video_latent: [`${p}_ltx_i2v`, 0], audio_latent: [`${p}_ltx_empty_a`, 0] },
        _meta: { title: `Sec ${secNum}: Concat LTX AV` }
      };
      g[`${p}_ltx_noise`] = {
        class_type: "RandomNoise",
        inputs: { noise_seed: secSeed },
        _meta: { title: `Sec ${secNum}: Noise LTX` }
      };
      g[`${p}_ltx_sampler`] = {
        class_type: "SamplerCustomAdvanced",
        inputs: {
          noise: [`${p}_ltx_noise`, 0],
          guider: [`${p}_ltx_guider`, 0],
          sampler: ltxSamplerSelRef,
          sigmas: ltxSigmasRef,
          latent_image: [`${p}_ltx_av`, 0]
        },
        _meta: { title: `Sec ${secNum}: Sampler LTX (Pase 1)` }
      };
      g[`${p}_ltx_sep`] = {
        class_type: "LTXVSeparateAVLatent",
        inputs: { av_latent: [`${p}_ltx_sampler`, 0] },
        _meta: { title: `Sec ${secNum}: Separate LTX AV` }
      };
      g[`${p}_ltx_dec_v`] = {
        class_type: "VAEDecode",
        inputs: { samples: [`${p}_ltx_sep`, 0], vae: ltxVaeVRef },
        _meta: { title: `Sec ${secNum}: Decode LTX Video` }
      };
      fullTemporalDecode(g, `${p}_ltx_dec_v`, W, Hh, secFrames);
      g[`${p}_ltx_dec_a`] = {
        class_type: "LTXVAudioVAEDecode",
        inputs: { samples: [`${p}_ltx_sep`, 1], audio_vae: ltxVaeARef },
        _meta: { title: `Sec ${secNum}: Decode LTX Audio` }
      };

      if(pass1Only){
        videoChunks.push([`${p}_ltx_dec_v`, 0]);
        audioChunks.push([`${p}_ltx_dec_a`, 0]);
      } else {
        // Puente LTX -> H3 + Upscale + Refinado H3
        g[`${p}_h3_enc_v`] = {
          class_type: "VAEEncode",
          inputs: { pixels: [`${p}_ltx_dec_v`, 0], vae: h3VaeVRef },
          _meta: { title: `Sec ${secNum}: Puente → H3 Video` }
        };
        g[`${p}_h3_enc_a`] = {
          class_type: "VAEEncodeAudio",
          inputs: { audio: [`${p}_ltx_dec_a`, 0], vae: h3VaeARef },
          _meta: { title: `Sec ${secNum}: Puente → H3 Audio` }
        };
        g[`${p}_h3_av`] = {
          class_type: "LTXVConcatAVLatent",
          inputs: { video_latent: [`${p}_h3_enc_v`, 0], audio_latent: [`${p}_h3_enc_a`, 0] },
          _meta: { title: `Sec ${secNum}: Pack H3 AV` }
        };
        if(isH3LatentUp2D(job.upscaler)){
          g[`${p}_h3_up`] = h3LatentUpscale2D(job.upscaler, [`${p}_h3_av`, 0], W2, H2, job.upscaleSharpness, `Sec ${secNum}: H3 Latent Upscaler 2D`);
        } else {
          g[`${p}_h3_up`] = {
            class_type: "MiniMaxH3LatentUpscaleWithModel",
            inputs: { model: [d.UPS_LOADER, 0], samples: [`${p}_h3_av`, 0], width: W2, height: H2 },
            _meta: { title: `Sec ${secNum}: H3 Latent Upscale 3D` }
          };
        }
        g[`${p}_h3_img`] = {
          class_type: "ImageScale",
          inputs: { image: startRef, upscale_method: "lanczos", width: W2, height: H2, crop: "center" },
          _meta: { title: `Sec ${secNum}: Imagen → H3 (Pase 2)` }
        };
        g[`${p}_h3_cond`] = {
          class_type: "MiniMaxH3ImageToVideo",
          inputs: {
            clip: h3ClipRef,
            vae: h3VaeVRef,
            prompt: h3PromptInput,
            width: W2,
            height: H2,
            length: secFrames,
            first_frame: [`${p}_h3_img`, 0]
          },
          _meta: { title: `Sec ${secNum}: Conditioning H3 (Pase 2)` }
        };
        let h3CondRef = [`${p}_h3_cond`, 0];
        if(isLast && finalEndName){
          g[`${p}_h3_guide_end`] = {
            class_type: "MiniMaxH3AddGuide",
            inputs: {
              positive: h3CondRef,
              vae: h3VaeVRef,
              latent: [`${p}_h3_up`, 0],
              image: ["vc_final_end_h3_scale", 0],
              frame_idx: -1
            },
            _meta: { title: `Sec ${secNum}: Final End Image (H3 Pase 2)` }
          };
          h3CondRef = [`${p}_h3_guide_end`, 0];
        }
        g[`${p}_h3_guider`] = {
          class_type: "BasicGuider",
          inputs: { model: h3ModelRef, conditioning: h3CondRef },
          _meta: { title: `Sec ${secNum}: Guider H3 (Pase 2)` }
        };
        g[`${p}_h3_noise`] = {
          class_type: "RandomNoise",
          inputs: { noise_seed: secSeed + 1 },
          _meta: { title: `Sec ${secNum}: Noise H3 (Pase 2)` }
        };
        g[`${p}_h3_sampler`] = {
          class_type: "SamplerCustomAdvanced",
          inputs: {
            noise: [`${p}_h3_noise`, 0],
            guider: [`${p}_h3_guider`, 0],
            sampler: h3SamplerSelRef,
            sigmas: h3SigmasRef,
            latent_image: [`${p}_h3_up`, 0]
          },
          _meta: { title: `Sec ${secNum}: Sampler H3 (Pase 2)` }
        };
        g[`${p}_h3_dec_v`] = h3DecodeNode(`${p}_h3_dec_v`, [`${p}_h3_sampler`, 0], `Sec ${secNum}: Decode H3 Video`);
        g[`${p}_h3_dec_a`] = {
          class_type: "VAEDecodeAudio",
          inputs: { samples: [`${p}_h3_sampler`, 0], vae: h3VaeARef },
          _meta: { title: `Sec ${secNum}: Decode H3 Audio` }
        };
        videoChunks.push([`${p}_h3_dec_v`, 0]);
        audioChunks.push([`${p}_h3_dec_a`, 0]);
      }
    } else {
      // --- DIRECCIÓN H3 → LTX ---
      g[`${p}_h3_img`] = {
        class_type: "ImageScale",
        inputs: { image: startRef, upscale_method: "lanczos", width: W, height: Hh, crop: "center" },
        _meta: { title: `Sec ${secNum}: Imagen → H3 (Pase 1)` }
      };
      let h3CondRef;
      let h3LatentRef;
      if(overlapFrames > 1){
        g[`${p}_h3_trail`] = {
          class_type: "ImageScale",
          inputs: { image: trailRef, upscale_method: "lanczos", width: W, height: Hh, crop: "center" },
          _meta: { title: `Sec ${secNum}: H3 Guide (${overlapFrames}f)` }
        };
        const ref2vInputs = {
          clip: h3ClipRef,
          prompt: h3PromptInput,
          width: W,
          height: Hh,
          length: secFrames,
          ref_image_size: "match",
          "ref_images.ref_image_0": [`${p}_h3_img`, 0]
        };
        if(isLast && finalEndName){
          ref2vInputs["ref_images.ref_image_1"] = ["vc_final_end_h3_scale", 0];
        }
        g[`${p}_h3_cond`] = {
          class_type: "MiniMaxH3ReferenceToVideo",
          inputs: ref2vInputs,
          _meta: { title: `Sec ${secNum}: H3 Conditioning (R2V Guide)` }
        };
        g[`${p}_h3_guide0`] = {
          class_type: "MiniMaxH3AddGuide",
          inputs: {
            positive: [`${p}_h3_cond`, 0],
            vae: h3VaeVRef,
            latent: [`${p}_h3_cond`, 1],
            image: [`${p}_h3_trail`, 0],
            frame_idx: 0
          },
          _meta: { title: `Sec ${secNum}: Ancla H3 Guide (${overlapFrames}f)` }
        };
        h3CondRef = [`${p}_h3_guide0`, 0];
        h3LatentRef = [`${p}_h3_cond`, 1];
      } else {
        g[`${p}_h3_cond`] = {
          class_type: "MiniMaxH3ImageToVideo",
          inputs: {
            clip: h3ClipRef,
            vae: h3VaeVRef,
            prompt: h3PromptInput,
            width: W,
            height: Hh,
            length: secFrames,
            first_frame: [`${p}_h3_img`, 0]
          },
          _meta: { title: `Sec ${secNum}: H3 Conditioning (I2V)` }
        };
        h3CondRef = [`${p}_h3_cond`, 0];
        h3LatentRef = [`${p}_h3_cond`, 1];
      }
      if(isLast && finalEndName){
        g[`${p}_h3_guide_end`] = {
          class_type: "MiniMaxH3AddGuide",
          inputs: {
            positive: h3CondRef,
            vae: h3VaeVRef,
            latent: h3LatentRef,
            image: ["vc_final_end_h3_scale", 0],
            frame_idx: -1
          },
          _meta: { title: `Sec ${secNum}: Final End Image (H3 Pase 1)` }
        };
        h3CondRef = [`${p}_h3_guide_end`, 0];
      }
      g[`${p}_h3_guider`] = {
        class_type: "BasicGuider",
        inputs: { model: h3ModelRef, conditioning: h3CondRef },
        _meta: { title: `Sec ${secNum}: Guider H3 (Pase 1)` }
      };
      g[`${p}_h3_noise`] = {
        class_type: "RandomNoise",
        inputs: { noise_seed: secSeed },
        _meta: { title: `Sec ${secNum}: Noise H3 (Pase 1)` }
      };
      g[`${p}_h3_sampler`] = {
        class_type: "SamplerCustomAdvanced",
        inputs: {
          noise: [`${p}_h3_noise`, 0],
          guider: [`${p}_h3_guider`, 0],
          sampler: h3SamplerSelRef,
          sigmas: h3SigmasRef,
          latent_image: h3LatentRef
        },
        _meta: { title: `Sec ${secNum}: Sampler H3 (Pase 1)` }
      };
      g[`${p}_h3_dec_v`] = h3DecodeNode(`${p}_h3_dec_v`, [`${p}_h3_sampler`, 0], `Sec ${secNum}: Decode H3 Video`);
      g[`${p}_h3_dec_a`] = {
        class_type: "VAEDecodeAudio",
        inputs: { samples: [`${p}_h3_sampler`, 0], vae: h3VaeARef },
        _meta: { title: `Sec ${secNum}: Decode H3 Audio` }
      };

      if(pass1Only){
        videoChunks.push([`${p}_h3_dec_v`, 0]);
        audioChunks.push([`${p}_h3_dec_a`, 0]);
      } else {
        // Puente H3 -> LTX + Upscale + Refinado LTX
        g[`${p}_ltx_enc_v`] = {
          class_type: "VAEEncode",
          inputs: { pixels: [`${p}_h3_dec_v`, 0], vae: ltxVaeVRef },
          _meta: { title: `Sec ${secNum}: Puente → LTX Video` }
        };
        let ltxUpLatentRef;
        if(W2 === W && H2 === Hh){
          ltxUpLatentRef = [`${p}_ltx_enc_v`, 0];
        } else {
          g[`${p}_ltx_up`] = {
            class_type: "LTXVLatentUpsampler",
            inputs: { samples: [`${p}_ltx_enc_v`, 0], upscale_model: [d.UPS_LOADER, 0], vae: ltxVaeVRef },
            _meta: { title: `Sec ${secNum}: LTX Latent Upscaler 2x` }
          };
          if(W2 !== W * 2 || H2 !== Hh * 2){
            g[`${p}_ltx_ups_resize`] = {
              class_type: "LatentUpscale",
              inputs: { samples: [`${p}_ltx_up`, 0], upscale_method: "bislerp", width: W2 / 4, height: H2 / 4, crop: "disabled" },
              _meta: { title: `Sec ${secNum}: Latente LTX → escala final` }
            };
            ltxUpLatentRef = [`${p}_ltx_ups_resize`, 0];
          } else {
            ltxUpLatentRef = [`${p}_ltx_up`, 0];
          }
        }
        g[`${p}_ltx_enc_a`] = {
          class_type: "LTXVAudioVAEEncode",
          inputs: { audio: [`${p}_h3_dec_a`, 0], audio_vae: ltxVaeARef },
          _meta: { title: `Sec ${secNum}: Puente → LTX Audio` }
        };
        buildLtxCondAndGuider(W2, H2, ltxUpLatentRef, isLast && !!finalEndName);
        g[`${p}_ltx_av`] = {
          class_type: "LTXVConcatAVLatent",
          inputs: { video_latent: [`${p}_ltx_i2v`, 0], audio_latent: [`${p}_ltx_enc_a`, 0] },
          _meta: { title: `Sec ${secNum}: Concat LTX AV (Pase 2)` }
        };
        g[`${p}_ltx_noise`] = {
          class_type: "RandomNoise",
          inputs: { noise_seed: secSeed + 1 },
          _meta: { title: `Sec ${secNum}: Noise LTX (Pase 2)` }
        };
        g[`${p}_ltx_sampler`] = {
          class_type: "SamplerCustomAdvanced",
          inputs: {
            noise: [`${p}_ltx_noise`, 0],
            guider: [`${p}_ltx_guider`, 0],
            sampler: ltxSamplerSelRef,
            sigmas: ltxSigmasRef,
            latent_image: [`${p}_ltx_av`, 0]
          },
          _meta: { title: `Sec ${secNum}: Sampler LTX (Pase 2)` }
        };
        g[`${p}_ltx_sep`] = {
          class_type: "LTXVSeparateAVLatent",
          inputs: { av_latent: [`${p}_ltx_sampler`, 0] },
          _meta: { title: `Sec ${secNum}: Separate LTX AV (Pase 2)` }
        };
        g[`${p}_ltx_dec_v`] = {
          class_type: "VAEDecode",
          inputs: { samples: [`${p}_ltx_sep`, 0], vae: ltxVaeVRef },
          _meta: { title: `Sec ${secNum}: Decode LTX Video` }
        };
        fullTemporalDecode(g, `${p}_ltx_dec_v`, W2, H2, secFrames);
        g[`${p}_ltx_dec_a`] = {
          class_type: "LTXVAudioVAEDecode",
          inputs: { samples: [`${p}_ltx_sep`, 1], audio_vae: ltxVaeARef },
          _meta: { title: `Sec ${secNum}: Decode LTX Audio` }
        };
        videoChunks.push([`${p}_ltx_dec_v`, 0]);
        audioChunks.push([`${p}_ltx_dec_a`, 0]);
      }
    }
  }

  // 3. Color Matching encadenado
  if(vc.enableColorMatch && vc.colorStrength > 0 && videoChunks.length > 1){
    for(let i = 1; i < videoChunks.length; i++){
      const secNum = i + 1;
      const refId = `vc_cm_ref_${secNum}`;
      g[refId] = {
        class_type: "ImageFromBatch",
        inputs: { image: videoChunks[i - 1], batch_index: -overlapFrames, length: overlapFrames },
        _meta: { title: `Sec ${secNum}: Referencia Color Match` }
      };
      const cmMode = (i === videoChunks.length - 1 && finalEndName) ? "fade_out" : "constant";
      const cmId = `vc_cm_${secNum}`;
      g[cmId] = {
        class_type: "VideoColorMatch",
        inputs: {
          video: videoChunks[i],
          reference: [refId, 0],
          strength: vc.colorStrength,
          blend_frames: 0,
          mode: cmMode,
          source_frames: overlapFrames
        },
        _meta: { title: `Sec ${secNum}: Color Match (${cmMode})` }
      };
      videoChunks[i] = [cmId, 0];
    }
  }

  // 4. Unión de vídeo con crossfade y suavizado temporal
  let concatVidRef = videoChunks[0];
  const seamSmoothFrames = Math.max(2, Math.floor(vc.transitionFrames / 2));
  const seamSmoothStrength = vc.enableTemporalBlend ? vc.temporalStrength : 0.0;
  for(let i = 1; i < videoChunks.length; i++){
    const xfId = `vc_xfade_${i}`;
    g[xfId] = {
      class_type: "VideoCrossFadeTransition",
      inputs: {
        video_a: concatVidRef,
        video_b: videoChunks[i],
        transition_frames: overlapFrames,
        blend_mode: vc.transitionMode,
        include_overlap: effectiveFrameMode === "include_overlap",
        seam_smooth_strength: seamSmoothStrength,
        seam_smooth_frames: seamSmoothFrames
      },
      _meta: { title: `Video CrossFade ${i}→${i + 1}` }
    };
    concatVidRef = [xfId, 0];
  }

  // 5. Unión de audio sincronizada (si no hay pista externa "final" que sustituya el audio)
  let concatAudRef = audioOut || audioChunks[0];
  if(!audioOut && audioChunks.length > 1){
    if(effectiveFrameMode === "include_overlap"){
      for(let i = 1; i < audioChunks.length; i++){
        const axId = `vc_axfade_${i}`;
        g[axId] = {
          class_type: "AudioConcat",
          inputs: { audio1: concatAudRef, audio2: audioChunks[i], direction: "after" },
          _meta: { title: `Audio Concat ${i}→${i + 1}` }
        };
        concatAudRef = [axId, 0];
      }
    } else {
      const overlapSeconds = overlapFrames / FPS;
      const crossfadeSeconds = vc.enableAudioFade ? Math.min(vc.audioCrossfadeFrames, overlapFrames) / FPS : 0.0;
      const trimBSeconds = Math.max(0.0, overlapSeconds - crossfadeSeconds);
      for(let i = 1; i < audioChunks.length; i++){
        const axId = `vc_axfade_${i}`;
        g[axId] = {
          class_type: "AudioCrossFade",
          inputs: {
            audio_a: concatAudRef,
            audio_b: audioChunks[i],
            crossfade_samples: vc.enableAudioFade ? 882 : 1,
            crossfade_seconds: crossfadeSeconds,
            trim_b_seconds: trimBSeconds
          },
          _meta: { title: `Audio CrossFade ${i}→${i + 1}` }
        };
        concatAudRef = [axId, 0];
      }
    }
  }

  // 6. Limpieza final VRAM antes de Post-FX / RIFE / RTX SR
  g.vc_cleanup_final = {
    class_type: "VideoCacheCleanup",
    inputs: { images: concatVidRef, unload_models: true, free_memory: true, only_if_dynamic: false },
    _meta: { title: "VideoConcat: Limpieza final VRAM" }
  };

  return {
    videoRef: ["vc_cleanup_final", 0],
    audioRef: concatAudRef,
    totalFrames
  };
}

// Modelos, atención dispersa y sampler de H3 (pase completo y refinado bajo demanda).
function applyH3(g, H, job){
  const smp = job.sampling.h3[roleOf(job.dir, "h3")];
  const rawSp = smp.sparse;
  const vsaInvalid = rawSp.mode === "vsa" && fastH3TrainedKeep(job.models.h3.unet) == null;
  const sp = vsaInvalid ? { ...rawSp, mode: "h3sparse" } : rawSp;
  if(vsaInvalid) log("⚠️ El UNet H3 seleccionado no es FastH3: VSA cambiado automáticamente a H3 Sparse Advanced.", "l-warn");
  const loraMode = job.models.h3.loraMode || "smart";
  const quantizedLayers = loraMode === "smart"
    ? ((sp.mode === "h3sparse" || memOptApplies(sp)) ? "merge" : "auto")
    : loraMode;
  applyModels(g, H, job.models.h3, "h3", { attnBackend: smp.attnBackend, quantizedLayers });
  applySparse(g, H, sp);
  applySampling(g, H, "h3", smp);
}
// Preview animado (KJNodes): sin él ComfyUI manda un frame estático. H3 usa el
// TAE 2D de kijai con "TAESD"/"Auto"; LTX siempre L2RGB.
// No usar preview_method="taesd": crashea con taeh3.
function applyPreview(g, m, model, job){
  if(getPreviewMethod() === "none") return;
  const guider = g[m.GUIDER].inputs, id = `preview_${model}`, light = job.previewProfile !== "full";
  g[id] = { class_type: "ModelPreviewOverrideKJ", inputs: {
    model: guider.model, max_resolution: light ? 512 : 768, jpeg_quality: 80, suppress_default_preview: true,
    preview_frames: light ? 16 : 32, preview_fps: 6, tiny_vae: model === "h3" ? h3PreviewTinyVae() : "none",
  }, _meta: { title: `Preview animado ${MODEL_LABEL[model]}` } };
  guider.model = [id, 0];
}

function buildGraph(job){
  if(job.onDemand) return buildOnDemandGraph(job);
  const d = DIRS[job.dir];
  const g = JSON.parse(JSON.stringify(d.graph));
  const L = d.ltx, H = d.h3, p1 = d.p1, p2 = d.p2;
  const W = job.width, Hh = job.height;
  const W2 = nearest32(W * job.upscaleBy), H2 = nearest32(Hh * job.upscaleBy);
  const pass1Only = job.pass1Only;

  const ltxSmp = job.sampling.ltx[roleOf(job.dir, "ltx")];
  const h3Smp = job.sampling.h3[roleOf(job.dir, "h3")];

  applyModels(g, L, job.models.ltx, "ltx", { attnBackend: ltxSmp.attnBackend });
  applySampling(g, L, "ltx", ltxSmp);
  applyH3(g, H, job);
  // Con CFG 1.0 (destilado), BasicGuider + desvío de negative en LTXVConditioning evitan ejecutar Gemma-4 en el prompt negativo.
  const vCfg = ltxSmp.videoCfg ?? 1.0, aCfg = ltxSmp.audioCfg ?? 1.0;
  const condId = L.POS === "7" ? "9" : "29";
  if(Math.abs(vCfg - 1.0) < 1e-4 && Math.abs(aCfg - 1.0) < 1e-4){
    if(g[condId]?.inputs) g[condId].inputs.negative = [L.POS, 0];
    g[L.GUIDER] = { class_type: "BasicGuider", inputs: { model: g[L.GUIDER].inputs.model, conditioning: [condId, 0] }, _meta: { title: "LTX Basic Guider (CFG 1.0)" } };
  } else {
    g[L.GUIDER].inputs.video_cfg = vCfg;
    g[L.GUIDER].inputs.audio_cfg = aCfg;
  }
  const vcStateNorm = job.videoConcat ? normalizeVcState(job.videoConcat) : defaultVideoConcat();
  const vcActive = !!(vcStateNorm.enabled && vcStateNorm.sectionCount >= 2);
  const vcSummary = vcActive
    ? computeVcSections(vcStateNorm, job.dir, job.frames, job.promptMode, job.idea, job.promptLtx, job.promptH3)
    : null;
  const audioOut = applyExternalAudio(g, d, job, vcSummary ? vcSummary.totalFrames : job.frames);
  if(job.dir === "h3_ltx") fullTemporalDecode(g, d.DEC_V, W2, H2, job.frames);
  else fullTemporalDecode(g, d.P1_DEC_V, W, Hh, job.frames);
  if(h3Smp.tiledDecode){
    const h3DecId = job.dir === "ltx_h3" ? d.DEC_V : d.P1_DEC_V;
    if(g[h3DecId]){
      g[h3DecId] = { class_type: "VAEDecodeTiled", inputs: { samples: g[h3DecId].inputs.samples, vae: g[h3DecId].inputs.vae, tile_size: 512, overlap: 64, temporal_size: 64, temporal_overlap: 8 }, _meta: { title: "Decode H3 por tiles" } };
    }
  }
  for(const model of [p1, ...(pass1Only ? [] : [p2])]) applyPreview(g, d[model], model, job);

  g[NC.FRAMES].inputs.value = job.frames;
  if(job.dir === "ltx_h3"){
    Object.assign(g["10"].inputs, { width: W, height: Hh });
    Object.assign(g[d.UPS].inputs, { width: W2, height: H2 });
    Object.assign(g["32"].inputs, { width: W2, height: H2 });
  } else {
    Object.assign(g["8"].inputs, { width: W, height: Hh });
    // El upsampler LTX es x2 fijo: a 1x se omite y las escalas intermedias reducen su salida.
    if(W2 === W && H2 === Hh){
      g["22"].inputs.video_latent = g[d.UPS].inputs.samples;
    } else if(W2 !== W * 2 || H2 !== Hh * 2){
      // LatentUpscale divide entre 8 y el latente LTX es 1/32: se le pasa el tamaño final / 4.
      g.ups_resize = { class_type: "LatentUpscale", inputs: { samples: [d.UPS, 0], upscale_method: "bislerp", width: W2 / 4, height: H2 / 4, crop: "disabled" }, _meta: { title: "Latente LTX → escala final" } };
      g["22"].inputs.video_latent = ["ups_resize", 0];
    }
  }
  g[d.UPS_LOADER].inputs.model_name = job.upscaler;
  if(job.dir === "ltx_h3" && isH3LatentUp2D(job.upscaler)){
    g[d.UPS] = h3LatentUpscale2D(job.upscaler, g[d.UPS].inputs.samples, W2, H2, job.upscaleSharpness, "MiniMax H3 Latent Upscaler (2D)");
    delete g[d.UPS_LOADER];
  }
  g[d[p1].NOISE].inputs.noise_seed = job.seed;
  g[d[p2].NOISE].inputs.noise_seed = job.seed + 1;
  g[L.NEG].inputs.text = job.negLtx;

  // Prompts: Ollama dentro del grafo, o textos manuales directos a cada encoder.
  const outputs = [];
  if(job.promptMode === "manual"){
    g[L.POS].inputs.text = job.promptLtx;
    g[H.COND].inputs.prompt = job.promptH3;
  } else {
    const t = llmTarget(job.llm);
    g[NC.IDEA].inputs.value = job.idea;
    Object.assign(g[NC.CONN].inputs, { url: t.url, model: t.model, keep_alive: job.llm.keepAlive });
    Object.assign(g[NC.OPTS].inputs, { temperature: job.llm.temp, num_ctx: job.llm.ctx });
    g[NC.LLM_LTX].inputs.system = job.spLtx;
    g[NC.LLM_H3].inputs.system = job.spH3;
    outputs.push(p1 === "ltx" ? NC.PREV_LTX : NC.PREV_H3);
    if(!pass1Only) outputs.push(p2 === "ltx" ? NC.PREV_LTX : NC.PREV_H3);
  }

  // I2V: H3 la recibe como first_frame; LTX la ancla en su latente de vídeo.
  if(job.image){
    g.img_load = { class_type: "LoadImage", inputs: { image: job.image }, _meta: { title: "Imagen de inicio" } };
    // Mismo encuadre (crop center) que LTX; MiniMaxH3ImageToVideo solo estira al lienzo.
    const h3P1 = roleOf(job.dir, "h3") === "p1";
    g.img_h3_scale = { class_type: "ImageScale", inputs: { image: ["img_load", 0], upscale_method: "lanczos", width: h3P1 ? W : W2, height: h3P1 ? Hh : H2, crop: "center" }, _meta: { title: "Imagen → resolución H3" } };
    g[H.COND].inputs.first_frame = ["img_h3_scale", 0];
    const ltxP1 = roleOf(job.dir, "ltx") === "p1";
    g.img_ltx_scale = { class_type: "ImageScale", inputs: { image: ["img_load", 0], upscale_method: "lanczos", width: ltxP1 ? W : W2, height: ltxP1 ? Hh : H2, crop: "center" }, _meta: { title: "Imagen → resolución LTX" } };
    g.img_ltx_pre = { class_type: "LTXVPreprocess", inputs: { image: ["img_ltx_scale", 0], img_compression: 33 }, _meta: { title: "LTXV Preprocess" } };
    const [sinkId, sinkField] = L.IMG_LATENT;
    g.img_ltx_inplace = { class_type: "LTXVImgToVideoInplace", inputs: {
      vae: [L.VAE_V, 0], image: ["img_ltx_pre", 0], latent: g[sinkId].inputs[sinkField], strength: job.i2vStrength, bypass: false,
    }, _meta: { title: "LTXV Img → Video (inplace)" } };
    g[sinkId].inputs[sinkField] = ["img_ltx_inplace", 0];
    const llmImage = job.promptMode !== "manual" && job.i2vToLlm;
    // Último fotograma: last_frame en H3; en LTX, anclado en el último frame del latente.
    if(job.endImageName){
      g.img_end_load = { class_type: "LoadImage", inputs: { image: job.endImageName }, _meta: { title: "Último fotograma" } };
      g.img_end_h3_scale = { class_type: "ImageScale", inputs: { ...g.img_h3_scale.inputs, image: ["img_end_load", 0] }, _meta: { title: "Último fotograma → resolución H3" } };
      g[H.COND].inputs.last_frame = ["img_end_h3_scale", 0];
      g.img_end_ltx_scale = { class_type: "ImageScale", inputs: { ...g.img_ltx_scale.inputs, image: ["img_end_load", 0] }, _meta: { title: "Último fotograma → resolución LTX" } };
      g.img_end_ltx_pre = { class_type: "LTXVPreprocess", inputs: { image: ["img_end_ltx_scale", 0], img_compression: 33 }, _meta: { title: "LTXV Preprocess (último fotograma)" } };
      const { vae, image, latent } = g.img_ltx_inplace.inputs;
      g.img_ltx_inplace = { class_type: "LTXVImgToVideoInplaceKJ", inputs: {
        vae, latent, num_images: "2",
        "num_images.image_1": image, "num_images.index_1": 0, "num_images.strength_1": job.i2vStrength,
        "num_images.image_2": ["img_end_ltx_pre", 0], "num_images.index_2": -1, "num_images.strength_2": job.i2vStrength,
      }, _meta: { title: "LTX Img → Video (inicio + fin)" } };
      if(job.promptMode !== "manual"){
        g[NC.LLM_LTX].inputs.system += endFrameSystemNote("ltx", job.frames, llmImage);
        g[NC.LLM_H3].inputs.system += endFrameSystemNote("h3", job.frames, llmImage);
      }
    }
    if(llmImage){
      g.img_llm = { class_type: "ImageScale", inputs: { image: ["img_load", 0], upscale_method: "lanczos", width: W, height: Hh, crop: "center" }, _meta: { title: "Imagen para el LLM" } };
      let llmRef = ["img_llm", 0];
      if(job.endImageName){
        g.img_end_llm = { class_type: "ImageScale", inputs: { ...g.img_llm.inputs, image: ["img_end_load", 0] }, _meta: { title: "Último fotograma para el LLM" } };
        g.img_llm_pair = { class_type: "ImageBatch", inputs: { image1: llmRef, image2: ["img_end_llm", 0] }, _meta: { title: "Primer y último fotograma para el LLM" } };
        llmRef = ["img_llm_pair", 0];
      }
      g[NC.LLM_LTX].inputs.images = llmRef;
      g[NC.LLM_H3].inputs.images = llmRef;
    }
  }

  // Video Concatenation (Multi-sección) + salidas finales con post-proceso.
  const ltxModelRef = g[L.GUIDER].inputs.model;
  const h3ModelRef = g[H.GUIDER].inputs.model;
  const ltxSigmasRef = g[L.SAMPLER].inputs.sigmas;
  const h3SigmasRef = g[H.SAMPLER].inputs.sigmas;
  const cfg1 = Math.abs(vCfg - 1.0) < 1e-4 && Math.abs(aCfg - 1.0) < 1e-4;
  const vcOut = vcActive ? appendVideoConcat(g, d, job, {
    W, Hh, W2, H2, pass1Only,
    activeSections: vcSummary.sections,
    totalFrames: vcSummary.totalFrames,
    ltxModelRef, h3ModelRef, ltxSigmasRef, h3SigmasRef,
    cfg1, vCfg, aCfg, h3Smp, audioOut,
  }) : null;

  // Salidas: vídeo del pase 1 (opcional / único, omitido si VideoConcat) y vídeo final con post-proceso.
  const tag = job.dir === "ltx_h3" ? "L2H" : "H2L";
  const prefix = `${job.prefix}_${tag}`;
  if(pass1Only){
    const rawVid = vcOut ? vcOut.videoRef : [d.P1_DEC_V, 0];
    const rawAud = vcOut ? vcOut.audioRef : (audioOut || [d.P1_DEC_A, 0]);
    const p1Images = appendPost(g, rawVid, null, null, "p1post", job.postfx, job.seed);
    g.p1_create = { class_type: "CreateVideo", inputs: { images: p1Images, audio: rawAud, fps: FPS }, _meta: { title: vcOut ? "Vídeo final (Pase 1 Multi-sección)" : "Vídeo pase 1" } };
    g[N.FIRST_SAVE] = saveNode(`${prefix}_p1`, ["p1_create", 0], vcOut ? "Guardar multi-sección (pase 1)" : "Guardar pase 1");
    outputs.push(N.FIRST_SAVE);
  } else {
    if(job.savePass1 && !vcOut){
      g.p1_create = { class_type: "CreateVideo", inputs: { images: [d.P1_DEC_V, 0], audio: audioOut || [d.P1_DEC_A, 0], fps: FPS }, _meta: { title: "Vídeo pase 1" } };
      g[N.FIRST_SAVE] = saveNode(`${prefix}_p1`, ["p1_create", 0], "Guardar pase 1");
      outputs.push(N.FIRST_SAVE);
    }
    let rawVid = vcOut ? vcOut.videoRef : [d.DEC_V, 0];
    const rawAud = vcOut ? vcOut.audioRef : audioOut;
    if(job.faceRefine.enabled){
      // Con varias secciones no hay un prompt único: se usa solo el del elemento.
      const scene = vcOut ? null : { prompt: g[H.COND].inputs.prompt, image: g.img_load ? ["img_load", 0] : null };
      rawVid = appendElementRefine(g, H, rawVid, job, scene);
    }
    g[d.CREATE].inputs.images = appendPost(g, rawVid, job.rife, job.rtx, "post", job.postfx, job.seed);
    if(rawAud) g[d.CREATE].inputs.audio = rawAud;
    g[d.CREATE].inputs.fps = job.rife.enabled ? FPS * job.rife.multiplier : FPS;
    g[N.FINAL_SAVE] = saveNode(prefix, [d.CREATE, 0], "Guardar vídeo final");
    outputs.push(N.FINAL_SAVE);
  }
  delete g[d.SAVE];
  // Estado de la UI dentro de los metadatos del vídeo (restauración exacta).
  const last = g[N.FINAL_SAVE] || g[N.FIRST_SAVE];
  // Con la semilla realmente usada (en aleatoria cambia por variante).
  last._meta.ltxh3_state = { ...job.uiState, seed: job.seed, seedMode: "fixed" };

  pruneGraph(g, outputs);
  return g;
}

// Post-proceso de un clip ya generado (botones ✨ / ⚡ / 🔍 del reproductor).
const ON_DEMAND_LABEL = { interp: () => "interpolación", rtx: (job) => job.rtx.engine === "relayvsr" ? "RelayVSR" : "RTX VSR", face: (job) => `refinado (${refineLabel(job.faceRefine)})` };
const onDemandLabel = (job) => ON_DEMAND_LABEL[job.onDemand](job);
function buildOnDemandGraph(job){
  const src = job.sourceMedia;
  const g = job.onDemand === "face" ? JSON.parse(JSON.stringify(DIRS[job.dir].graph)) : {};
  Object.assign(g, {
    od_load: { class_type: "LoadVideo", inputs: { file: (src.subfolder ? src.subfolder + "/" : "") + src.filename + " [output]" }, _meta: { title: "Clip de origen" } },
    od_comp: { class_type: "GetVideoComponents", inputs: { video: ["od_load", 0] }, _meta: { title: "Componentes" } },
  });
  let images = ["od_comp", 0];
  if(job.onDemand === "face"){
    const H = DIRS[job.dir].h3;
    applyH3(g, H, job);
    applyPreview(g, H, "h3", job);
    images = appendElementRefine(g, H, images, job, null);
  } else images = appendPost(g, images, job.onDemand === "interp" ? job.rife : null, job.onDemand === "rtx" ? job.rtx : null, "od");
  let fps = ["od_comp", 2];
  if(job.onDemand === "interp"){
    // fps de origen × multiplicador (un clip ya interpolado no es de 24 fps).
    g.od_fps = { class_type: "ComfyMathExpression", inputs: { expression: `a * ${job.rife.multiplier}`, "values.a": ["od_comp", 2] }, _meta: { title: `FPS x${job.rife.multiplier}` } };
    fps = ["od_fps", 0];
  }
  g.od_create = { class_type: "CreateVideo", inputs: { images, audio: ["od_comp", 1], fps }, _meta: { title: "Crear vídeo" } };
  const base = src.filename.replace(/_\d+_?\.[^.]+$/, "").replace(/\.[^.]+$/, "");
  const suffix = job.onDemand === "face" ? "_refined" : job.onDemand === "interp" ? `_interp${job.rife.multiplier}x` : (job.rtx.engine === "relayvsr" ? `_relayvsr${job.rtx.scale}x` : (/^(DENOISE|DEBLUR)_/.test(job.rtx.quality) ? `_${job.rtx.quality.toLowerCase()}` : `_rtx${job.rtx.scale}x`));
  g[N.FINAL_SAVE] = saveNode(`${src.subfolder || "video"}/${base}${suffix}`, ["od_create", 0], "Guardar clip post-procesado");
  pruneGraph(g, [N.FINAL_SAVE]);
  return g;
}

// --- RESTAURACIÓN DESDE METADATOS ---
function applyUiState(s){
  state = mergeState(defaultState(), s);
  $("prompt").value = state.idea || "";
  renderAll();
  saveState();
}
// Vídeos sin estado propio (p.ej. los workflows originales lanzados en ComfyUI):
// se leen los valores principales con los mapas de nodos.
function stateFromGraph(wf){
  const dir = wf["10"]?.class_type === "EmptyLTXVLatentVideo" ? "ltx_h3"
    : (wf["8"]?.class_type === "MiniMaxH3ImageToVideo" ? "h3_ltx" : null);
  if(!dir) return null;
  const d = DIRS[dir], s = JSON.parse(JSON.stringify(state));
  s.dir = dir;
  const str = v => typeof v === "string" ? v : null;
  for(const model of ["ltx", "h3"]){
    const m = d[model];
    const mm = s.models[model];
    mm.unet = str(wf[m.UNET]?.inputs?.unet_name) || mm.unet;
    mm.clip = str(wf[m.CLIP]?.inputs?.clip_name) || mm.clip;
    mm.vaeV = str(wf[m.VAE_V]?.inputs?.vae_name) || mm.vaeV;
    mm.vaeA = str(wf[m.VAE_A]?.inputs?.vae_name) || mm.vaeA;
    // H3 sale de su H3PowerLoraStack; en vídeos antiguos (cadenas LoraLoaderModelOnly) se reparte por nombre.
    const legacy = Object.values(wf).filter(n => n?.class_type === "LoraLoaderModelOnly").flatMap(loraEntriesOf);
    const stackNodes = Object.values(wf).filter(n => n?.class_type === "H3PowerLoraStack");
    const stack = stackNodes.flatMap(loraEntriesOf);
    const loras = model === "h3" ? (stack.length ? stack : legacy.filter(l => isH3Name(l.lora))) : legacy.filter(l => !isH3Name(l.lora));
    if(loras.length) mm.loras = loras;
    if(model === "h3" && stackNodes.length){
      const ql = str(stackNodes[0]?.inputs?.quantized_layers);
      if(ql === "auto" || ql === "branch" || ql === "merge") mm.loraMode = ql;
    }
    const smp = s.sampling[model][roleOf(dir, model)];
    if(str(wf[m.SAMPLER_SEL]?.inputs?.sampler_name)) smp.sampler = wf[m.SAMPLER_SEL].inputs.sampler_name;
    if(str(wf[m.SIGMAS]?.inputs?.sigmas)){ smp.mode = "manual"; smp.sigmas = wf[m.SIGMAS].inputs.sigmas; }
    const attnNode = wf[`${m.UNET}_attn`];
    if(attnNode?.class_type === "ModelAttentionBackend" && str(attnNode.inputs?.attention)) smp.attnBackend = attnNode.inputs.attention;
    else if(attnNode?.class_type === "PathchSageAttentionKJ") smp.attnBackend = attnNode.inputs?.sage_attention || "sageattn3";
    if(model === "ltx" && wf[m.GUIDER]){
      if(wf[m.GUIDER].class_type === "BasicGuider"){ smp.videoCfg = 1.0; smp.audioCfg = 1.0; }
      else if(typeof wf[m.GUIDER].inputs?.video_cfg === "number"){
        smp.videoCfg = wf[m.GUIDER].inputs.video_cfg;
        smp.audioCfg = wf[m.GUIDER].inputs.audio_cfg ?? smp.videoCfg;
      }
    }
    if(model === "h3"){
      if(wf[m.SPARSE]){
        const spNode = wf[m.SPARSE];
        if(spNode.class_type === "H3SparseAttentionAdvanced"){
          smp.sparse.mode = "h3sparse";
          if(typeof spNode.inputs?.video_budget === "number") smp.sparse.budget = spNode.inputs.video_budget;
          if(str(spNode.inputs?.backend)) smp.sparse.h3Backend = spNode.inputs.backend;
          if(typeof spNode.inputs?.early_steps === "number") smp.sparse.earlySteps = spNode.inputs.early_steps;
          if(str(spNode.inputs?.head_budgets)) smp.sparse.headBudgets = spNode.inputs.head_budgets;
        }
      }
      if(wf.h3_memopt?.class_type === "H3MemoryOptimization"){
        smp.sparse.memOpt = true;
        if(str(wf.h3_memopt.inputs?.kitchen_v_memory_mode)) smp.sparse.memMode = wf.h3_memopt.inputs.kitchen_v_memory_mode;
      }
      if(wf.h3_aimdo?.class_type === "H3AIMDOResidencyLimiter"){
        smp.sparse.aimdoResidency = str(wf.h3_aimdo.inputs?.residency) || "0 blocks";
      }
    }
  }
  const latent = dir === "ltx_h3" ? wf["10"] : wf["8"];
  if(latent?.inputs){ s.width = latent.inputs.width; s.height = latent.inputs.height; }
  s.upscaleBy = 2;
  s.audio.mode = "none";
  s.videoConcat = defaultVideoConcat();
  if(typeof wf[NC.FRAMES]?.inputs?.value === "number") s.frames = wf[NC.FRAMES].inputs.value;
  if(typeof wf[NC.IDEA]?.inputs?.value === "string"){ s.idea = wf[NC.IDEA].inputs.value; s.promptMode = "ollama"; }
  const seed = wf[d[d.p1].NOISE]?.inputs?.noise_seed;
  if(typeof seed === "number"){ s.seed = seed; s.seedMode = "fixed"; }
  return s;
}
async function applyWorkflow(wf){
  const own = Object.values(wf).find(n => n && n._meta && n._meta.ltxh3_state);
  const s = own ? null : stateFromGraph(wf);
  if(!own && !s){ log("⚠️ Este vídeo no es de un workflow LTX⇄H3.", "l-warn"); return false; }
  if(own) applyUiState(own._meta.ltxh3_state);
  else { applyUiState(s); log("ℹ️ Vídeo sin estado LTXH3: restaurados modelos, LoRAs, sigmas, resolución, frames, seed e idea.", "l-info"); }
  const image = wf.img_load?.inputs?.image
    || Object.entries(wf).find(([id, n]) => !/^(vc_final_end_img|fr\d_ref)$/.test(id) && n?.class_type === "LoadImage")?.[1]?.inputs?.image;
  if(typeof image === "string" && image){
    const parts = image.replace(/\\/g, "/").split("/");
    await loadMediaAsInput({ filename: parts.pop(), subfolder: parts.join("/"), type: "input" }, { restored: true });
  }
  const lastImage = wf.img_end_load?.inputs?.image;
  if(typeof lastImage === "string" && lastImage){
    const parts = lastImage.replace(/\\/g, "/").split("/");
    await loadEndImageFromComfy({ filename: parts.pop(), subfolder: parts.join("/"), type: "input" });
  } else clearEndImage();
  for(const slot of [1, 2]){
    const face = wf[`fr${slot}_ref`]?.inputs?.image;
    if(typeof face === "string" && face){
      const parts = face.replace(/\\/g, "/").split("/");
      await loadRefFaceFromComfy(slot, { filename: parts.pop(), subfolder: parts.join("/"), type: "input" });
    } else clearRefFace(slot);
  }
  const vcEndImage = wf.vc_final_end_img?.inputs?.image;
  if(typeof vcEndImage === "string" && vcEndImage){
    const parts = vcEndImage.replace(/\\/g, "/").split("/");
    await loadVcFinalEndFromComfy({ filename: parts.pop(), subfolder: parts.join("/"), type: "input" });
  } else if(typeof clearVcFinalEndImage === "function"){
    clearVcFinalEndImage(true);
  }
  return true;
}

// Mismo criterio que el resto de UIs: el JSON "prompt" incrustado en el MP4. Se
// decodifica por bloques hasta cerrar el objeto (sin convertir el vídeo entero a texto).
function parseWorkflowFromBytes(bytes){
  const marker = new TextEncoder().encode('"prompt": {');
  let start = -1;
  outer: for(let i = 0; i <= bytes.length - marker.length; i++){
    for(let j = 0; j < marker.length; j++) if(bytes[i + j] !== marker[j]) continue outer;
    start = i + marker.length - 1; break;
  }
  // SaveVideo guarda el grafo como valor de la etiqueta MP4 "prompt": {"<id>": {...
  if(start < 0){
    const isDigit = b => b >= 0x30 && b <= 0x39, isWs = b => b === 0x20 || b === 0x09 || b === 0x0A || b === 0x0D;
    for(let i = 0; i < bytes.length - 4 && start < 0; i++){
      if(bytes[i] !== 0x7B || bytes[i + 1] !== 0x22) continue;
      let j = i + 2;
      while(j < bytes.length && isDigit(bytes[j])) j++;
      if(j === i + 2 || bytes[j] !== 0x22) continue;
      let k = j + 1;
      while(k < bytes.length && isWs(bytes[k])) k++;
      if(bytes[k] !== 0x3A) continue;
      k++;
      while(k < bytes.length && isWs(bytes[k])) k++;
      if(bytes[k] === 0x7B) start = i;
    }
  }
  if(start < 0) return null;
  const decoder = new TextDecoder("utf-8");
  let collected = "", depth = 0, inStr = false, esc = false;
  for(let pos = start; pos < bytes.length; pos += 1 << 20){
    const piece = decoder.decode(bytes.subarray(pos, Math.min(pos + (1 << 20), bytes.length)), { stream: true });
    for(let i = 0; i < piece.length; i++){
      const c = piece[i];
      if(inStr){ if(esc) esc = false; else if(c === "\\") esc = true; else if(c === '"') inStr = false; continue; }
      if(c === '"') inStr = true;
      else if(c === "{") depth++;
      else if(c === "}" && --depth === 0){
        try { return JSON.parse(collected + piece.slice(0, i + 1)); }
        catch(e){ console.warn("Workflow MP4 ilegible:", e.message); return null; }
      }
    }
    collected += piece;
  }
  return null;
}

async function extractWorkflowFromMP4(url){
  const CHUNK = 524288;
  try {
    const rHead = await fetch(url, { headers: { Range: `bytes=0-${CHUNK - 1}` } });
    if(rHead.ok){
      const headBytes = new Uint8Array(await rHead.arrayBuffer());
      const wfHead = parseWorkflowFromBytes(headBytes);
      if(wfHead || rHead.status !== 206) return wfHead;
      const cr = rHead.headers.get("Content-Range") || "";
      const total = parseInt(cr.split("/")[1] || "0", 10);
      if(total > CHUNK){
        const tailStart = Math.max(0, total - CHUNK);
        const rTail = await fetch(url, { headers: { Range: `bytes=${tailStart}-${total - 1}` } });
        if(rTail.ok){
          const wfTail = parseWorkflowFromBytes(new Uint8Array(await rTail.arrayBuffer()));
          if(wfTail) return wfTail;
        }
      }
    }
  } catch(_){}
  const r = await fetch(url);
  if(!r.ok) throw new Error("HTTP " + r.status);
  return parseWorkflowFromBytes(new Uint8Array(await r.arrayBuffer()));
}

// --- RENDER GENERAL ---
function renderAll(){
  $("width").value = state.width; $("height").value = state.height;
  $("frames").value = state.frames; $("batchSize").value = state.batch;
  $("seedVal").value = state.seed; setSeedMode(state.seedMode);
  $("promptLtx").value = state.promptLtx; $("promptH3").value = state.promptH3; $("negLtx").value = state.negLtx;
  $("llmUrl").value = state.llm.url; $("llmTemp").value = state.llm.temp; $("llmTempVal").textContent = Number(state.llm.temp).toFixed(2);
  $("llmCtx").value = state.llm.ctx; $("llmKeepAlive").value = state.llm.keepAlive;
  if(state.llm.model){
    if(!$("llmModel").querySelector(`option[value="${CSS.escape(state.llm.model)}"]`)){
      const o = document.createElement("option"); o.value = state.llm.model; o.textContent = state.llm.model.replace(/^[a-z]+:/, ""); $("llmModel").appendChild(o);
    }
    $("llmModel").value = state.llm.model;
  }
  setPromptMode(state.promptMode);
  renderSp("ltx"); renderSp("h3");
  renderModels("ltx"); renderModels("h3");
  $("i2vStrength").value = state.i2v.strength; $("i2vStrengthVal").textContent = Number(state.i2v.strength).toFixed(2);
  $("i2vFitRes").checked = state.i2v.fitRes; $("i2vToLlm").checked = state.i2v.llmImage;
  $("upscaleBy").value = state.upscaleBy; $("upscaleByVal").textContent = Number(state.upscaleBy).toFixed(2) + "x";
  $("evolveAuto").checked = state.evolveAuto;
  renderAudio();
  $("savePass1").checked = state.savePass1; $("pass1Only").checked = state.pass1Only;
  $("previewProfile").value = state.previewProfile || "light";
  $("autoTune").checked = state.autoTune !== false;
  $("filenamePrefix").value = state.prefix;
  renderFaceRefine();
  renderPost();
  if(typeof setVideoConcatUI === "function") setVideoConcatUI(state.videoConcat);
  renderDirection();
  updateLlmKeepAliveHint();
}

// --- COLA DE TRABAJOS ---
let jobQueue = [];
let activeJob = null;
let jobCounter = 0;
let uploadInProgress = false;
const promptVariantMap = {};   // prompt_id -> índice de variante
const displayedFiles = new Set();
const currentMedia = {};

function snapshotJob(){
  const s = JSON.parse(JSON.stringify(state));
  s.idea = $("prompt").value;
  return {
    id: ++jobCounter,
    ...s,
    spLtx: spText("ltx", s.sp.ltx),
    spH3: spText("h3", s.sp.h3),
    // Textos de los estilos propios de cada sección (null = los de la sección 1).
    vcSp: normalizeVcState(s.videoConcat).sections.map(sec => ({
      ltx: spAll("ltx")[sec.sp.ltx]?.prompt || null,
      h3: spAll("h3")[sec.sp.h3]?.prompt || null,
    })),
    upscaler: s.upscaler[s.dir],
    evolve: s.evolveAuto ? evolveParams() : null,
    inputImage,
    endImage: inputImage && !s.videoConcat?.enabled ? endImage : null,
    vcFinalEndImage,
    refFaces: s.faceRefine.enabled && !s.pass1Only ? refFaces.slice() : [],
    i2vStrength: s.i2v.strength,
    i2vToLlm: s.i2v.llmImage,
    batchSize: s.batch,
    uiState: s,
  };
}
function validateJob(job){
  if(job.onDemand && job.onDemand !== "face") return true;
  const activeModels = job.onDemand ? ["h3"] : job.pass1Only ? [DIRS[job.dir].p1] : ["ltx", "h3"];
  for(const m of activeModels){
    const mm = job.models[m];
    const checks = [
      ["UNet", mm.unet, AVAILABLE_UNETS],
      ["Text encoder", mm.clip, AVAILABLE_CLIPS],
      ["VAE vídeo", mm.vaeV, AVAILABLE_VAES],
      ["VAE audio", mm.vaeA, AVAILABLE_VAES],
    ];
    for(const [lbl, val, list] of checks){
      if(list?.length && val && !list.includes(val)){
        log(`⚠️ ${MODEL_LABEL[m]} · ${lbl} no encontrado en disco: ${val}`, "l-err");
        return false;
      }
    }
    const missLora = (mm.loras || []).find(l => l.on && l.lora && AVAILABLE_LORAS?.length && !AVAILABLE_LORAS.includes(l.lora));
    if(missLora){
      log(`⚠️ ${MODEL_LABEL[m]} · LoRA activa no encontrada en disco: ${missLora.lora}`, "l-err");
      return false;
    }
  }
  if(job.onDemand) return true;
  if(job.pass1Only && job.faceRefine.enabled) log("ℹ️ \"Solo pase 1\" no aplica el refinado de elementos; puedes lanzarlo después con ✨ Refinar sobre el clip.", "l-info");
  if(job.audio.mode === "lock" && !job.audio.guide){ log("⚠️ El bloqueo de audio necesita una pista guía.", "l-err"); return false; }
  if(job.audio.mode === "final" && !job.audio.guide && !job.audio.music){ log("⚠️ Carga una pista de audio o desactiva el audio externo.", "l-err"); return false; }
  if(job.audio.mode !== "none" && [job.audio.guide, job.audio.music].some(t => t && t.end && t.end <= (t.start || 0))){ log("⚠️ En el audio, el fin debe ser mayor que el inicio.", "l-err"); return false; }
  if(job.videoConcat?.enabled){
    if(job.audio.mode === "lock"){
      log("⚠️ El bloqueo de audio (lock) no es compatible con Video Concatenation; usa \"Sin audio externo\" o \"Pista final\".", "l-err");
      return false;
    }
    const guide = (job.dir === "h3_ltx") ? snapH3GuideFrames(job.videoConcat.h3GuideFrames) : 0;
    if(guide > 0){
      const vcSummary = computeVcSections(job.videoConcat, job.dir, job.frames, job.promptMode, job.idea, job.promptLtx, job.promptH3);
      if(job.frames <= guide || vcSummary.sections.some(s => s.frames <= guide)){
        log(`⚠️ Todas las secciones deben durar más que H3 Guide Frames (${guide}f).`, "l-err");
        return false;
      }
    }
    if(job.promptMode === "manual" && (!job.pass1Only || DIRS[job.dir].p1 === "h3")){
      const vcSummary = computeVcSections(job.videoConcat, job.dir, job.frames, job.promptMode, job.idea, job.promptLtx, job.promptH3);
      if(vcSummary.sections.some(s => s.promptH3 && !s.promptH3.includes("<Picture 1>"))){
        log("⚠️ Alguna continuación manual en MiniMax H3 no menciona <Picture 1>: H3 ignorará el enlace visual.", "l-warn");
      }
    }
  }
  // Sin "<Picture 1>" en el texto, H3 trata el pase como texto a vídeo e ignora el primer frame.
  if(job.inputImage && job.promptMode === "manual" && !job.promptH3.includes("<Picture 1>")){
    log("⚠️ Hay imagen de inicio pero el prompt de H3 no menciona <Picture 1>: H3 la ignorará. Empieza con \"For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\"", "l-warn");
  }
  if(job.endImage && job.promptMode === "manual" && (!job.pass1Only || DIRS[job.dir].p1 === "h3") && !/Picture 2/.test(job.promptH3)){
    log(`⚠️ Hay último fotograma pero el prompt de H3 no menciona <Picture 2>. Empieza con "${h3EndFrameLine(job.frames)}"`, "l-warn");
  }
  if(job.videoConcat?.enabled && endImage && job.inputImage) log("ℹ️ Con Video Concatenation se usa su propia imagen final; el último fotograma del panel de inicio se ignora.", "l-info");
  if(job.promptMode === "ollama"){
    if(!job.idea.trim()){ log("⚠️ Escribe la idea en el panel Prompt.", "l-err"); return false; }
    if(!job.llm.model){ log("⚠️ Elige un modelo LLM (o pasa a prompts manuales).", "l-err"); return false; }
  } else {
    const needH3 = !job.pass1Only || DIRS[job.dir].p1 === "h3";
    const needLtx = !job.pass1Only || DIRS[job.dir].p1 === "ltx";
    if((needLtx && !job.promptLtx.trim()) || (needH3 && !job.promptH3.trim())){
      log("⚠️ Modo manual: rellena los prompts de LTX-2.5 y MiniMax H3.", "l-err"); return false;
    }
  }
  return true;
}

function updateQueueUI(){
  const count = jobQueue.length;
  $("btnClearQueue").disabled = (count === 0 && pendingVariants() === 0);
  const activeRemaining = activeJob ? Math.max(1, totalBatchSize - currentBatchIndex) : 0;
  const queued = jobQueue.reduce((a, j) => a + (j.batchSize || 1), 0);
  const total = activeRemaining + queued + (serverQueueState.pending || 0);
  $("queueTotalNum").textContent = total;
  $("queueTotalBadge").classList.toggle("active", total > 0);
  $("queueItemsTitle").textContent = `Ver trabajos en cola (${count})`;
  $("queueItemsAccordion").style.display = count > 0 ? "block" : "none";
  const list = $("queueItemsList");
  list.innerHTML = "";
  jobQueue.forEach((job, idx) => {
    const row = document.createElement("div");
    row.className = "queue-item-row";
    const desc = job.onDemand ? `${onDemandLabel(job)} · ${job.sourceMedia.filename}` : `${job.dir === "ltx_h3" ? "LTX→H3" : "H3→LTX"} · ${(job.idea || job.promptLtx || "").slice(0, 30)}`;
    row.innerHTML = `<div class="queue-item-left" title="${escapeHtml(desc)}"><span class="queue-item-id">#${job.id}</span><span class="queue-item-desc">${escapeHtml(desc)} · ${job.batchSize || 1} var</span></div><span class="queue-item-del" title="Quitar de la cola">×</span>`;
    row.querySelector(".queue-item-del").addEventListener("click", () => { jobQueue.splice(idx, 1); updateQueueUI(); log(`🗑️ Job #${job.id} quitado de la cola.`, "l-ok"); });
    list.appendChild(row);
  });
}
$("queueItemsToggle").addEventListener("click", () => $("queueItemsAccordion").classList.toggle("open"));
$("btnClearQueue").addEventListener("click", clearPendingQueue);

async function enqueueJob(job){
  if(!validateJob(job)) return;
  if(activeJob){
    jobQueue.push(job);
    updateQueueUI();
    log(`📥 Job #${job.id} en cola (${jobQueue.length} en espera).`, "l-info");
  } else {
    await startJob(job);
  }
}
async function startJob(job){
  activeJob = job;
  // Antes de las subidas: "Vaciar cola" puede recortar el batch mientras duran.
  totalBatchSize = job.batchSize || 1;
  currentBatchIndex = 0;
  updateQueueUI();
  try {
    await ensureSocketConnected();
    if(job.inputImage){
      uploadInProgress = true;
      try { job.image = (await uploadInputImage(job.inputImage)).name; }
      finally { uploadInProgress = false; }
    }
    if(job.endImage){
      uploadInProgress = true;
      try { job.endImageName = (await uploadInputImage(job.endImage)).name; }
      finally { uploadInProgress = false; }
    }
    if(job.refFaces?.some(Boolean)){
      uploadInProgress = true;
      const passes = refinePasses(job.faceRefine);
      try { job.refFaceNames = await Promise.all(job.refFaces.map(async (f, i) => f && passes[i]?.el === "face" ? (await uploadInputImage(f)).name : null)); }
      finally { uploadInProgress = false; }
    }
    if(job.videoConcat?.enabled && job.vcFinalEndImage){
      uploadInProgress = true;
      try { job.vcFinalEndImageName = (await uploadInputImage(job.vcFinalEndImage)).name; }
      finally { uploadInProgress = false; }
    }
    batchSeedMode = job.seedMode === "random" ? "random" : "fixed";
    $("time1").textContent = "";
    setRun("busy", job.onDemand ? `Post-proceso de ${job.sourceMedia.filename}...` : `Job #${job.id} · ${totalBatchSize} variante(s)...`);
    enableStopButtons(true);
    await runSingleGeneration(0);
  } catch(err){
    log(`❌ Error al iniciar el job #${job.id}: ${err.message || err}`, "l-err");
    setRun("bad", "Error");
    finishCurrentJob();
  }
}
function finishCurrentJob(){
  activeJob = null;
  if(jobQueue.length){
    const next = jobQueue.shift();
    updateQueueUI();
    startJob(next);
  } else {
    setRun("ok", "en reposo");
    clearPreview();
    enableStopButtons(false);
    updateQueueUI();
  }
}
async function submitGraph(graph, seed, varIndex){
  uploadInProgress = true;
  const r = await fetch(server() + "/prompt", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ prompt: graph, client_id: CLIENT_ID, extra_data: { extra_pnginfo: { workflow: graph }, preview_method: getPreviewMethod() === "none" ? "none" : "latent2rgb" } }),
  }).finally(() => { uploadInProgress = false; });
  if(!r.ok){ const t = await r.text().catch(() => ""); throw new Error("HTTP " + r.status + " " + t.slice(0, 400)); }
  const data = await r.json();
  if(data.error) throw new Error(JSON.stringify(data.error));
  pendingSeeds[data.prompt_id] = seed;
  promptVariantMap[data.prompt_id] = varIndex;
  currentPromptId = data.prompt_id;
  startTimer(data.prompt_id, 1);
  h3LastSubmitted = { promptId: data.prompt_id, graph, seed, varIndex };
  pollFallback(data.prompt_id);
  return data.prompt_id;
}
CONFIG.retryFailedPrompt = function(pid, error){
  const retry = h3RetryWithoutUndetected(pid, error, submitGraph);
  return retry && retry.then(newPid => {
    if(runTimes[pid]) runTimes[newPid] = { ...runTimes[pid], retried: true };
    delete runTimes[pid]; delete promptVariantMap[pid];
  });
};
async function runSingleGeneration(index){
  if(!activeJob) return;
  const job = activeJob;
  try {
    const seed = job.seedMode === "random" ? randomSeed() : job.seed + index;
    let variant = job;
    if(job.evolve){
      // Cada variante lleva su transmutación, también en los metadatos (restauración exacta).
      const evolved = evolvedPrompts(job, job.evolve);
      variant = { ...job, ...evolved, uiState: { ...job.uiState, ...evolved, evolveAuto: false } };
      log(`🧬 Variante ${index + 1}: ${Object.values(evolved).join(" · ")}`, "l-info");
    }
    const graph = buildGraph({ ...variant, seed });
    variantCounter++;
    const varIndex = variantCounter;
    log(job.onDemand ? `Encolando ${onDemandLabel(job)} de ${job.sourceMedia.filename}...`
      : `Var ${varIndex} · ${job.dir === "ltx_h3" ? "LTX→H3" : "H3→LTX"} · seed ${seed} · ${job.width}×${job.height} · ${job.frames}f${job.pass1Only ? " · solo pase 1" : ""}...`);
    await submitGraph(graph, seed, varIndex);
  } catch(err){
    const timeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
    log(`❌ No se pudo encolar${timeout ? " (timeout del backend)" : ""}: ${err.message || err}`, "l-err");
    finishCurrentJob();
  }
}
$("btnGenerate").addEventListener("click", () => enqueueJob(snapshotJob()));

// --- MEJORAR PROMPT (idea previa; solo Ollama/llama.cpp, sin LTX2) ---
(function initEnhancerUI(){
  const chain = $("enhancerChainMode");
  chain.innerHTML = `<option value="off">Desactivado</option><option value="ollama">Ollama</option>`;
  chain.value = "ollama";
  for(const id of ["ltx2Temperature", "ltx2Seed", "ltx2PreviewText"]){
    const row = $(id)?.closest(".enhancer-row");
    if(row) row.style.display = "none";
  }
})();
$("btnEnhance").addEventListener("click", async () => {
  if($("enhancerChainMode").value === "off"){ log("⚠️ Cadena de mejora desactivada.", "l-warn"); return; }
  const model = $("enhancerModel").value;
  if(!model){ log("⚠️ Selecciona un modelo de LLM (Ollama / llama.cpp)", "l-err"); return; }
  const mode = $("enhancerMode").value, styleKey = $("enhancerStyle").value;
  const system = getCurrentSysPrompt(loadSysPrompts(), mode, styleKey);
  const idea = $("prompt").value.trim();
  if(mode !== "vision" && !idea){ log("⚠️ Escribe la idea en el panel Prompt.", "l-err"); return; }
  const payload = { model, system, prompt: idea, stream: false, options: { num_ctx: 8192 } };
  if(mode === "vision"){
    if(!inputImage){ log("⚠️ Modo visión: carga una imagen de inicio.", "l-err"); return; }
    try { payload.images = [await resizeFileToBase64(inputImage.file, getEnhancerVisionSize())]; }
    catch(e){ log("❌ No se pudo leer la imagen: " + (e.message || e), "l-err"); return; }
    payload.prompt = idea ? `FIRST FRAME: the image above.\nUSER IDEA (follow it): ${idea}` : "FIRST FRAME: the image above. No user idea: propose a natural continuation.";
  }
  const btn = $("btnEnhance");
  btn.disabled = true; btn.textContent = "Mejorando...";
  $("enhancerOutput").value = ""; $("enhancerMetaInfo").textContent = "";
  try {
    const { text, elapsedMs } = await streamOllamaGenerate(payload, $("enhancerOutput"));
    const t = fmtMs(elapsedMs);
    $("enhancerOutput").value = text;
    $("enhancerMetaInfo").textContent = `${model} · ${mode} · ${styleKey} · ${t}`;
    log(`Idea mejorada en ${t} (${model}). Pulsa 'Usar como prompt' para aplicarla.`, "l-ok");
  } catch(e){
    log("❌ Error al mejorar: " + e.message, "l-err");
    $("enhancerOutput").value = "Error: " + e.message;
  } finally {
    btn.disabled = false; btn.textContent = "Mejorar prompt";
  }
});
// common.js cambia #prompt sin evento "input": guardar la idea aplicada.
$("btnUseAsPrompt").addEventListener("click", saveState);

function enqueueOnDemand(kind){
  const media = currentMedia[1];
  if(!media){ log("⚠️ No hay vídeo en el reproductor.", "l-warn"); return; }
  if(kind === "face"){
    enqueueJob({ ...snapshotJob(), onDemand: kind, sourceMedia: { ...media }, batchSize: 1, evolve: null, inputImage: null, endImage: null,
      vcFinalEndImage: null, faceRefine: { ...state.faceRefine, enabled: true }, refFaces: refFaces.slice() });
    return;
  }
  enqueueJob({
    id: ++jobCounter, onDemand: kind, sourceMedia: { ...media }, batchSize: 1, seedMode: "fixed", seed: 0,
    rife: { ...state.rife, enabled: true }, rtx: { ...state.rtx, enabled: true },
  });
}
$("btnFaceRefine1").addEventListener("click", () => enqueueOnDemand("face"));
$("btnInterpolate1").addEventListener("click", () => enqueueOnDemand("interp"));
$("btnRtxUpscale1").addEventListener("click", () => enqueueOnDemand("rtx"));

// --- AUDIO EXTERNO ---
const AUDIO_SLOTS = { guide: "Guía (voz o ritmo)", music: "Música (solo en la mezcla final)" };
const AUDIO_HINTS = {
  final: "Sustituye el audio al guardar; los modelos no lo oyen. Con las dos pistas, se mezclan. Fin vacío = lo que dure el vídeo.",
  lock: "LTX y H3 generan el vídeo oyendo la guía, sin modificarla. El vídeo final lleva la guía original y, si hay, la música. Fin vacío = lo que dure el vídeo; si el tramo es más corto, el modelo genera el resto.",
};
$("audioSlots").innerHTML = Object.entries(AUDIO_SLOTS).map(([slot, label]) => `<div class="row"><label>${label}</label>
  <div class="dropzone" data-audio-dz="${slot}"><input type="file" accept="audio/*"><div class="ph" data-audio-ph="${slot}"></div></div>
  <div data-audio-box="${slot}" style="display:none;align-items:center;gap:6px;margin-top:6px;"><audio data-audio-player="${slot}" controls style="flex:1;min-width:0;height:32px;"></audio><button type="button" class="ghost btn-mini" data-audio-del="${slot}" title="Quitar audio">✕</button></div>
  <div class="two-col" data-audio-trim="${slot}" style="display:none;margin-top:6px;"><div><label>Inicio (s)</label><input type="number" min="0" step="0.1" data-audio-start="${slot}"></div><div><label>Fin (s)</label><input type="number" min="0" step="0.1" placeholder="vacío" data-audio-end="${slot}"></div></div></div>`).join("");
function renderAudio(){
  const a = state.audio;
  $("audioMode").value = a.mode;
  $("audioControls").style.display = a.mode === "none" ? "none" : "block";
  $("audioMusicDb").value = a.musicDb;
  $("audioMusicDbVal").textContent = `${a.musicDb} dB`;
  $("audioHint").textContent = AUDIO_HINTS[a.mode] || "";
  for(const slot of Object.keys(AUDIO_SLOTS)){
    const cur = a[slot], player = document.querySelector(`[data-audio-player="${slot}"]`);
    document.querySelector(`[data-audio-ph="${slot}"]`).textContent = cur ? cur.label : "arrastra un audio o clic (WAV, MP3, FLAC)";
    document.querySelector(`[data-audio-box="${slot}"]`).style.display = cur ? "flex" : "none";
    document.querySelector(`[data-audio-trim="${slot}"]`).style.display = cur ? "grid" : "none";
    document.querySelector(`[data-audio-start="${slot}"]`).value = cur?.start || 0;
    document.querySelector(`[data-audio-end="${slot}"]`).value = cur?.end || "";
    if(cur && player.dataset.name !== cur.name){ player.src = mediaViewUrl({ filename: cur.name, subfolder: "", type: "input" }); player.dataset.name = cur.name; }
    if(!cur && player.dataset.name){ player.removeAttribute("src"); delete player.dataset.name; }
  }
  if($("vcLlmImageRow")) $("vcLlmImageRow").style.display = state.promptMode === "ollama" ? "" : "none";
  if(typeof updateVideoConcatHints === "function") updateVideoConcatHints();
}
$("audioMode").addEventListener("change", e => { state.audio.mode = e.target.value; renderAudio(); saveState(); });
async function uploadAudioFile(slot, file){
  if(file.type && !/^audio\//.test(file.type)){ log("⚠️ Solo se admiten archivos de audio.", "l-warn"); return; }
  const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || "wav").toLowerCase();
  const fd = new FormData();
  fd.append("image", file, `ltxh3_${slot}_${Date.now()}.${ext}`);
  try {
    const r = await fetch(server() + "/upload/image", { method: "POST", body: fd, signal: AbortSignal.timeout(120000) });
    if(!r.ok) throw new Error("HTTP " + r.status);
    state.audio[slot] = { name: (await r.json()).name, label: file.name, start: 0, end: null };
    renderAudio(); saveState();
    log(`🎵 Audio cargado: ${file.name}`, "l-ok");
  } catch(e){ log("❌ No se pudo subir el audio: " + e.message, "l-err"); }
}
$("audioMusicDb").addEventListener("input", e => { state.audio.musicDb = parseInt(e.target.value, 10); $("audioMusicDbVal").textContent = `${state.audio.musicDb} dB`; saveState(); });
for(const slot of Object.keys(AUDIO_SLOTS)){
  const dz = document.querySelector(`[data-audio-dz="${slot}"]`), input = dz.querySelector("input");
  dz.addEventListener("click", () => input.click());
  input.addEventListener("change", e => { if(e.target.files[0]) uploadAudioFile(slot, e.target.files[0]); e.target.value = ""; });
  dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("drag"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag"));
  dz.addEventListener("drop", e => { e.preventDefault(); dz.classList.remove("drag"); if(e.dataTransfer.files[0]) uploadAudioFile(slot, e.dataTransfer.files[0]); });
  document.querySelector(`[data-audio-del="${slot}"]`).addEventListener("click", () => { state.audio[slot] = null; renderAudio(); saveState(); });
  for(const field of ["start", "end"]) document.querySelector(`[data-audio-${field}="${slot}"]`).addEventListener("change", e => { state.audio[slot][field] = parseFloat(e.target.value) || (field === "start" ? 0 : null); saveState(); });
}

// --- VIDEO CONCATENATION (MULTI-SECCIÓN) ---
const VIDEOCONCAT_MAX_SECTIONS = 32;
let vcFinalEndImage = null;

const VC_ENHANCE_IDEA_SYSTEM = `You are a creative director writing the NEXT scene beat of a continuous audiovisual video.
You receive the previous section's idea/description and the user's draft or direction for this continuation section.
Write 2 to 4 vivid sentences in English continuing seamlessly from the exact moment the previous section ended: describe subjects, observable physical actions in chronological order, camera movement, lighting/environment evolution, and sound effects/dialogue.
Maintain strict continuity of characters, outfits, setting, and visual style; do NOT restart the story from scratch.
If a TARGET FINAL END IMAGE is attached, guide the beat so the section converges smoothly toward that closing composition.
Output ONLY the rewritten scene idea in English (no prefaces, no headings, no tags).`;

const VC_REFINE_IDEA_SYSTEM = `You are an editor refining the scene description of a continuation section in a multi-section video.
You receive the PREVIOUS SECTION idea (continuity context), the CURRENT SECTION idea, and REQUESTED CHANGES.
Rewrite ONLY the CURRENT SECTION idea applying the changes while preserving continuity (subjects, clothing, setting, style).
Respond in the same language as the current section idea and output ONLY the revised text.`;

const VC_ENHANCE_LTX_SYSTEM = `You are an expert Video Prompt Engineer for LTX-2.5 multi-section continuations.
Continue directly from the end of the previous section without restarting.
Write ONE cohesive, dense English paragraph covering framing, visual continuity (subjects, wardrobe, setting, lighting), chronological physical action, camera movement, and positive diegetic audio/foley cues at the end.
If a TARGET FINAL END IMAGE is attached, guide the action and camera framing to converge toward that final image.
Output ONLY the single English paragraph (no headings, lists, or <Picture 1> tags).`;

const VC_ENHANCE_H3_SYSTEM = `You are an expert video prompt director for MiniMax H3 Image-to-Video with Audio (I2VA) multi-section continuations.
In MiniMax H3, <Picture 1> is the exact visual anchor frame (or trailing motion clip) from the end of the previous section.
Maintain strict continuity with the previous section; do NOT restart the scene. If a TARGET FINAL END IMAGE is attached, converge toward it cleanly.
Output strictly in this official format with no markdown or commentary:

For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.

integrated_multimodal_description: [Shot 1] <Visual style>, <shot framing> from <Picture 1>, <camera motion> as <chronological physical action continuing from the previous section>.

overall_soundscape: <1-3 English sentences of ambient audio and foley>.

non_diegetic_music: <1-2 English sentences of background score, or N/A>.`;

const VC_REFINE_MODEL_SYSTEM = `You are an expert editor of prompts for a multi-section hybrid video continuation.
You receive the target model format (LTX-2.5 single paragraph OR MiniMax H3 structured with <Picture 1>), PREVIOUS SECTION prompt for continuity, CURRENT SECTION prompt, and REQUESTED CHANGES.
Rewrite ONLY the CURRENT SECTION prompt applying the requested changes while keeping visual continuity and preserving the model's required structure.
Output ONLY the revised prompt text.`;

function alignLtxFrames(n){
  const raw = Math.max(9, Math.round(n));
  const rem = (raw - 1) % 8;
  return rem === 0 ? raw : raw + (8 - rem);
}

function snapH3GuideFrames(n){
  const v = parseInt(n, 10) || 0;
  return v < 5 ? 0 : Math.min(107, v - ((v - 5) % 17));
}

function resolveVcSectionFrames(rawDur, unit, sec1Frames){
  const s = String(rawDur ?? "").trim();
  if(!s) return sec1Frames;
  const num = parseFloat(s);
  if(!isFinite(num) || num <= 0) return sec1Frames;
  if(unit === "frames"){
    return alignLtxFrames(Math.min(10000, Math.round(num)));
  }
  return alignLtxFrames(Math.min(10000, Math.round(num * FPS)));
}

function parseVcPipePrompts(raw){
  if(!raw || typeof raw !== "string") return [];
  return raw.split("|||").map(p => p.trim()).filter(Boolean).slice(0, VIDEOCONCAT_MAX_SECTIONS - 1);
}

function normalizeVcSectionItem(item){
  if(!item || typeof item !== "object"){
    return { prompt: "", promptLtx: "", promptH3: "", duration: "", enhanceMode: "text", refineText: "", sp: { ltx: "", h3: "" } };
  }
  return {
    prompt: typeof item.prompt === "string" ? item.prompt : "",
    promptLtx: typeof item.promptLtx === "string" ? item.promptLtx : "",
    promptH3: typeof item.promptH3 === "string" ? item.promptH3 : "",
    duration: item.duration != null ? String(item.duration) : "",
    enhanceMode: item.enhanceMode === "vision" ? "vision" : "text",
    refineText: typeof item.refineText === "string" ? item.refineText : "",
    // Estilo de system prompt propio por modelo; "" = el de la sección 1.
    sp: { ltx: item.sp?.ltx || "", h3: item.sp?.h3 || "" },
  };
}

function normalizeVcState(raw){
  const base = { ...defaultVideoConcat(), ...(raw && typeof raw === "object" ? raw : {}) };
  base.enabled = !!base.enabled;
  base.sectionCount = Math.max(2, Math.min(VIDEOCONCAT_MAX_SECTIONS, parseInt(base.sectionCount, 10) || 2));
  base.durationUnit = base.durationUnit === "frames" ? "frames" : "seconds";
  base.h3GuideFrames = snapH3GuideFrames(base.h3GuideFrames);
  base.llmImage = !!base.llmImage;
  base.transitionFrames = Math.max(1, Math.min(60, parseInt(base.transitionFrames, 10) || 12));
  base.transitionMode = ["crossfade", "fade_to_black", "fade_to_white", "dissolve"].includes(base.transitionMode)
    ? base.transitionMode : "crossfade";
  base.frameMode = base.frameMode === "include_overlap" ? "include_overlap" : "exclude_overlap";
  base.enableColorMatch = base.enableColorMatch !== false;
  base.colorStrength = isFinite(parseFloat(base.colorStrength)) ? Math.max(0, Math.min(1, parseFloat(base.colorStrength))) : 0.5;
  base.enableTemporalBlend = base.enableTemporalBlend !== false;
  base.temporalStrength = isFinite(parseFloat(base.temporalStrength)) ? Math.max(0, Math.min(1, parseFloat(base.temporalStrength))) : 0.5;
  base.enableAudioFade = base.enableAudioFade !== false;
  base.audioCrossfadeFrames = Math.max(1, Math.min(60, parseInt(base.audioCrossfadeFrames, 10) || 8));
  const arr = Array.isArray(base.sections) ? base.sections.map(normalizeVcSectionItem) : [];
  while(arr.length < base.sectionCount - 1){
    arr.push(normalizeVcSectionItem(null));
  }
  base.sections = arr;
  return base;
}

function computeVcSections(rawVc, dir, sec1Frames, promptMode, ideaFallback, ltxFallback, h3Fallback){
  const vc = normalizeVcState(rawVc);
  const count = Math.max(0, vc.sectionCount - 1);
  const overlap = (dir === "h3_ltx" && vc.h3GuideFrames > 0) ? vc.h3GuideFrames : 1;
  const effFrameMode = (vc.frameMode === "include_overlap" && overlap === 1) ? "include_overlap" : "exclude_overlap";
  let prevIdea = (ideaFallback || "").trim();
  let prevLtx = (ltxFallback || "").trim();
  let prevH3 = (h3Fallback || "").trim();
  let totalFrames = sec1Frames;
  const sections = [];
  for(let i = 0; i < count; i++){
    const item = vc.sections[i] || normalizeVcSectionItem(null);
    const ownIdea = (item.prompt || "").trim();
    const effIdea = ownIdea || prevIdea;
    if(effIdea) prevIdea = effIdea;

    const ownLtx = (item.promptLtx || "").trim();
    const effLtx = ownLtx || prevLtx;
    if(effLtx) prevLtx = effLtx;

    const ownH3 = (item.promptH3 || "").trim();
    const effH3 = ownH3 || prevH3;
    if(effH3) prevH3 = effH3;

    const frames = resolveVcSectionFrames(item.duration, vc.durationUnit, sec1Frames);
    totalFrames += effFrameMode === "include_overlap" ? frames : (frames - overlap);
    sections.push({
      index: i,
      secNum: i + 2,
      prompt: effIdea,
      ownPrompt: ownIdea,
      promptLtx: effLtx,
      ownPromptLtx: ownLtx,
      promptH3: effH3,
      ownPromptH3: ownH3,
      frames,
    });
  }
  return { sections, totalFrames, overlap, effectiveFrameMode: effFrameMode };
}

function updateVcDimmedRows(){
  const cmRow = $("vcEnableColorMatch")?.closest(".vc-check-row");
  if(cmRow) cmRow.classList.toggle("vc-dimmed", !$("vcEnableColorMatch")?.checked);
  const tbRow = $("vcEnableTemporalBlend")?.closest(".vc-check-row");
  if(tbRow) tbRow.classList.toggle("vc-dimmed", !$("vcEnableTemporalBlend")?.checked);
  const afRow = $("vcEnableAudioFade")?.closest(".vc-check-row");
  if(afRow) afRow.classList.toggle("vc-dimmed", !$("vcEnableAudioFade")?.checked);
}

function updateVcGuideControl(){
  const isH2L = state.dir === "h3_ltx";
  const sel = $("vcH3GuideFrames");
  const hint = $("vcH3GuideHint");
  if(sel) sel.disabled = !isH2L;
  if(hint){
    hint.textContent = isH2L
      ? "Ancla los últimos N frames de la sección anterior en el pase 1 H3 (MiniMaxH3AddGuide). Reemplaza al solape de 1 frame."
      : "Solo disponible en dirección H3 → LTX (cuando MiniMax H3 genera el pase 1). En LTX → H3 se usa siempre 1 frame.";
  }
}

function updateVideoConcatHints(){
  const st = normalizeVcState(state.videoConcat);
  state.videoConcat = st;
  const sec1Frames = alignLtxFrames(state.frames || 73);
  const summary = computeVcSections(
    st,
    state.dir,
    sec1Frames,
    state.promptMode,
    $("prompt")?.value || state.idea || "",
    state.promptLtx,
    state.promptH3
  );

  if($("vcSectionsBadge")){
    const cont = st.sectionCount - 1;
    $("vcSectionsBadge").textContent = `(Vídeo 1 + ${cont} ${cont === 1 ? "continuación" : "continuaciones"})`;
  }
  if($("vcSectionCountVal")) $("vcSectionCountVal").textContent = String(st.sectionCount);

  const fmSel = $("vcFrameMode");
  const fmHint = $("vcFrameModeHint");
  if(fmSel){
    const incOpt = fmSel.querySelector('option[value="include_overlap"]');
    if(incOpt) incOpt.disabled = summary.overlap > 1;
    if(summary.overlap > 1 && fmSel.value === "include_overlap"){
      fmSel.value = "exclude_overlap";
      st.frameMode = "exclude_overlap";
    }
  }
  if(fmHint){
    fmHint.textContent = summary.overlap > 1
      ? `H3 Guide Frames = ${summary.overlap}f: se usa exclude_overlap para no repetir frames en las uniones.`
      : "exclude_overlap evita repetir el frame de enlace; include_overlap lo conserva.";
  }

  const shortWarnings = [];
  if(state.audio?.mode === "lock" && st.enabled){
    shortWarnings.push("Audio externo 'Bloqueo' no es compatible con Video Concatenation (usa Sin audio o Pista final).");
  }
  if(state.dir === "h3_ltx" && st.h3GuideFrames > 0){
    if(sec1Frames <= st.h3GuideFrames) shortWarnings.push(`Sec 1 (${sec1Frames}f) debe ser > H3 Guide Frames (${st.h3GuideFrames}f)`);
    summary.sections.forEach(sec => {
      if(sec.frames <= st.h3GuideFrames) shortWarnings.push(`Sec ${sec.secNum} (${sec.frames}f) debe ser > H3 Guide Frames (${st.h3GuideFrames}f)`);
    });
  }

  const parts = [`Sec 1: ${sec1Frames}f${isH3Frames(sec1Frames) ? "✓" : ""}`];
  const cards = $("vcSectionsList")?.querySelectorAll(".vc-card") || [];
  summary.sections.forEach((sec, i) => {
    parts.push(`Sec ${sec.secNum}: ${sec.frames}f${isH3Frames(sec.frames) ? "✓" : ""}`);
    const card = cards[i];
    if(card){
      const hint = card.querySelector(".vc-sec-frames-hint");
      if(hint) hint.textContent = `${sec.frames}f · ${(sec.frames / FPS).toFixed(1)}s${isH3Frames(sec.frames) ? "✓" : ""}`;
      const durInp = card.querySelector(".vc-sec-dur");
      if(durInp){
        durInp.placeholder = st.durationUnit === "frames" ? String(sec1Frames) : `${(sec1Frames / FPS).toFixed(1)}s`;
      }
    }
  });

  if($("vcDurationSummary")){
    const totalSec = (Math.max(1, summary.totalFrames) / FPS).toFixed(1);
    const guideInfo = summary.overlap > 1 ? ` · Guide ${summary.overlap}f` : "";
    $("vcDurationSummary").textContent = `${parts.join(" · ")} → Total: ${summary.totalFrames}f (~${totalSec}s${guideInfo})`;
  }
  if($("vcValidationWarn")){
    if(shortWarnings.length){
      $("vcValidationWarn").style.display = "";
      $("vcValidationWarn").textContent = "⚠️ " + shortWarnings.join(" · ");
    } else {
      $("vcValidationWarn").style.display = "none";
      $("vcValidationWarn").textContent = "";
    }
  }
}

function renderVcSectionCards(){
  const list = $("vcSectionsList");
  if(!list) return;
  const st = normalizeVcState(state.videoConcat);
  state.videoConcat = st;
  const count = st.sectionCount - 1;
  const hasFinalEnd = !!vcFinalEndImage;
  const isManual = state.promptMode === "manual";

  list.innerHTML = "";
  for(let idx = 0; idx < count; idx++){
    const secNum = idx + 2;
    const prevNum = secNum - 1;
    const item = st.sections[idx] || normalizeVcSectionItem(null);
    const isLast = (idx === count - 1);

    const card = document.createElement("div");
    card.className = "vc-card";
    card.dataset.secIdx = String(idx);

    const head = document.createElement("div");
    head.className = "vc-card-head";

    const title = document.createElement("span");
    title.className = "vc-card-title";
    title.textContent = `Sección ${secNum}`;
    head.appendChild(title);

    const pillPrev = document.createElement("span");
    pillPrev.className = "vc-pill";
    pillPrev.textContent = `← desde Sec ${prevNum}`;
    head.appendChild(pillPrev);

    if(isLast && hasFinalEnd){
      const pillFinal = document.createElement("span");
      pillFinal.className = "vc-pill vc-pill-final";
      pillFinal.textContent = "🏁 Final";
      pillFinal.title = "Esta última sección converge hacia Final End Image";
      head.appendChild(pillFinal);
    }

    const durWrap = document.createElement("div");
    durWrap.className = "vc-dur-wrap";
    const durInp = document.createElement("input");
    durInp.type = "text";
    durInp.className = "vc-sec-dur";
    durInp.value = item.duration || "";
    durInp.title = st.durationUnit === "frames"
      ? `Duración en frames para Sección ${secNum} (vacío = igual que Sección 1)`
      : `Duración en segundos para Sección ${secNum} (vacío = igual que Sección 1)`;
    durInp.addEventListener("input", () => {
      state.videoConcat.sections[idx].duration = durInp.value;
      updateVideoConcatHints();
      saveState();
    });
    const framesHint = document.createElement("span");
    framesHint.className = "vc-sec-frames-hint";
    durWrap.appendChild(durInp);
    durWrap.appendChild(framesHint);
    head.appendChild(durWrap);
    card.appendChild(head);

    if(!isManual){
      const ta = document.createElement("textarea");
      ta.className = "vc-sec-prompt vc-sec-idea";
      ta.placeholder = `Idea de la Sección ${secNum} continuando desde Sección ${prevNum} (en español o inglés; Ollama la adapta a ambos modelos)...`;
      ta.value = item.prompt || "";
      ta.addEventListener("input", () => {
        state.videoConcat.sections[idx].prompt = ta.value;
        saveState();
      });
      card.appendChild(ta);

      // System prompt de esta sección (sin los de texto a vídeo: una continuación siempre parte de una imagen).
      const spRow = document.createElement("div");
      spRow.className = "vc-sec-sp";
      for(const m of ["ltx", "h3"]){
        const sel = document.createElement("select");
        sel.className = "vc-sec-sp-select";
        sel.dataset.model = m;
        sel.title = `System prompt de ${MODEL_LABEL[m]} para la Sección ${secNum}`;
        sel.add(new Option(`${MODEL_LABEL[m]}: igual que Sec 1`, ""));
        for(const [k, v] of Object.entries(spAll(m))) if(k !== "graph") sel.add(new Option(`${MODEL_LABEL[m]}: ${v.name}`, k));
        sel.value = spAll(m)[item.sp[m]] ? item.sp[m] : "";
        sel.addEventListener("change", () => {
          const sec = state.videoConcat.sections[idx];
          sec.sp = { ...sec.sp, [m]: sel.value };
          saveState();
        });
        spRow.appendChild(sel);
      }
      card.appendChild(spRow);
    } else {
      const lblLtx = document.createElement("div");
      lblLtx.className = "vc-sub-label";
      lblLtx.textContent = "Prompt LTX-2.5";
      const taLtx = document.createElement("textarea");
      taLtx.className = "vc-sec-prompt vc-sec-prompt-ltx";
      taLtx.placeholder = `Párrafo LTX-2.5 para Sección ${secNum} continuando desde Sección ${prevNum}...`;
      taLtx.value = item.promptLtx || "";
      taLtx.addEventListener("input", () => {
        state.videoConcat.sections[idx].promptLtx = taLtx.value;
        saveState();
      });
      card.appendChild(lblLtx);
      card.appendChild(taLtx);

      const lblH3 = document.createElement("div");
      lblH3.className = "vc-sub-label";
      lblH3.textContent = "Prompt MiniMax H3";
      const taH3 = document.createElement("textarea");
      taH3.className = "vc-sec-prompt vc-sec-prompt-h3";
      taH3.placeholder = `integrated_multimodal_description: [Shot 1] <Picture 1> continuación de Sección ${prevNum}...`;
      taH3.value = item.promptH3 || "";
      taH3.addEventListener("input", () => {
        state.videoConcat.sections[idx].promptH3 = taH3.value;
        saveState();
      });
      card.appendChild(lblH3);
      card.appendChild(taH3);
    }

    const actions = document.createElement("div");
    actions.className = "vc-sec-actions";

    const modeSel = document.createElement("select");
    modeSel.className = "vc-sec-enhance-mode";
    modeSel.title = "Cómo redactar esta sección con el modelo seleccionado en el panel Enhancer";
    const optText = document.createElement("option");
    optText.value = "text";
    optText.textContent = `📝 Continuar desde Sec ${prevNum}`;
    const optVision = document.createElement("option");
    optVision.value = "vision";
    optVision.textContent = `🖼️ + Visión (ref + Sec ${prevNum})`;
    modeSel.appendChild(optText);
    modeSel.appendChild(optVision);
    modeSel.value = item.enhanceMode === "vision" ? "vision" : "text";
    modeSel.addEventListener("change", () => {
      state.videoConcat.sections[idx].enhanceMode = modeSel.value;
      saveState();
    });

    const btnEnh = document.createElement("button");
    btnEnh.type = "button";
    btnEnh.className = "ghost btn-mini vc-btn-enhance";
    btnEnh.textContent = "✨ Mejorar";
    btnEnh.title = `Generar o mejorar la Sección ${secNum} tomando como referencia la Sección ${prevNum}`;
    btnEnh.addEventListener("click", () => enhanceVcSection(idx));

    const btnTogRef = document.createElement("button");
    btnTogRef.type = "button";
    btnTogRef.className = "ghost btn-mini vc-btn-toggle-refine";
    btnTogRef.textContent = "✏️ Editar";
    btnTogRef.title = `Abrir editor rápido de cambios para Sección ${secNum}`;

    const btnClr = document.createElement("button");
    btnClr.type = "button";
    btnClr.className = "ghost btn-mini vc-btn-clear";
    btnClr.textContent = "✕";
    btnClr.title = `Limpiar texto de la Sección ${secNum}`;
    btnClr.addEventListener("click", () => {
      card.querySelectorAll(".vc-sec-prompt").forEach(el => { el.value = ""; });
      if(!isManual){
        state.videoConcat.sections[idx].prompt = "";
      } else {
        state.videoConcat.sections[idx].promptLtx = "";
        state.videoConcat.sections[idx].promptH3 = "";
      }
      saveState();
    });

    actions.appendChild(modeSel);
    actions.appendChild(btnEnh);
    actions.appendChild(btnTogRef);
    actions.appendChild(btnClr);
    card.appendChild(actions);

    const refineBox = document.createElement("div");
    refineBox.className = "vc-sec-refine-box";
    refineBox.style.display = "none";

    const refTa = document.createElement("textarea");
    refTa.className = "enhancer-output vc-sec-refine-input";
    refTa.placeholder = `Cambios sobre Sección ${secNum} manteniendo continuidad con Sec ${prevNum} (Ctrl+Enter)...`;
    refTa.value = item.refineText || "";
    refTa.addEventListener("input", () => {
      state.videoConcat.sections[idx].refineText = refTa.value;
      saveState();
    });
    refTa.addEventListener("keydown", (e) => {
      if(e.key === "Enter" && (e.ctrlKey || e.metaKey)){
        e.preventDefault();
        refineVcSection(idx);
      }
    });

    const btnRef = document.createElement("button");
    btnRef.type = "button";
    btnRef.className = "primary btn-mini vc-btn-refine";
    btnRef.style.width = "100%";
    btnRef.style.marginTop = "4px";
    btnRef.textContent = `Aplicar cambios a Sección ${secNum}`;
    btnRef.addEventListener("click", () => refineVcSection(idx));

    btnTogRef.addEventListener("click", () => {
      const open = refineBox.style.display === "none";
      refineBox.style.display = open ? "" : "none";
      if(open) refTa.focus();
    });

    refineBox.appendChild(refTa);
    refineBox.appendChild(btnRef);
    card.appendChild(refineBox);

    list.appendChild(card);
  }
  updateVideoConcatHints();
}

function setVideoConcatUI(s){
  const st = normalizeVcState(s);
  state.videoConcat = st;
  const on = $("segVideoConcatOn"), off = $("segVideoConcatOff"), panel = $("videoConcatControls");
  if(st.enabled){
    on?.classList.add("on"); off?.classList.remove("on");
    if(panel) panel.style.display = "";
  } else {
    off?.classList.add("on"); on?.classList.remove("on");
    if(panel) panel.style.display = "none";
  }
  const countInp = $("vcSectionCount");
  if(countInp){
    if(st.sectionCount > parseInt(countInp.max || "16", 10)) countInp.max = String(st.sectionCount);
    countInp.value = String(st.sectionCount);
  }
  if($("vcSectionCountVal")) $("vcSectionCountVal").textContent = String(st.sectionCount);

  if(st.durationUnit === "frames"){
    $("segVcDurFrames")?.classList.add("on");
    $("segVcDurSec")?.classList.remove("on");
  } else {
    $("segVcDurSec")?.classList.add("on");
    $("segVcDurFrames")?.classList.remove("on");
  }

  if($("vcH3GuideFrames")) $("vcH3GuideFrames").value = String(st.h3GuideFrames);
  if($("vcLlmImage")) $("vcLlmImage").checked = !!st.llmImage;
  if($("vcLlmImageRow")) $("vcLlmImageRow").style.display = state.promptMode === "ollama" ? "" : "none";
  if($("vcTransitionFrames")){
    $("vcTransitionFrames").value = String(st.transitionFrames);
    if($("vcTransitionFramesVal")) $("vcTransitionFramesVal").textContent = String(st.transitionFrames);
  }
  if($("vcTransitionMode")) $("vcTransitionMode").value = st.transitionMode;
  if($("vcFrameMode")) $("vcFrameMode").value = st.frameMode;
  if($("vcEnableColorMatch")) $("vcEnableColorMatch").checked = !!st.enableColorMatch;
  if($("vcColorStrength")){
    $("vcColorStrength").value = String(st.colorStrength);
    if($("vcColorStrengthVal")) $("vcColorStrengthVal").textContent = st.colorStrength.toFixed(2);
  }
  if($("vcEnableTemporalBlend")) $("vcEnableTemporalBlend").checked = !!st.enableTemporalBlend;
  if($("vcTemporalStrength")){
    $("vcTemporalStrength").value = String(st.temporalStrength);
    if($("vcTemporalStrengthVal")) $("vcTemporalStrengthVal").textContent = st.temporalStrength.toFixed(2);
  }
  if($("vcEnableAudioFade")) $("vcEnableAudioFade").checked = !!st.enableAudioFade;
  if($("vcAudioCrossfadeFrames")){
    $("vcAudioCrossfadeFrames").value = String(st.audioCrossfadeFrames);
    if($("vcAudioCrossfadeFramesVal")) $("vcAudioCrossfadeFramesVal").textContent = String(st.audioCrossfadeFrames);
  }

  updateVcDimmedRows();
  updateVcGuideControl();
  renderVcSectionCards();
}

function showVcFinalEndPreview(){
  const has = !!vcFinalEndImage;
  const ph = $("vcFinalEndPlaceholder"), prev = $("vcFinalEndPreview"), img = $("vcFinalEndImg");
  if(img){
    if(has) img.src = vcFinalEndImage.dataUrl;
    else img.removeAttribute("src");
  }
  if(prev) prev.style.display = has ? "" : "none";
  if(ph) ph.style.display = has ? "none" : "";
  renderVcSectionCards();
}

function handleVcFinalEndFile(file, opts = {}){
  if(!file || !/^image\//.test(file.type || "image/png")){ log("⚠️ Solo se admiten imágenes como Final End Image.", "l-warn"); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      vcFinalEndImage = { file, dataUrl: reader.result, w: img.naturalWidth, h: img.naturalHeight, uploaded: null };
      showVcFinalEndPreview();
      if(!opts.restored){
        storeInputImage(file, "vcFinalEndImage");
        log(`Imagen final (Final End Image) cargada: ${file.name || "imagen"}`, "l-ok");
      }
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

async function loadVcFinalEndFromComfy(media){
  try {
    const r = await fetch(mediaViewUrl(media));
    if(!r.ok) throw new Error("HTTP " + r.status);
    const blob = await r.blob();
    const file = new File([blob], media.filename || "vc_final_end.png", { type: blob.type || "image/png" });
    handleVcFinalEndFile(file, { restored: true });
    storeInputImage(file, "vcFinalEndImage");
  } catch(e){
    console.warn("No se pudo recuperar Final End Image:", e);
    clearVcFinalEndImage(true);
  }
}

function clearVcFinalEndImage(silent = false){
  vcFinalEndImage = null;
  storeInputImage(null, "vcFinalEndImage");
  if($("vcFinalEndFileInput")) $("vcFinalEndFileInput").value = "";
  showVcFinalEndPreview();
  if(!silent) log("Imagen final (Final End Image) eliminada.", "l-info");
}

function getVcPreviousField(idx, field){
  const sec1 = field === "promptLtx" ? state.promptLtx : (field === "promptH3" ? state.promptH3 : ($("prompt")?.value || state.idea || ""));
  if(idx === 0) return (sec1 || "").trim();
  for(let k = idx - 1; k >= 0; k--){
    const v = (state.videoConcat.sections[k]?.[field] || "").trim();
    if(v) return v;
  }
  return (sec1 || "").trim();
}

async function enhanceVcSection(idx){
  if($("enhancerChainMode")?.value === "off"){
    log("⚠️ Cadena de mejora desactivada en el panel Enhancer. Activa 'Ollama' para usarla.", "l-warn");
    return false;
  }
  const model = $("enhancerModel")?.value;
  if(!model){ log("⚠️ Selecciona un modelo de LLM (Ollama / llama.cpp) en el panel Enhancer.", "l-err"); return false; }

  const card = $("vcSectionsList")?.querySelector(`.vc-card[data-sec-idx="${idx}"]`);
  const btn = card?.querySelector(".vc-btn-enhance");
  const secNum = idx + 2;
  const prevNum = secNum - 1;
  const isManual = state.promptMode === "manual";
  const enhanceMode = state.videoConcat.sections[idx]?.enhanceMode || "text";
  const isLast = (idx === state.videoConcat.sectionCount - 2);
  const hasFinalEnd = isLast && !!vcFinalEndImage;

  const imgs = [];
  const imgNotes = [];
  if(enhanceMode === "vision"){
    try {
      if(inputImage?.file){
        imgs.push(await resizeFileToBase64(inputImage.file, getEnhancerVisionSize()));
        imgNotes.push(`- Attached Image ${imgs.length}: Initial visual reference from Section 1.`);
      }
      if(hasFinalEnd && vcFinalEndImage?.file){
        imgs.push(await resizeFileToBase64(vcFinalEndImage.file, getEnhancerVisionSize()));
        imgNotes.push(`- Attached Image ${imgs.length}: TARGET FINAL END IMAGE (closing frame that Section ${secNum} must converge into).`);
      }
    } catch(e){
      log(`⚠️ No se pudo preparar la imagen para visión en Sección ${secNum}: ${e.message}`, "l-warn");
    }
  }

  const runPrompt = async (field, systemPrompt, ta, label) => {
    const prevVal = getVcPreviousField(idx, field);
    const sec1Val = getVcPreviousField(0, field);
    const curVal = (ta ? ta.value : state.videoConcat.sections[idx]?.[field] || "").trim();
    if(!prevVal && !curVal){
      log(`⚠️ Escribe primero la Sección 1 o un borrador${label ? " (" + label + ")" : ""} en Sección ${secNum}.`, "l-warn");
      return false;
    }
    let userPrompt = "";
    if(idx > 0 && sec1Val && sec1Val !== prevVal){
      userPrompt += `ORIGINAL OPENING SECTION (Section 1 — style & identity baseline):\n${sec1Val}\n\n`;
    }
    userPrompt += `PREVIOUS SECTION (Section ${prevNum} — already occurred):\n${prevVal || "(Continue from reference image)"}\n\n`;
    userPrompt += `CURRENT SECTION TO WRITE: Section ${secNum} of ${state.videoConcat.sectionCount}\n`;
    userPrompt += `USER DIRECTION / DRAFT FOR SECTION ${secNum}:\n${curVal || "Continue the action and camera motion smoothly into the next beat without restarting."}`;
    if(imgs.length){
      userPrompt = `VISUAL REFERENCES:\n${imgNotes.join("\n")}\n\n${userPrompt}`;
    } else if(hasFinalEnd){
      userPrompt += `\n\nNOTE: This is the final section and has a Target Final End Image at frame -1; converge smoothly toward it.`;
    }
    const before = ta ? ta.value : (state.videoConcat.sections[idx]?.[field] || "");
    const { text, elapsedMs } = await streamOllamaGenerate({
      model,
      system: systemPrompt,
      prompt: userPrompt,
      options: { num_ctx: 8192, temperature: 0.45 },
      ...(imgs.length ? { images: imgs } : {}),
    }, ta || null);
    if(!text || !text.trim()){
      if(ta) ta.value = before;
      log(`Respuesta vacía del LLM en Sección ${secNum}${label ? " (" + label + ")" : ""}.`, "l-err");
      return false;
    }
    const cleaned = enhancerOutputText(text);
    if(ta) ta.value = cleaned;
    state.videoConcat.sections[idx][field] = cleaned;
    saveState();
    log(`✅ Sección ${secNum}${label ? " · " + label : ""} mejorada en ${fmtMs(elapsedMs)}.`, "l-ok");
    return true;
  };

  const btnOrig = btn ? btn.textContent : "✨ Mejorar";
  if(btn){ btn.disabled = true; btn.textContent = "Mejorando..."; }
  try {
    if(!isManual){
      return await runPrompt("prompt", VC_ENHANCE_IDEA_SYSTEM, card?.querySelector(".vc-sec-idea"), "");
    }
    const okLtx = await runPrompt("promptLtx", VC_ENHANCE_LTX_SYSTEM, card?.querySelector(".vc-sec-prompt-ltx"), "LTX-2.5");
    if(!okLtx) return false;
    return await runPrompt("promptH3", VC_ENHANCE_H3_SYSTEM, card?.querySelector(".vc-sec-prompt-h3"), "MiniMax H3");
  } catch(e){
    log(`❌ Error al mejorar Sección ${secNum}: ${e.message}`, "l-err");
    return false;
  } finally {
    if(btn){ btn.disabled = false; btn.textContent = btnOrig; }
  }
}

async function enhanceAllVcSections(){
  const btn = $("btnVcEnhanceAll");
  const count = Math.max(0, state.videoConcat.sectionCount - 1);
  if(count === 0) return;
  const orig = btn ? btn.textContent : "";
  if(btn) btn.disabled = true;
  try {
    for(let idx = 0; idx < count; idx++){
      if(btn) btn.textContent = `Mejorando ${idx + 2}/${state.videoConcat.sectionCount}...`;
      const ok = await enhanceVcSection(idx);
      if(!ok) break;
    }
  } finally {
    if(btn){ btn.disabled = false; btn.textContent = orig; }
  }
}

async function refineVcSection(idx){
  const model = $("enhancerModel")?.value;
  if(!model){ log("⚠️ Selecciona un modelo de LLM (Ollama / llama.cpp) en el panel Enhancer.", "l-err"); return; }

  const card = $("vcSectionsList")?.querySelector(`.vc-card[data-sec-idx="${idx}"]`);
  const refTa = card?.querySelector(".vc-sec-refine-input");
  const btn = card?.querySelector(".vc-btn-refine");
  const secNum = idx + 2;
  const prevNum = secNum - 1;
  const isManual = state.promptMode === "manual";
  const changes = (refTa ? refTa.value : state.videoConcat.sections[idx]?.refineText || "").trim();
  if(!changes){ log(`⚠️ Escribe los cambios que quieres aplicar a la Sección ${secNum}.`, "l-warn"); return; }

  const btnOrig = btn ? btn.textContent : "Aplicar cambios";
  if(btn){ btn.disabled = true; btn.textContent = "Aplicando..."; }
  try {
    const applyOne = async (field, ta, sys, label) => {
      const base = (ta ? ta.value : state.videoConcat.sections[idx]?.[field] || "").trim();
      if(!base) return false;
      const prevPrompt = getVcPreviousField(idx, field);
      const userPrompt = `${label ? `TARGET FORMAT: ${label}\n\n` : ""}PREVIOUS SECTION (Section ${prevNum} — continuity context):\n${prevPrompt || "(none)"}\n\nCURRENT SECTION (Section ${secNum} — rewrite applying changes):\n${base}\n\nREQUESTED CHANGES:\n${changes}`;
      const { text, elapsedMs } = await streamOllamaGenerate({
        model,
        system: sys,
        prompt: userPrompt,
        options: { num_ctx: 8192, temperature: 0.4 },
      }, ta || null);
      if(!text || !text.trim()){
        if(ta) ta.value = base;
        return false;
      }
      const cleaned = enhancerOutputText(text);
      if(ta) ta.value = cleaned;
      state.videoConcat.sections[idx][field] = cleaned;
      saveState();
      log(`✏️ Cambios aplicados a Sección ${secNum}${label ? " · " + label : ""} en ${fmtMs(elapsedMs)}.`, "l-ok");
      return true;
    };

    if(!isManual){
      const ta = card?.querySelector(".vc-sec-idea");
      if(!(ta?.value || "").trim()){ log(`⚠️ El texto de la Sección ${secNum} está vacío.`, "l-warn"); return; }
      await applyOne("prompt", ta, VC_REFINE_IDEA_SYSTEM, "");
    } else {
      await applyOne("promptLtx", card?.querySelector(".vc-sec-prompt-ltx"), VC_REFINE_MODEL_SYSTEM, "LTX-2.5 single paragraph");
      await applyOne("promptH3", card?.querySelector(".vc-sec-prompt-h3"), VC_REFINE_MODEL_SYSTEM, "MiniMax H3 <Picture 1> format");
    }
    if(refTa) refTa.select();
  } catch(e){
    log(`❌ Error al editar Sección ${secNum}: ${e.message}`, "l-err");
  } finally {
    if(btn){ btn.disabled = false; btn.textContent = btnOrig; }
  }
}

function initVideoConcatUI(){
  makeCollapsible("vcAdvancedToggle", "vcAdvancedBody");

  $("segVideoConcatOn")?.addEventListener("click", () => {
    state.videoConcat.enabled = true;
    setVideoConcatUI(state.videoConcat);
    saveState();
  });
  $("segVideoConcatOff")?.addEventListener("click", () => {
    state.videoConcat.enabled = false;
    setVideoConcatUI(state.videoConcat);
    saveState();
  });
  $("vcSectionCount")?.addEventListener("input", (e) => {
    state.videoConcat.sectionCount = Math.max(2, Math.min(VIDEOCONCAT_MAX_SECTIONS, parseInt(e.target.value, 10) || 2));
    state.videoConcat = normalizeVcState(state.videoConcat);
    renderVcSectionCards();
    saveState();
  });
  $("segVcDurSec")?.addEventListener("click", () => {
    state.videoConcat.durationUnit = "seconds";
    $("segVcDurSec")?.classList.add("on");
    $("segVcDurFrames")?.classList.remove("on");
    updateVideoConcatHints();
    saveState();
  });
  $("segVcDurFrames")?.addEventListener("click", () => {
    state.videoConcat.durationUnit = "frames";
    $("segVcDurFrames")?.classList.add("on");
    $("segVcDurSec")?.classList.remove("on");
    updateVideoConcatHints();
    saveState();
  });
  $("btnVcEnhanceAll")?.addEventListener("click", enhanceAllVcSections);
  $("btnVcImportPipe")?.addEventListener("click", () => {
    const box = $("vcImportBox");
    if(!box) return;
    const open = box.style.display === "none";
    box.style.display = open ? "" : "none";
    if(open){
      const isMan = state.promptMode === "manual";
      const cur = (state.videoConcat.sections || [])
        .slice(0, state.videoConcat.sectionCount - 1)
        .map(s => (isMan ? (s.promptLtx || s.promptH3 || s.prompt) : s.prompt))
        .filter(Boolean);
      if($("vcImportText") && cur.length) $("vcImportText").value = cur.join("|||");
      $("vcImportText")?.focus();
    }
  });
  $("btnVcImportCancel")?.addEventListener("click", () => {
    if($("vcImportBox")) $("vcImportBox").style.display = "none";
  });
  $("btnVcImportApply")?.addEventListener("click", () => {
    const prompts = parseVcPipePrompts($("vcImportText")?.value || "");
    if(prompts.length === 0){
      log("⚠️ Introduce al menos un prompt separado por |||.", "l-warn");
      return;
    }
    state.videoConcat.sectionCount = Math.min(VIDEOCONCAT_MAX_SECTIONS, prompts.length + 1);
    state.videoConcat = normalizeVcState(state.videoConcat);
    const isMan = state.promptMode === "manual";
    prompts.forEach((p, idx) => {
      if(isMan){
        state.videoConcat.sections[idx].promptLtx = p;
        state.videoConcat.sections[idx].promptH3 = p;
      } else {
        state.videoConcat.sections[idx].prompt = p;
      }
    });
    setVideoConcatUI(state.videoConcat);
    saveState();
    if($("vcImportBox")) $("vcImportBox").style.display = "none";
    log(`📋 Importadas ${prompts.length} secciones desde formato |||.`, "l-ok");
  });

  $("vcH3GuideFrames")?.addEventListener("change", (e) => {
    state.videoConcat.h3GuideFrames = snapH3GuideFrames(e.target.value);
    updateVideoConcatHints();
    saveState();
  });
  $("vcLlmImage")?.addEventListener("change", (e) => {
    state.videoConcat.llmImage = e.target.checked;
    saveState();
  });
  $("vcTransitionFrames")?.addEventListener("input", (e) => {
    const val = parseInt(e.target.value, 10) || 12;
    state.videoConcat.transitionFrames = val;
    if($("vcTransitionFramesVal")) $("vcTransitionFramesVal").textContent = String(val);
    saveState();
  });
  $("vcTransitionMode")?.addEventListener("change", (e) => {
    state.videoConcat.transitionMode = e.target.value;
    saveState();
  });
  $("vcFrameMode")?.addEventListener("change", (e) => {
    state.videoConcat.frameMode = e.target.value;
    updateVideoConcatHints();
    saveState();
  });
  $("vcEnableColorMatch")?.addEventListener("change", (e) => {
    state.videoConcat.enableColorMatch = e.target.checked;
    updateVcDimmedRows();
    saveState();
  });
  $("vcColorStrength")?.addEventListener("input", (e) => {
    const val = parseFloat(e.target.value);
    state.videoConcat.colorStrength = isFinite(val) ? val : 0.5;
    if($("vcColorStrengthVal")) $("vcColorStrengthVal").textContent = state.videoConcat.colorStrength.toFixed(2);
    saveState();
  });
  $("vcEnableTemporalBlend")?.addEventListener("change", (e) => {
    state.videoConcat.enableTemporalBlend = e.target.checked;
    updateVcDimmedRows();
    saveState();
  });
  $("vcTemporalStrength")?.addEventListener("input", (e) => {
    const val = parseFloat(e.target.value);
    state.videoConcat.temporalStrength = isFinite(val) ? val : 0.5;
    if($("vcTemporalStrengthVal")) $("vcTemporalStrengthVal").textContent = state.videoConcat.temporalStrength.toFixed(2);
    saveState();
  });
  $("vcEnableAudioFade")?.addEventListener("change", (e) => {
    state.videoConcat.enableAudioFade = e.target.checked;
    updateVcDimmedRows();
    saveState();
  });
  $("vcAudioCrossfadeFrames")?.addEventListener("input", (e) => {
    const val = parseInt(e.target.value, 10) || 8;
    state.videoConcat.audioCrossfadeFrames = val;
    if($("vcAudioCrossfadeFramesVal")) $("vcAudioCrossfadeFramesVal").textContent = String(val);
    saveState();
  });

  const dz = $("vcFinalEndDropzone"), fileInp = $("vcFinalEndFileInput"), clr = $("vcFinalEndClear");
  dz?.addEventListener("click", (e) => {
    if(e.target === clr) return;
    fileInp?.click();
  });
  fileInp?.addEventListener("change", (e) => {
    if(e.target.files && e.target.files[0]) handleVcFinalEndFile(e.target.files[0]);
    e.target.value = "";
  });
  clr?.addEventListener("click", (e) => {
    e.stopPropagation();
    clearVcFinalEndImage();
  });
  if(dz){
    ["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.add("drag"); }));
    ["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.remove("drag"); }));
    dz.addEventListener("drop", (e) => {
      if(e.dataTransfer?.files?.[0]) handleVcFinalEndFile(e.dataTransfer.files[0]);
    });
    enableInterUIDrop(dz, (file) => handleVcFinalEndFile(file));
  }
}

// --- EVOLVE / TRANSMUTAR PROMPT ---
// generateEvolved() está en common.js. Los tokens <Picture N> y [Shot N] de H3 no se transmutan.
const EVOLVE_FIELDS = { idea: ["prompt", ""], promptLtx: ["promptLtx", "LTX-2.5: "], promptH3: ["promptH3", "H3: "] };
const evolveParams = () => ({ mode: $("evolveMode").value, strength: parseInt($("evolveStrength").value, 10) });
function evolveText(text, evolve){
  return text.split(/(<[^>]*>|\[[^\]]*\])/)
    .map((part, i) => i % 2 ? part : part.replace(/\S(?:[\s\S]*\S)?/, m => generateEvolved(m, evolve.mode, evolve.strength, 1)[0]))
    .join("");
}
function evolvedPrompts(src, evolve){
  const keys = src.promptMode === "manual" ? ["promptLtx", "promptH3"] : ["idea"];
  return Object.fromEntries(keys.filter(k => src[k].trim()).map(k => [k, evolveText(src[k], evolve)]));
}
let evolveVariants = [];
makeCollapsible("evolveToggle", "evolveBody");
$("evolveStrength").addEventListener("input", e => { $("evolveStrengthVal").textContent = e.target.value + "%"; });
$("evolveAuto").addEventListener("change", e => { state.evolveAuto = e.target.checked; saveState(); });
$("btnEvolve").addEventListener("click", () => {
  const src = { promptMode: state.promptMode, idea: $("prompt").value, promptLtx: state.promptLtx, promptH3: state.promptH3 };
  const evolve = evolveParams(), count = parseInt($("evolveCount").value, 10) || 4;
  evolveVariants = Array.from({ length: count }, () => evolvedPrompts(src, evolve));
  if(!Object.keys(evolveVariants[0]).length){
    evolveVariants = [];
    log(state.promptMode === "manual" ? "⚠️ Escribe los prompts de cada modelo primero." : "⚠️ Escribe la idea en el panel Prompt primero.", "l-err");
    return;
  }
  $("evolveOutput").value = evolveVariants.map((v, i) => `--- Variant ${i + 1} ---\n` + Object.entries(v).map(([k, t]) => EVOLVE_FIELDS[k][1] + t).join("\n\n")).join("\n\n");
  log(`🧬 ${count} variantes generadas (${evolve.mode}, ${evolve.strength}%)`, "l-ok");
});
$("btnEvolveUse").addEventListener("click", () => {
  if(!evolveVariants.length){ log("⚠️ Genera variantes primero", "l-err"); return; }
  for(const [k, t] of Object.entries(evolveVariants[0])){
    const el = $(EVOLVE_FIELDS[k][0]);
    el.value = t;
    el.dispatchEvent(new Event("input"));
  }
  log("✏️ Prompt actualizado con la variante #1", "l-ok");
});

// --- CALLBACKS PARA common.js ---
CONFIG.findMedia = function(out){
  for(const k of ["videos", "gifs", "images"]) if(out && out[k]?.length) return out[k][out[k].length - 1];
  return null;
};
CONFIG.renderVariantMedia = (card, url) => `<video src="${escapeHtml(url)}" crossorigin="anonymous" controls muted preload="metadata" playsinline></video>`;
CONFIG.onSeedUpdate = function(seed){
  if(totalBatchSize <= 1){ state.seed = seed; $("seedVal").value = seed; saveState(); }
};
// Tiempos por variante. El history de ComfyUI solo trae inicio y fin del prompt, así que
// el del pase 1 se mide aquí: del primer nodo ejecutado (sin contar la cola) al guardado.
const runTimes = {};   // prompt_id -> { start, p1 }
const elapsedRun = pid => {
  const start = runTimes[pid]?.start ?? timers[pid]?.start;
  return start ? fmtMs(Date.now() - start) : "";
};
// Etapa del pipeline según el nodo en ejecución (resalta la cadena superior).
CONFIG.onNodeExecuting = function(data){
  const node = data && data.node;
  if(node && data.prompt_id in pendingSeeds && !runTimes[data.prompt_id]) runTimes[data.prompt_id] = { start: Date.now(), p1: "" };
  if(!node){ setChainStage(null); return; }
  if(!activeJob || activeJob.onDemand) return;
  const d = DIRS[activeJob.dir];
  let stage = ["48", "49", "50", "51", "52", "53", "54"].includes(node) ? "llm"
    : node === d[d.p1].SAMPLER ? "p1"
    : node === d.UPS_LOADER || node === d.UPS ? "bridge"
    : node === d[d.p2].SAMPLER ? "p2"
    : (node === N.FINAL_SAVE || /^(post|fr\d?)_/.test(node)) ? "out" : null;
  if(!stage && /^vc_s\d+_/.test(node)){
    if(/_(llm_|idea)/.test(node)) stage = "llm";
    else if(new RegExp(`_${d.p1}_(sampler|dec_)`).test(node)) stage = "p1";
    else if(/_(up|enc_|av$)/.test(node)) stage = "bridge";
    else if(new RegExp(`_${d.p2}_(sampler|dec_)`).test(node)) stage = "p2";
    else stage = "out";
  } else if(!stage && /^vc_/.test(node)){
    stage = "out";
  }
  if(stage) setChainStage(stage);
};
CONFIG.onNodeExecuted = function(data){
  if(!data || !data.output || !(data.prompt_id in pendingSeeds)) return;
  const text = data.output.text && data.output.text[0];
  if(text && data.node === NC.PREV_LTX){ $("promptLtx").value = text; state.promptLtx = text; saveState(); log("📝 Prompt LTX-2.5 generado.", "l-ok"); }
  if(text && data.node === NC.PREV_H3){ $("promptH3").value = text; state.promptH3 = text; saveState(); log("📝 Prompt MiniMax H3 generado.", "l-ok"); }
  if(data.node === N.FIRST_SAVE || data.node === N.FINAL_SAVE){
    const media = CONFIG.findMedia(data.output);
    if(!media) return;
    const isP1 = data.node === N.FIRST_SAVE, t = elapsedRun(data.prompt_id);
    if(isP1 && runTimes[data.prompt_id]) runTimes[data.prompt_id].p1 = t;
    showResult(media, data.prompt_id, isP1 ? "pase 1" : "final", t);
  }
};
CONFIG.displayResult = async function(entry, realSeed, tTotal, promptId, timings){
  const out1 = entry.outputs[N.FIRST_SAVE], out2 = entry.outputs[N.FINAL_SAVE];
  const m1 = out1 ? CONFIG.findMedia(out1) : null, m2 = out2 ? CONFIG.findMedia(out2) : null;
  if(!m1 && !m2) return { foundOutput: false };
  if(runTimes[promptId]?.retried) tTotal = elapsedRun(promptId) || tTotal;  // incluye el intento fallido
  if(m1) showResult(m1, promptId, "pase 1", m2 ? (runTimes[promptId]?.p1 || timings?.t1) : tTotal);
  if(m2) showResult(m2, promptId, "final", tTotal);
  delete runTimes[promptId];
  const el = $("time1");
  if(el){ el.textContent = `⏱ ${tTotal || "—"}`; el.classList.remove("live"); }
  delete promptVariantMap[promptId];
  return false;
};
CONFIG.onProgress = function(value, max){
  const pct = Math.round((value / max) * 100);
  $("previewStepText1").textContent = `Paso ${value}/${max} · ${pct}%`;
  $("previewStep1").style.display = "inline-flex";
  $("previewWrap1").style.display = "block";
  $("empty1").style.display = "none";
};
CONFIG.onPreview = function(url){
  const isVideo = typeof url === "string" && /^data:video\//.test(url);
  const target = isVideo ? $("previewVideo1") : $("previewImg1");
  const other = isVideo ? $("previewImg1") : $("previewVideo1");
  target.src = url; target.style.display = "block"; other.style.display = "none";
  $("previewWrap1").style.display = "block";
  $("empty1").style.display = "none";
  $("video1").style.display = "none";
};
CONFIG.onClearPreview = function(){
  const p = $("previewImg1"), pv = $("previewVideo1");
  p.style.display = "none"; p.removeAttribute("src");
  pv.pause(); pv.style.display = "none"; pv.removeAttribute("src");
  $("previewWrap1").style.display = "none"; $("previewStep1").style.display = "none";
  setChainStage(null);
  if(!currentMedia[1]) $("empty1").style.display = "";
};
CONFIG.onPromptError = function(pid){ delete promptVariantMap[pid]; delete runTimes[pid]; };
CONFIG.startNextVariant = async function(index){ if(activeJob) await runSingleGeneration(index); };
CONFIG.onBatchComplete = function(){ finishCurrentJob(); };
CONFIG.onStopCurrent = function(pid){ delete pendingSeeds[pid]; delete promptVariantMap[pid]; delete runTimes[pid]; };
CONFIG.onStopAll = function(){
  if(currentPromptId) handledPrompts.add(currentPromptId);
  currentPromptId = null;
  jobQueue = []; activeJob = null;
  currentBatchIndex = 0; totalBatchSize = 1;
  updateQueueUI(); enableStopButtons(false);
};
CONFIG.variantMeta = function(seed, timeText, job){
  if(!job || job.onDemand) return null;
  const rows = [
    ["Dirección", job.dir === "ltx_h3" ? "LTX → H3" : "H3 → LTX"],
    ["Base", `${job.width}×${job.height} · ${job.frames}f`],
    ["LTX UNet", (job.models.ltx.unet || "").split("/").pop()],
    ["H3 UNet", (job.models.h3.unet || "").split("/").pop()],
    ["Sparse H3", job.sampling.h3[roleOf(job.dir, "h3")].sparse.mode],
    ["Seed", String(seed ?? "—")],
  ];
  if(timeText) rows.push(["Tiempo", timeText]);
  if(job.image) rows.push(["I2V", job.image]);
  if(job.videoConcat?.enabled) rows.push(["Video Concat", `${job.videoConcat.sectionCount} secciones`]);
  if(job.faceRefine.enabled && !job.pass1Only) rows.push(["Refinado", `${refineLabel(job.faceRefine)} · denoise ${job.faceRefine.denoise}`]);
  if(job.audio.mode !== "none") rows.push(["Audio", job.audio.mode === "lock" ? "bloqueo" : "pista final"]);
  const loras = [...job.models.ltx.loras, ...job.models.h3.loras].filter(l => l.on && l.lora).map(l => `${l.lora.split("/").pop()} (${l.strength})`);
  return { title: "Parámetros LTXH3", rows, loras };
};

// --- RESULTADOS: REPRODUCTOR Y GALERÍA ---
function showResult(media, promptId, stage, timeText){
  const key = `${media.subfolder || ""}/${media.filename}`;
  const varIndex = promptVariantMap[promptId] ?? variantCounter;
  if(timeText) saveVideoTiming(media.filename, timeText);
  if(displayedFiles.has(key)){ if(timeText) updateVariantTime(media, timeText); return; }
  displayedFiles.add(key);
  const seed = pendingSeeds[promptId] ?? null;
  showVideo(media, { badge: activeJob?.onDemand ? stage : `Var ${varIndex} · ${stage}`, stage });
  addToVariantGallery(media, seed, timeText || "", varIndex, stage, activeJob);
  log(`✅ Vídeo ${stage} listo: ${media.filename}`, "l-ok");
}

function showVideo(media, options = {}){
  const v = $("video1");
  v.src = `${mediaViewUrl(media)}#t=0.1`;
  v.style.display = "block";
  $("empty1").style.display = "none";
  $("previewWrap1").style.display = "none";
  if(options.autoplay !== false) v.play().catch(() => {});
  currentMedia[1] = { filename: media.filename, subfolder: media.subfolder || "", type: media.type || "output" };
  $("badge1").textContent = options.badge || "";
  $("vidStage").textContent = options.stage || "final";
  for(const id of ["btnDownload1", "btnSaveFrame1", "btnFaceRefine1", "btnInterpolate1", "btnRtxUpscale1"]) $(id).style.display = "inline-flex";
  $("btnLoadMeta1").disabled = false;
  $("res1").textContent = "";
  v.addEventListener("loadedmetadata", () => {
    if(v.videoWidth) $("res1").textContent = `${v.videoWidth}×${v.videoHeight} · ${getFriendlyRatio(v.videoWidth, v.videoHeight)}`;
  }, { once: true });
}

// La tarjeta se crea al guardarse el vídeo; al terminar el prompt se ajusta al tiempo exacto.
function updateVariantTime(media, timeText){
  const card = [...$("variantGrid").querySelectorAll(".variant-card")]
    .find(c => c.dataset.filename === media.filename && c.dataset.subfolder === (media.subfolder || ""));
  if(!card) return;
  card.querySelector(".variant-time").textContent = `⏱ ${timeText}`;
  if(card.dataset.meta){
    const meta = JSON.parse(card.dataset.meta), row = meta.rows.find(r => r[0] === "Tiempo");
    if(row) row[1] = timeText; else meta.rows.push(["Tiempo", timeText]);
    card.dataset.meta = JSON.stringify(meta);
  }
}
function addToVariantGallery(media, seed, timeText, varIndex, stage, job){
  const box = $("variantGalleryBox"), grid = $("variantGrid");
  box.style.display = "block";
  const card = buildVariantCard(grid, box, media, seed, timeText, varIndex, null, stage, CONFIG.variantMeta(seed, timeText, job));
  card.querySelector(".variant-time").title = stage === "pase 1" ? "Tiempo hasta tener el pase 1" : "Tiempo total de generación";
  if(seed != null){
    const seedSpan = card.querySelector(".variant-seed-display");
    seedSpan.addEventListener("click", (e) => { e.stopPropagation(); copySeedToClipboard(seedSpan, seed); });
  }
  const updateCount = () => {
    const n = grid.querySelectorAll(".variant-card").length;
    $("variantCount").textContent = `(${n})`;
    if(!n) box.style.display = "none";
  };
  const delBtn = card.querySelector(".variant-del-btn");
  delBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    deleteMediaFile(card, delBtn, media, grid, box, "Vídeo", updateCount, updateCount);
  });
  card.addEventListener("click", (e) => {
    if(e.target.closest("video") || e.target.closest("button") || e.target.closest(".variant-seed-display")) return;
    showVideo(media, { badge: `Var ${varIndex} · ${stage}`, stage });
  });
  updateCount();
}

// --- BOTONES DEL REPRODUCTOR ---
const currentViewUrl = () => currentMedia[1] ? mediaViewUrl(currentMedia[1]) : null;
$("btnLoadMeta1").addEventListener("click", async () => {
  const url = currentViewUrl();
  if(!url) return;
  const btn = $("btnLoadMeta1");
  btn.disabled = true;
  try {
    const wf = await extractWorkflowFromMP4(url);
    if(!wf){ log("ℹ️ Este vídeo no contiene metadatos de workflow.", "l-info"); return; }
    if(await applyWorkflow(wf)) log(`📋 Parámetros restaurados desde ${currentMedia[1].filename}`, "l-ok");
  } catch(e){ log("❌ Error leyendo metadatos: " + e.message, "l-err"); }
  finally { btn.disabled = false; }
});
$("btnDownload1").addEventListener("click", async () => {
  const url = currentViewUrl();
  if(!url) return;
  try {
    const r = await fetch(url);
    if(!r.ok) throw new Error("HTTP " + r.status);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await r.blob());
    a.download = currentMedia[1].filename;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(a.href);
  } catch(e){ log("❌ Error descargando: " + e.message, "l-err"); }
});
$("btnSaveFrame1").addEventListener("click", () => {
  const v = $("video1");
  if(!v.videoWidth){ log("⚠️ El vídeo aún no está cargado.", "l-warn"); return; }
  const c = document.createElement("canvas");
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext("2d").drawImage(v, 0, 0);
  c.toBlob(blob => {
    if(!blob){ log("❌ No se pudo capturar el frame.", "l-err"); return; }
    handleImageFile(new File([blob], `frame_${Math.round(v.currentTime * FPS)}.png`, { type: "image/png" }));
    log(`📸 Frame ${v.currentTime.toFixed(2)} s como imagen de inicio.`, "l-ok");
  }, "image/png");
});

// --- HISTORIAL ---
let _historyObserver = null;
makeCollapsible("videoHistoryToggle", "videoHistoryBody", () => loadVideoHistory());
$("btnRefreshVideoHistory").addEventListener("click", (e) => { e.stopPropagation(); loadVideoHistory(); });
async function loadVideoHistory(){
  const status = $("videoHistoryStatus"), grid = $("videoHistoryGrid");
  status.textContent = "Cargando...";
  grid.innerHTML = "";
  if(_historyObserver){ _historyObserver.disconnect(); _historyObserver = null; }
  syncHistoryTimings();
  try {
    const r = await fetch("/api/ltxh3_list");
    if(!r.ok) throw new Error("HTTP " + r.status);
    const items = (await r.json()).items || [];
    if(!items.length){ status.textContent = "No hay vídeos LTXH3 en el historial."; return; }
    let visible = Math.min(30, items.length);
    const setupLazy = () => {
      if(_historyObserver) _historyObserver.disconnect();
      if(typeof IntersectionObserver === "undefined") return;
      _historyObserver = new IntersectionObserver((entries, obs) => {
        for(const ent of entries){
          if(!ent.isIntersecting) continue;
          const v = ent.target;
          if(v.preload === "none") v.preload = "metadata";
          obs.unobserve(v);
        }
      }, { rootMargin: "200px" });
      grid.querySelectorAll('video[data-lazy-video="true"]').forEach(v => _historyObserver.observe(v));
    };
    const render = () => {
      grid.innerHTML = "";
      for(const item of items.slice(0, visible)){
        const card = document.createElement("div");
        card.className = "variant-card";
        card.dataset.filename = item.filename; card.dataset.subfolder = item.subfolder; card.dataset.type = item.type;
        const date = new Date(item.mtime * 1000).toLocaleString("es-ES", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
        const timing = getVideoTiming(item.filename);
        card.innerHTML = `<video src="${mediaViewUrl(item, { anchor: "#t=0.001" })}" crossorigin="anonymous" controls muted preload="none" data-lazy-video="true" playsinline></video>
          <div class="variant-info"><span style="font-size:10px;color:var(--muted-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;" title="${escapeHtml(item.filename)}">${escapeHtml(item.filename)}</span>
          <span class="variant-icons"><button class="variant-meta-btn" data-action="workflow" title="Restaurar parámetros">📋</button><button class="variant-del-btn" data-action="delete" title="Eliminar">×</button></span></div>
          <div style="padding:2px 8px 6px;font-size:9px;color:var(--muted-2);font-family:var(--mono);">${date}${timing ? " · ⏱ " + escapeHtml(timing) : ""}</div>`;
        makeCardDraggable(card);
        card.addEventListener("click", (e) => {
          if(e.target.closest("video") || e.target.closest("button")) return;
          showVideo(item, { badge: item.filename.replace(/\.[^.]+$/, ""), autoplay: false, stage: "historial" });
        });
        card.querySelector('[data-action="workflow"]').addEventListener("click", async (e) => {
          e.stopPropagation();
          try {
            const wf = await extractWorkflowFromMP4(mediaViewUrl(item));
            if(wf && await applyWorkflow(wf)) log(`📋 Parámetros restaurados desde ${item.filename}`, "l-ok");
            else if(!wf) log(`ℹ️ ${item.filename} no contiene metadatos.`, "l-warn");
          } catch(err){ log("❌ Error leyendo workflow: " + err.message, "l-err"); }
        });
        const del = card.querySelector('[data-action="delete"]');
        del.addEventListener("click", (e) => {
          e.stopPropagation();
          const upd = (g) => { const n = g.querySelectorAll(".variant-card").length; status.textContent = n ? `${n} vídeos.` : "No hay vídeos LTXH3 en el historial."; };
          deleteMediaFile(card, del, item, grid, null, "Vídeo", upd, upd);
        });
        grid.appendChild(card);
      }
      if(visible < items.length){
        const more = document.createElement("button");
        more.className = "ghost"; more.style.cssText = "grid-column:1/-1;justify-self:center;margin:6px 0;";
        more.textContent = `Cargar más (${items.length - visible} restantes)`;
        more.addEventListener("click", (e) => { e.stopPropagation(); visible = Math.min(visible + 30, items.length); render(); });
        grid.appendChild(more);
      }
      status.textContent = `${items.length} vídeos (${Math.min(visible, items.length)} mostrados).`;
      setupLazy();
    };
    render();
  } catch(err){ status.textContent = "Error: " + err.message; }
}

// --- ARRANQUE ---
initVideoConcatUI();
$("prompt").value = state.idea || "";
renderAll();
if(startupModelMigrations.length){
  startupModelMigrations.forEach(msg => log(`ℹ️ Modelo guardado ya no existe en disco; sustituido por: ${msg}`, "l-info"));
  saveState();
}
restoreInputImage();
loadSamplerLists();
loadLlmModels().then(() => saveState());
setInterval(() => { if(!document.hidden) updateQueueUI(); }, 3000);
