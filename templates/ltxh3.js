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
    UPS_LOADER: "26", UPS: "27", P1_DEC_V: "19", P1_DEC_A: "20", DEC_V: "38", CREATE: "40", SAVE: "41",
  },
  h3_ltx: {
    graph: BASE_GRAPH_H3_LTX,
    p1: "h3", p2: "ltx",
    h3:  { UNET: "1", LORAS: ["2"], LORA_SINK: ["3", "model"], SHIFT: "3", SPARSE: "4", SPARSE_SINK: ["9", "model"],
           CLIP: "5", VAE_V: "6", VAE_A: "7", COND: "8", GUIDER: "9", SAMPLER_SEL: "10", SIGMAS: "11", NOISE: "12", SAMPLER: "13" },
    ltx: { UNET: "23", LORAS: ["24", "25"], LORA_SINK: ["30", "model"], CLIP: "26", VAE_V: "16", VAE_A: "17",
           POS: "27", NEG: "28", GUIDER: "30", SAMPLER_SEL: "31", SIGMAS: "32", NOISE: "33", SAMPLER: "34",
           IMG_LATENT: ["22", "video_latent"] },
    UPS_LOADER: "19", UPS: "20", P1_DEC_V: "14", P1_DEC_A: "15", DEC_V: "36", CREATE: "38", SAVE: "39",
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
    postfx: { enabled: false, lut: { enabled: true, name: "", strength: 0.8 }, vignette: { enabled: false, intensity: 0.25 }, grain: { enabled: false, power: 0.15 } },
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
let state = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(STATE_KEY) || "null");
    const st = mergeState(defaultState(), saved);
    // Migrar LoRA Turbo H3 v1.0 (ausente) si existe v1.2 en el disco.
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
  },
};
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
  saveSpStore(); renderSp(model); saveState();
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
    o.value = n; o.textContent = n.split("/").pop(); o.title = n;
    if(value && !list.includes(value) && n === value) o.textContent += " (no encontrado)";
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
        if(isH3BuiltinTurbo(e.target.value)){
          let disabledTurbo = false;
          for(const l of state.models.h3.loras){
            if(l.on && isH3TurboLora(l.lora)){ l.on = false; disabledTurbo = true; }
          }
          if(disabledTurbo){
            renderLoraList("h3");
            log("ℹ️ Checkpoint H3 con Turbo integrado: LoRA Turbo desactivada para evitar doble destilación.", "l-info");
          }
        }
        applyFastH3Rule();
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
  saveState();
}
$("segPromptOllama").addEventListener("click", () => setPromptMode("ollama"));
$("segPromptManual").addEventListener("click", () => setPromptMode("manual"));
for(const [id, key] of [["promptLtx", "promptLtx"], ["promptH3", "promptH3"], ["negLtx", "negLtx"]]){
  $(id).addEventListener("input", () => { state[key] = $(id).value; saveState(); });
}
$("prompt").addEventListener("input", saveState);
function updateLlmKeepAliveHint(){
  const isCpp = ($("llmModel").value || "").startsWith("llamacpp:");
  const el = $("llmKeepAliveHint");
  el.style.display = isCpp ? "block" : "none";
  el.textContent = isCpp ? "ℹ️ llama.cpp ignora keep_alive y mantiene el modelo en VRAM/RAM hasta detener el servidor." : "";
}
$("llmModel").addEventListener("change", () => { state.llm.model = $("llmModel").value; updateLlmKeepAliveHint(); saveState(); });
$("llmUrl").addEventListener("change", () => { state.llm.url = $("llmUrl").value.trim(); saveState(); });
$("llmTemp").addEventListener("input", () => { state.llm.temp = parseFloat($("llmTemp").value); $("llmTempVal").textContent = state.llm.temp.toFixed(2); saveState(); });
$("llmCtx").addEventListener("change", () => { state.llm.ctx = parseInt($("llmCtx").value, 10) || 8192; saveState(); });
$("llmKeepAlive").addEventListener("change", () => { state.llm.keepAlive = parseInt($("llmKeepAlive").value, 10) || 0; saveState(); });

// Modelos de Ollama y llama.cpp vistos a través del proxy de serve.py.
async function loadLlmModels(){
  const sel = $("llmModel");
  const get = async (url, pick) => {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(3500) }); return r.ok ? pick(await r.json()) : []; }
    catch(_){ return []; }
  };
  const [cpp, oll] = await Promise.all([
    get("/llamacpp/v1/models", d => (d.data || []).map(m => m.id || m.name)),
    get("/api/tags", d => (d.models || []).map(m => m.name)),
  ]);
  sel.innerHTML = '<option value="">-- Seleccionar modelo --</option>';
  for(const [label, prefix, names] of [["llama.cpp", "llamacpp", cpp], ["Ollama", "ollama", oll]]){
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
  const url = llm.url || (kind === "ollama" ? LLM_OLLAMA_URL : LLM_LLAMACPP_URL);
  return { url, model: model || llm.model };
}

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
  const [from, to] = hasImage ? ["graph", "i2v"] : ["i2v", "graph"];
  const changed = ["ltx", "h3"].filter(m => state.sp[m] === from);
  changed.forEach(m => { state.sp[m] = to; renderSp(m); });
  if(changed.length){ saveState(); log(`ℹ️ System prompts en modo ${hasImage ? "I2V" : "T2V"} (${changed.map(m => MODEL_LABEL[m]).join(", ")}).`, "l-info"); }
}
$("i2vStrength").addEventListener("input", () => { state.i2v.strength = parseFloat($("i2vStrength").value); $("i2vStrengthVal").textContent = state.i2v.strength.toFixed(2); saveState(); });
$("i2vFitRes").addEventListener("change", () => { state.i2v.fitRes = $("i2vFitRes").checked; saveState(); });
$("i2vToLlm").addEventListener("change", () => { state.i2v.llmImage = $("i2vToLlm").checked; saveState(); });

// La imagen de inicio sobrevive a recargas (IndexedDB: puede pesar varios MB).
function inputImageDB(){
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("ltxh3_media", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("media");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function storeInputImage(file){
  try {
    const db = await inputImageDB();
    const tx = db.transaction("media", "readwrite");
    if(file) tx.objectStore("media").put(file, "inputImage"); else tx.objectStore("media").delete("inputImage");
  } catch(e){ console.warn("No se pudo guardar la imagen de inicio:", e); }
}
async function restoreInputImage(){
  if(new URLSearchParams(window.location.search).get("ref")) return;
  try {
    const db = await inputImageDB();
    const req = db.transaction("media").objectStore("media").get("inputImage");
    req.onsuccess = () => { if(req.result && !inputImage) handleImageFile(req.result, { restored: true }); };
  } catch(e){ console.warn("No se pudo recuperar la imagen de inicio:", e); }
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
function pruneGraph(g, outputs){
  const keep = new Set();
  const stack = outputs.filter(id => g[id]);
  while(stack.length){
    const id = stack.pop();
    if(keep.has(id)) continue;
    keep.add(id);
    for(const v of Object.values(g[id].inputs || {})){
      if(Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && g[v[0]]) stack.push(v[0]);
    }
  }
  for(const id of Object.keys(g)) if(!keep.has(id)) delete g[id];
}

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
function applyExternalAudio(g, d, job){
  const a = job.audio;
  if(a.mode === "none") return null;
  const load = slot => {
    if(!a[slot]) return null;
    g[`aud_${slot}_load`] = { class_type: "LoadAudio", inputs: { audio: a[slot].name }, _meta: { title: `Audio externo (${slot})` } };
    const start = a[slot].start || 0, videoDur = job.frames / FPS;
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

function saveNode(prefix, videoRef, title){
  return { class_type: "SaveVideo", inputs: { filename_prefix: prefix, format: "auto", "format.codec": "auto", codec: "auto", video: videoRef }, _meta: { title } };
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
  const rawSp = h3Smp.sparse;
  const vsaInvalid = rawSp.mode === "vsa" && fastH3TrainedKeep(job.models.h3.unet) == null;
  const h3Sp = vsaInvalid ? { ...rawSp, mode: "h3sparse" } : rawSp;
  if(vsaInvalid && typeof log === "function"){
    log("⚠️ El UNet H3 seleccionado no es FastH3: VSA cambiado automáticamente a H3 Sparse Advanced.", "l-warn");
  }
  const h3LoraMode = job.models.h3.loraMode || "smart";
  const quantizedLayers = h3LoraMode === "smart"
    ? ((h3Sp.mode === "h3sparse" || memOptApplies(h3Sp)) ? "merge" : "auto")
    : h3LoraMode;

  applyModels(g, L, job.models.ltx, "ltx", { attnBackend: ltxSmp.attnBackend });
  applyModels(g, H, job.models.h3, "h3", { attnBackend: h3Smp.attnBackend, quantizedLayers });
  applySparse(g, H, h3Sp);
  for(const model of ["ltx", "h3"]) applySampling(g, d[model], model, job.sampling[model][roleOf(job.dir, model)]);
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
  const audioOut = applyExternalAudio(g, d, job);
  if(job.dir === "h3_ltx") fullTemporalDecode(g, d.DEC_V, W2, H2, job.frames);
  else fullTemporalDecode(g, d.P1_DEC_V, W, Hh, job.frames);
  if(h3Smp.tiledDecode){
    const h3DecId = job.dir === "ltx_h3" ? d.DEC_V : d.P1_DEC_V;
    if(g[h3DecId]){
      g[h3DecId] = { class_type: "VAEDecodeTiled", inputs: { samples: g[h3DecId].inputs.samples, vae: g[h3DecId].inputs.vae, tile_size: 512, overlap: 64, temporal_size: 64, temporal_overlap: 8 }, _meta: { title: "Decode H3 por tiles" } };
    }
  }
  // Preview animado (KJNodes) en ambos pases: sin él ComfyUI manda un frame
  // estático. H3 usa el TAE 2D de kijai con "TAESD"/"Auto"; LTX siempre L2RGB.
  // No usar preview_method="taesd": crashea con taeh3.
  if(getPreviewMethod() !== "none"){
    const taeH3 = h3PreviewTinyVae();
    const lightPrev = job.previewProfile !== "full";
    for(const model of [p1, ...(pass1Only ? [] : [p2])]){
      const guider = g[d[model].GUIDER].inputs, id = `preview_${model}`;
      g[id] = { class_type: "ModelPreviewOverrideKJ", inputs: {
        model: guider.model, max_resolution: lightPrev ? 512 : 768, jpeg_quality: 80, suppress_default_preview: true,
        preview_frames: lightPrev ? 16 : 32, preview_fps: 6, tiny_vae: model === "h3" ? taeH3 : "none",
      }, _meta: { title: `Preview animado ${MODEL_LABEL[model]}` } };
      guider.model = [id, 0];
    }
  }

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
    if(job.promptMode !== "manual" && job.i2vToLlm){
      g.img_llm = { class_type: "ImageScale", inputs: { image: ["img_load", 0], upscale_method: "lanczos", width: W, height: Hh, crop: "center" }, _meta: { title: "Imagen para el LLM" } };
      g[NC.LLM_LTX].inputs.images = ["img_llm", 0];
      g[NC.LLM_H3].inputs.images = ["img_llm", 0];
    }
  }

  // Salidas: vídeo del pase 1 (opcional / único) y vídeo final con post-proceso.
  const tag = job.dir === "ltx_h3" ? "L2H" : "H2L";
  const prefix = `${job.prefix}_${tag}`;
  if(job.savePass1 || pass1Only){
    // Con "solo pase 1" el pase 1 es el vídeo final: lleva el grading.
    const p1Images = pass1Only ? appendPost(g, [d.P1_DEC_V, 0], null, null, "p1post", job.postfx, job.seed) : [d.P1_DEC_V, 0];
    g.p1_create = { class_type: "CreateVideo", inputs: { images: p1Images, audio: audioOut || [d.P1_DEC_A, 0], fps: FPS }, _meta: { title: "Vídeo pase 1" } };
    g[N.FIRST_SAVE] = saveNode(`${prefix}_p1`, ["p1_create", 0], "Guardar pase 1");
    outputs.push(N.FIRST_SAVE);
  }
  if(!pass1Only){
    g[d.CREATE].inputs.images = appendPost(g, [d.DEC_V, 0], job.rife, job.rtx, "post", job.postfx, job.seed);
    if(audioOut) g[d.CREATE].inputs.audio = audioOut;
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

// Post-proceso de un clip ya generado (botones ⚡ / 🔍 del reproductor).
function buildOnDemandGraph(job){
  const src = job.sourceMedia;
  const g = {
    od_load: { class_type: "LoadVideo", inputs: { file: (src.subfolder ? src.subfolder + "/" : "") + src.filename + " [output]" }, _meta: { title: "Clip de origen" } },
    od_comp: { class_type: "GetVideoComponents", inputs: { video: ["od_load", 0] }, _meta: { title: "Componentes" } },
  };
  const images = appendPost(g, ["od_comp", 0], job.onDemand === "interp" ? job.rife : null, job.onDemand === "rtx" ? job.rtx : null, "od");
  let fps = ["od_comp", 2];
  if(job.onDemand === "interp"){
    // fps de origen × multiplicador (un clip ya interpolado no es de 24 fps).
    g.od_fps = { class_type: "ComfyMathExpression", inputs: { expression: `a * ${job.rife.multiplier}`, "values.a": ["od_comp", 2] }, _meta: { title: `FPS x${job.rife.multiplier}` } };
    fps = ["od_fps", 0];
  }
  g.od_create = { class_type: "CreateVideo", inputs: { images, audio: ["od_comp", 1], fps }, _meta: { title: "Crear vídeo" } };
  const base = src.filename.replace(/_\d+_?\.[^.]+$/, "").replace(/\.[^.]+$/, "");
  const suffix = job.onDemand === "interp" ? `_interp${job.rife.multiplier}x` : (job.rtx.engine === "relayvsr" ? `_relayvsr${job.rtx.scale}x` : (/^(DENOISE|DEBLUR)_/.test(job.rtx.quality) ? `_${job.rtx.quality.toLowerCase()}` : `_rtx${job.rtx.scale}x`));
  g[N.FINAL_SAVE] = saveNode(`${src.subfolder || "video"}/${base}${suffix}`, ["od_create", 0], "Guardar clip post-procesado");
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
  const image = Object.values(wf).find(n => n?.class_type === "LoadImage")?.inputs?.image;
  if(typeof image === "string" && image){
    const parts = image.replace(/\\/g, "/").split("/");
    await loadMediaAsInput({ filename: parts.pop(), subfolder: parts.join("/"), type: "input" }, { restored: true });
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
  renderPost();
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
    upscaler: s.upscaler[s.dir],
    evolve: s.evolveAuto ? evolveParams() : null,
    inputImage,
    i2vStrength: s.i2v.strength,
    i2vToLlm: s.i2v.llmImage,
    batchSize: s.batch,
    uiState: s,
  };
}
function validateJob(job){
  if(job.onDemand) return true;
  const activeModels = job.pass1Only ? [DIRS[job.dir].p1] : ["ltx", "h3"];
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
  if(job.audio.mode === "lock" && !job.audio.guide){ log("⚠️ El bloqueo de audio necesita una pista guía.", "l-err"); return false; }
  if(job.audio.mode === "final" && !job.audio.guide && !job.audio.music){ log("⚠️ Carga una pista de audio o desactiva el audio externo.", "l-err"); return false; }
  if(job.audio.mode !== "none" && [job.audio.guide, job.audio.music].some(t => t && t.end && t.end <= (t.start || 0))){ log("⚠️ En el audio, el fin debe ser mayor que el inicio.", "l-err"); return false; }
  // Sin "<Picture 1>" en el texto, H3 trata el pase como texto a vídeo e ignora el primer frame.
  if(job.inputImage && job.promptMode === "manual" && !job.promptH3.includes("<Picture 1>")){
    log("⚠️ Hay imagen de inicio pero el prompt de H3 no menciona <Picture 1>: H3 la ignorará. Empieza con \"For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\"", "l-warn");
  }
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
  $("btnClearQueue").disabled = (count === 0 && !activeJob);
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
    const desc = job.onDemand ? `${job.onDemand} · ${job.sourceMedia.filename}` : `${job.dir === "ltx_h3" ? "LTX→H3" : "H3→LTX"} · ${(job.idea || job.promptLtx || "").slice(0, 30)}`;
    row.innerHTML = `<div class="queue-item-left" title="${escapeHtml(desc)}"><span class="queue-item-id">#${job.id}</span><span class="queue-item-desc">${escapeHtml(desc)} · ${job.batchSize || 1} var</span></div><span class="queue-item-del" title="Quitar de la cola">×</span>`;
    row.querySelector(".queue-item-del").addEventListener("click", () => { jobQueue.splice(idx, 1); updateQueueUI(); log(`🗑️ Job #${job.id} quitado de la cola.`, "l-ok"); });
    list.appendChild(row);
  });
}
$("queueItemsToggle").addEventListener("click", () => $("queueItemsAccordion").classList.toggle("open"));
$("btnClearQueue").addEventListener("click", () => { const n = jobQueue.length; jobQueue = []; updateQueueUI(); log(`🗑️ Cola vaciada (${n} jobs).`, "l-ok"); });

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
  updateQueueUI();
  try {
    await ensureSocketConnected();
    if(job.inputImage){
      uploadInProgress = true;
      try { job.image = (await uploadInputImage(job.inputImage)).name; }
      finally { uploadInProgress = false; }
    }
    totalBatchSize = job.batchSize || 1;
    currentBatchIndex = 0;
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
    log(job.onDemand ? `Encolando ${job.onDemand === "interp" ? "interpolación" : (job.rtx.engine === "relayvsr" ? "RelayVSR" : "RTX VSR")} de ${job.sourceMedia.filename}...`
      : `Var ${varIndex} · ${job.dir === "ltx_h3" ? "LTX→H3" : "H3→LTX"} · seed ${seed} · ${job.width}×${job.height} · ${job.frames}f${job.pass1Only ? " · solo pase 1" : ""}...`);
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
    pollFallback(data.prompt_id);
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
    try { payload.images = [await resizeFileToBase64(inputImage.file, 768)]; }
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
  enqueueJob({
    id: ++jobCounter, onDemand: kind, sourceMedia: { ...media }, batchSize: 1, seedMode: "fixed", seed: 0,
    rife: { ...state.rife, enabled: true }, rtx: { ...state.rtx, enabled: true },
  });
}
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
}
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
$("audioMode").addEventListener("change", e => { state.audio.mode = e.target.value; renderAudio(); saveState(); });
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
// Etapa del pipeline según el nodo en ejecución (resalta la cadena superior).
CONFIG.onNodeExecuting = function(data){
  const node = data && data.node;
  if(!node){ setChainStage(null); return; }
  if(!activeJob || activeJob.onDemand) return;
  const d = DIRS[activeJob.dir];
  const stage = ["48", "49", "50", "51", "52", "53", "54"].includes(node) ? "llm"
    : node === d[d.p1].SAMPLER ? "p1"
    : node === d.UPS_LOADER || node === d.UPS ? "bridge"
    : node === d[d.p2].SAMPLER ? "p2"
    : (node === N.FINAL_SAVE || node.startsWith("post_")) ? "out" : null;
  if(stage) setChainStage(stage);
};
CONFIG.onNodeExecuted = function(data){
  if(!data || !data.output || !(data.prompt_id in pendingSeeds)) return;
  const text = data.output.text && data.output.text[0];
  if(text && data.node === NC.PREV_LTX){ $("promptLtx").value = text; state.promptLtx = text; saveState(); log("📝 Prompt LTX-2.5 generado.", "l-ok"); }
  if(text && data.node === NC.PREV_H3){ $("promptH3").value = text; state.promptH3 = text; saveState(); log("📝 Prompt MiniMax H3 generado.", "l-ok"); }
  if(data.node === N.FIRST_SAVE || data.node === N.FINAL_SAVE){
    const media = CONFIG.findMedia(data.output);
    if(media) showResult(media, data.prompt_id, data.node === N.FIRST_SAVE ? "pase 1" : "final");
  }
};
CONFIG.displayResult = async function(entry, realSeed, tTotal, promptId, timings){
  const out1 = entry.outputs[N.FIRST_SAVE], out2 = entry.outputs[N.FINAL_SAVE];
  const m1 = out1 ? CONFIG.findMedia(out1) : null, m2 = out2 ? CONFIG.findMedia(out2) : null;
  if(!m1 && !m2) return { foundOutput: false };
  if(m1) showResult(m1, promptId, "pase 1", timings?.t1 || tTotal);
  if(m2) showResult(m2, promptId, "final", tTotal);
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
CONFIG.onPromptError = function(pid){ delete promptVariantMap[pid]; };
CONFIG.startNextVariant = async function(index){ if(activeJob) await runSingleGeneration(index); };
CONFIG.onBatchComplete = function(){ finishCurrentJob(); };
CONFIG.onStopCurrent = function(pid){ delete pendingSeeds[pid]; delete promptVariantMap[pid]; };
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
  if(job.audio.mode !== "none") rows.push(["Audio", job.audio.mode === "lock" ? "bloqueo" : "pista final"]);
  const loras = [...job.models.ltx.loras, ...job.models.h3.loras].filter(l => l.on && l.lora).map(l => `${l.lora.split("/").pop()} (${l.strength})`);
  return { title: "Parámetros LTXH3", rows, loras };
};

// --- RESULTADOS: REPRODUCTOR Y GALERÍA ---
function showResult(media, promptId, stage, timeText){
  const key = `${media.subfolder || ""}/${media.filename}`;
  const varIndex = promptVariantMap[promptId] ?? variantCounter;
  if(timeText) saveVideoTiming(media.filename, timeText);
  if(displayedFiles.has(key)) return;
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
  for(const id of ["btnDownload1", "btnSaveFrame1", "btnInterpolate1", "btnRtxUpscale1"]) $(id).style.display = "inline-flex";
  $("btnLoadMeta1").disabled = false;
  $("res1").textContent = "";
  v.addEventListener("loadedmetadata", () => {
    if(v.videoWidth) $("res1").textContent = `${v.videoWidth}×${v.videoHeight} · ${getFriendlyRatio(v.videoWidth, v.videoHeight)}`;
  }, { once: true });
}

function addToVariantGallery(media, seed, timeText, varIndex, stage, job){
  const box = $("variantGalleryBox"), grid = $("variantGrid");
  box.style.display = "block";
  const card = buildVariantCard(grid, box, media, seed, timeText, varIndex, null, stage, CONFIG.variantMeta(seed, timeText, job));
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
$("prompt").value = state.idea || "";
renderAll();
restoreInputImage();
loadSamplerLists();
loadLlmModels().then(() => saveState());
setInterval(() => { if(!document.hidden) updateQueueUI(); }, 3000);
