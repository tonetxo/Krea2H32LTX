# Krea2H32LTX

High-performance, self-contained single-page web interfaces for video and image generation with **ComfyUI** and **SwarmUI** backends.

The project provides four standalone, zero-dependency web applications designed to maximize local GPU utilization and enable full control from both desktop workstations and mobile devices across local networks (LAN).

> [!IMPORTANT]
> **Update (v1.0.1) — Full Portability & Auto-Configuration**:
> If you downloaded this repository recently and experienced errors due to hardcoded paths or missing files, please run `git pull` or download the latest release (**[v1.0.1](https://github.com/tonetxo/Krea2H32LTX/releases/tag/v1.0.1)**).
> All internal paths, ComfyUI backend ports, and model directories are now dynamically resolved, slots are auto-pruned, and a pre-flight diagnostic tool (`python diagnostico_comfyui.py`) is included.

---

## Overview of Web Interfaces

| WebUI | Generated File | Default Port | Model / Architecture | Core Purpose & Modes |
|---|---|---|---|---|
| **MMH3X2** | `MMH3X2_WebUI.html` | `:8003` | **MiniMax H3 (2 Segments)** | **Continuous narrative video (up to 30s+)**: 2 chained segments, up to 4 reference images + 1 video, visual continuity powered by Ollama (with real-time fused prompt inspection), audio crossfade, flexible attention/optimization pipelines (Standard & BlockATT with AIMDO / Spectrum), **Multi-Target Element Refine** (Face/Hands/Hair/Skin/Body via YOLOv8 & Dual-pass), **3D Latent Upscaler + per-segment hires-fix refine**, **Cinematic Color Grading & Post-FX** (3D LUTs, dynamic film grain, vignette), and on-demand player tools. |
| **MiniMaxH3** | `MiniMaxH3_WebUI.html` | `:8002` | **MiniMax H3** | **Single & multi-section video generation**: **i2v** (image-to-video), **flf2v** (first-and-last frame), **r2v** (multi-reference: up to 6 images, 3 videos, 3 audio tracks), and **Video Concatenation** (up to 32 chained sections with per-section prompts, chained Ollama/llama.cpp enhancer/editor, H3 Guide Frames, Final End Image, Color Matching, and synchronized video/audio crossfade). Includes **Multi-Target Element Refine** (Face/Hands/Hair/Skin/Body via YOLOv8 with single or dual targets), **Cinematic Color Grading & Post-FX** (3D LUTs, dynamic film grain, vignette), **Sol-H3 SM120 Blackwell Attention**, **3D Latent Upscaler**, video super resolution with RTX VSR or RelayVSR (x2/x4 models from `Comfy-Org/RelayVSR`; 1.5x/3x by downscaling their output), and on-demand player frame interpolation (RIFE / RTX). |
| **LTXV** | `LTXV_WebUI.html` | `:8000` | **LTX-Video / LTX-2.5** | **Ultra-fast single & multi-section video generation**: **i2v**, **first-last frame**, and **Video Concatenation** (up to 32 chained sections with per-section prompts and durations, chained Ollama/llama.cpp enhancer/editor, Final End Image, Color Matching, and synchronized video/audio crossfade). First Pass & Full Pass pipelines with SageAttention/Kitchen Attention, 4-slot concurrent LoRA stack, **Multi-Target Element Refine**, **Color Grading & Post-FX**, RIFE/RTX Frame Gen, RTX VSR / RelayVSR, and full local settings persistence. |
| **KreaQwen** | `KreaQwen_WebUI.html` | `:8004` | **Qwen 2.1 Image + Krea2 / Flux2 + MOSS-Image** | **Dual-model fusion & guided editing**: Base + Refiner stages with dynamic model inversion, MOSS-Image (native ComfyUI: `diffusion_models/moss/`, `qwen3.5_9b_w4a8_gptq` text encoder with CLIP type `moss_image`, `flux2-vae_small` VAE, Skip Layer Guidance and Ollama caption/layout enhancer presets from the official MOSS skill), native Qwen Edit mode (img2img / faceswap with multi-reference images), integrated Post-FX suite (LUTs, 35mm grain, vignette, radial blur), RGB smart seed variance, and FaceRefine. |
| **LTXH3** | `LTXH3_WebUI.html` | `:8005` | **LTX-2.5 ⇄ MiniMax H3** | **Hybrid two-pass video (single & multi-section)**: one model generates the base clip and the other refines it at 2x through a latent bridge (VAE re-encode + latent upscaler), with a one-click direction swap and **Video Concatenation** (up to 32 chained hybrid sections, Ollama or per-model manual prompts, optional H3 Guide Frames in `H3 → LTX`, Final End Image, Color Matching, and audio/video crossfade). In-graph Ollama/llama.cpp writes a prompt per model from one idea (editable system prompt presets, or manual prompts), optional start image (I2V in both passes), per-pass manual sigmas or scheduler + steps, H3 sparse attention (Block Sparse, VSA for FastH3, H3 Sparse), RTX Frame Gen / RIFE and RTX VSR or RelayVSR super resolution inline or on demand, and Post-FX (3D LUT, vignette, film grain) on the final clip. |
| **Krea2** | `Krea2_WebUI.html` | `:8001` | **Krea2 / Flux2** | **First-frame generation**: High-fidelity text-to-image pipeline for Flux2 / Krea2 with RGB variance control and a direct "Send to Video" handoff button. |

---

## Key Features

### 1. 100% Portable & Zero Hardcoded Paths
- Runs out-of-the-box on any machine.
- Automatically discovers ComfyUI root directories (`~/ComfyUI`, `../ComfyUI`, SwarmUI, etc.) and models.
- Automatically probes active ComfyUI ports (`:8188`, `:7821`, etc.).
- Clean JSON workflows with dynamic slot pruning: slots without uploaded images are not sent to the backend, avoiding missing file errors.

### 2. Pre-Flight Check & Diagnostics (`diagnostico_comfyui.py`)
- One-click health check that inspects ComfyUI connection, GPU/VRAM status, Ollama availability, and verifies all required custom nodes.
- If any custom node is missing, it provides the exact `git clone` command to install it.

### 3. Asynchronous Non-Blocking Queue Engine
- **Continuous Enqueuing**: Modify prompts, adjust parameters, and queue new tasks while previous generations execute on the GPU.
- **Immutable Job Snapshots**: Every queued job preserves its exact parameter configuration at the moment of submission.
- **Granular Control**: Stop current generation or abort all queued tasks.
- **Queue Drawer**: Remove specific waiting jobs individually without clearing the entire queue.

### 4. Real-Time Dual-Queue Monitoring
- Dedicated dashboard reporting:
  - **Local WebUI Queue**: Displays remaining jobs, video/variant counts, and active generation step.
  - **ComfyUI Server Queue**: Real-time polling of backend execution state (`/queue`), identifying active GPU workloads and tasks queued from other devices.

### 5. Multi-Device Prompt Library Synchronization
- **Tree Hierarchy**: Organize prompts using forward-slash path notation (`landscapes/night/moonlight`, `characters/cyberpunk/`).
- **Disk Persistence**: Stored automatically as atomic JSON files on the host filesystem (`prompts_<ui>.json`).
- **LAN Sync**: Prompts saved, renamed, or deleted on a desktop are instantly synchronized with mobile devices connected over the local network.

### 6. Built-in Prompt Enhancer & Continuity Assistant
- Direct integration with local or cloud Ollama models (`deepseek-v4.1-flash`, `qwen3.8`, `llama3.2`, `gemma4`, etc.).
- Presets for cinematic lighting, camera movements, and visual styles.
- **MMH3X2 Continuity Mode**: Seamlessly fuses Segment 1 character/setting definitions with Segment 2 direction prompts in runtime, streaming the exact final prompt to the UI via WebSockets.

### 7. Full Local Network (LAN) Access
- Integrated server bound to `HOST=0.0.0.0` for access from smartphones, tablets, and secondary PCs (`http://<LAN_IP>:8003/MMH3X2_WebUI.html`).
- Media is served via direct HTTP streaming, avoiding local storage consumption on mobile clients.
- Metadata is fully preserved in all generated PNGs and MP4s.

### 8. Multi-Target Element Refine (YOLOv8 AI Tracking & Seamless Stitching)
- **Specialized Trackers**: Integrates YOLOv8 detection and segmentation models placed in `ComfyUI/models/ultralytics/` (or `bbox/` / `segm/`):
  - **Faces**: `face_yolov8m.pt` (detailed facial expressions and skin).
  - **Hands**: `hand_yolov8s.pt` (anatomically precise 5 fingers and nails).
  - **Hair**: `hair_yolov8n-seg_60.pt` (hair flow and individual strands).
  - **Skin**: `skin_yolov8m-seg_400.pt` (complexion, textures and blemishes).
  - **Body / Person**: `person_yolov8m-seg.pt` (full-body, garment and posture refinement).
- **Targeting Strategies**: Single primary target, centered target, left/right positional priority, or **Dual-Target Mode** (refines two distinct subjects in consecutive passes on the same video).
- **Memory-Safe Canvas Modes**: Choose between **512x512** (ultra-fast, low VRAM footprint to prevent OOM on long renders) or **768x768** (native high-resolution DiT canvas).
- **Adaptive Frame Denoising & Feathering**: Customizable per-frame denoise levels and edge feathering to ensure seamless blending without seam lines or flickering.

### 9. Cinematic Color Grading & Post-FX Suite
- **100% Video-Safe 3D LUTs**: Color grading powered by GPU lookup tables (`.cube` files placed in `ComfyUI/models/luts/`). 70+ presets auto-detected (e.g. *Teal and Orange, Blade Runner, Casablanca-Noir, Kodak Portra, Matrix, Amelie*), with 0%–100% opacity mixing.
- **Dynamic Organic Film Grain**: Real film noise that increments its random seed frame-by-frame (`seed += 1`). Unlike static noise overlays, this completely eliminates the "frozen camera lens dirt" artifact.
- **Radial Vignette**: Cinematic lens vignette with gentle edge attenuation.
- **Zero-Overhead Bypass**: When deactivated, post-processing nodes are omitted from the ComfyUI graph entirely.

### 10. On-Demand Video Player Tools
- **Standalone Frame Interpolation**: Click the **⚡ Interpolar** button on any completed video in the player to immediately interpolate motion (2x, 3x, 4x via RIFE or NVIDIA RTX Frame Gen) without re-generating the scene.
- **Standalone Element Refine**: Click the **✨ Refinar Rostro / Elementos** button to run face/hand refinement directly on an existing video clip.
- **Frame Extraction**: Click the **📸 Capturar Frame** button to grab any frame at the current playhead position as full-resolution input for image-to-video or editing.

---

## Technical Architecture

The build system utilizes lightweight Python generators that compile self-contained HTML files from modular template components:

```text
generar_mmh3x2.py / generar_minimaxh3.py / generar_krea2.py / generar_kreaqwen.py / generar_ltxv.py / generar_ltxh3.py
        ↓ (reads config via config_loader.py & scans model directories)
generar_common.py (Shared template assembly logic)
        ↓
templates/
  ├── base.css            (Dark theme, control panels, two-column layout, queue monitor)
  ├── mmh3x2.css / minimaxh3.css / krea2.css / kreaqwen.css / ltxv.css
  ├── common.js           (WebSockets, /queue monitor, synced prompt library, timers)
  ├── mmh3x2.js / minimaxh3.js / krea2.js / kreaqwen.js / ltxv.js
  ├── common_head.html / common_html.html
  └── mmh3x2_html.html / minimaxh3_html.html / krea2_html.html / kreaqwen_html.html / ltxv_html.html
        ↓ Generates standalone single-page apps:
MMH3X2_WebUI.html / MiniMaxH3_WebUI.html / Krea2_WebUI.html / KreaQwen_WebUI.html / LTXV_WebUI.html
```

### Static File Server and Proxy (`serve.py`)
- Implemented using Python standard library only (`http.server`, `urllib`, `socket`, `subprocess`).
- Proxies requests to ComfyUI (`:8188` / `:7821`) and Ollama (`:11434`), handling CORS headers and WebSocket pass-through.
- Custom local API routes:
  - `GET / POST /api/prompts`: Prompt storage and multi-client synchronization.
  - `GET /api/*_list`: Output gallery indexing with fast caching.
  - `POST /api/file_delete`: Safe deletion of generated artifacts within permitted output paths.
  - `POST /api/video_preprocess`: FFmpeg-based video trimming, scaling, and audio stream extraction.

---

## Required ComfyUI Custom Nodes

The web interfaces utilize specialized nodes for math expressions, attention backends, and video processing.

| Custom Node Package | Recommended Repository | Primary Node Classes | Used By |
|---|---|---|---|
| **ComfyMath** | [ComfyMath](https://github.com/evanspearman/ComfyMath) | `ComfyMathExpression` | MMH3X2, MiniMaxH3, LTXV, LTXH3 (on-demand interpolation) |
| **RES4LYF** | [RES4LYF](https://github.com/ClownsharkBatwing/RES4LYF) | `ClownsharKSampler_Beta` | Krea2 (also provides the `res_*` samplers and `beta57` scheduler offered in MiniMaxH3, MMH3X2, KreaQwen and LTXV) |
| **comfyui-ollama** | [comfyui-ollama](https://github.com/stavsap/comfyui-ollama) | `OllamaConnectivityV2`, `OllamaChat`, `OllamaGenerateV2`, `OllamaOptionsV2` | MMH3X2 (Assisted Mode), LTXH3 (per-model prompts) |
| **ComfyUI-KJNodes** | [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes) | `GetImageSize`, `ImageResizeKJv2`, `ModelPreviewOverrideKJ`, `LTXVImgToVideoInplaceKJ` (LTXH3 con último fotograma) | MMH3X2, MiniMaxH3, LTXV, LTXH3 |
| **VideoHelperSuite (VHS)** | [ComfyUI-VideoHelperSuite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite) | `VHS_LoadVideo` | MMH3X2 (Video reference), LTXV |
| **Frame-Interpolation** | [ComfyUI-Frame-Interpolation](https://github.com/Fannovel16/ComfyUI-Frame-Interpolation) | `FrameInterpolate`, `FrameInterpolationModelLoader` | MMH3X2 (RIFE), MiniMaxH3, LTXV, LTXH3 |
| **ComfyUI-H3-PowerLoraStack** | [ComfyUI-H3-PowerLoraStack](https://github.com/cicalooo/ComfyUI-H3-PowerLoraStack) | `H3PowerLoraStack` | MiniMaxH3, MMH3X2, LTXH3 (all H3 LoRAs, applied as a runtime branch so INT8 bases do not blur them; only needed when a LoRA is enabled) |
| **ComfyUI-H3-FaceRefine** *(optional)* | [ComfyUI-H3-FaceRefine](https://github.com/Carasibana/ComfyUI-H3-FaceRefine.git) | `H3FaceTrackCrop`, `H3FaceStitch`, `H3PerFrameDenoise`, `H3InjectVideoLatent` | MiniMaxH3 (Dual-mode face refine: inline toggle & on-demand player button), LTXV (inline element refine: track/stitch only, resampled with LTXV), LTXH3 (inline element refine & on-demand player button, resampled with H3) |
| **ComfyUI-Sol-H3** *(optional)* | [ComfyUI-Sol-H3](https://github.com/xmarre/ComfyUI-Sol-H3.git) | `SolH3Experimental` | MiniMaxH3 (SM120 Blackwell fast attention acceleration with mutual exclusion fail-safe) |
| **Spectrum** *(optional)* | [ComfyUI-Spectrum](https://github.com/MinusZoneAI/ComfyUI-Spectrum) | `SpectrumApplyMiniMaxH3` | MMH3X2 (Spectrum), MiniMaxH3 |
| **rgthree-comfy** *(optional)* | [rgthree-comfy](https://github.com/rgthree/rgthree-comfy) | `Power Lora Loader`, `Seed` | Krea2, LTXV |
| **ComfyUI-H3PromptStudio** | [ComfyUI-H3PromptStudio](https://github.com/tonetxo/ComfyUI-H3PromptStudio) | `MiniMaxH3ReferenceToVideo`, `MiniMaxH3SigmaShift`, `ModelAttentionBackend` | MMH3X2, MiniMaxH3, LTXH3 (`ModelAttentionBackend`) |
| **ComfyUI-ProPost** *(optional)* | [ComfyUI-ProPost](https://github.com/digitaljohn/comfyui-propost) | `ProPostApplyLUT`, `ProPostFilmGrain`, `ProPostRadialBlur`, `ProPostVignette` | KreaQwen (Post-FX Suite) |
| **ComfyUI_LayerStyle** *(optional)* | [ComfyUI_LayerStyle](https://github.com/chflame163/ComfyUI_LayerStyle) | `LayerColor: LUT Apply`, `LayerFilter: FilmV2` | MiniMaxH3, MMH3X2 (Color Grading & Post-FX) |
| **ComfyUI-RBG-SmartSeedVariance** *(optional)* | [ComfyUI-RBG-SmartSeedVariance](https://github.com/RamonGuthrie/ComfyUI-RBG-SmartSeedVariance.git) | `RBG_Smart_Seed_Variance` | Krea2, KreaQwen (Smart Seed Variance) |
| **ComfyUI-LTXVideo** | [ComfyUI-LTXVideo](https://github.com/Lightricks/ComfyUI-LTXVideo) | `LTXVTiledVAEDecode` | LTXH3 (LTX-2.5 seamless spatial decode) |
| **H3-Optimizations** *(optional)* | [H3-Optimizations](https://github.com/Zironic/H3-Optimizations) | `H3VSAAttention`, `H3MemoryOptimization`, `H3SparseAttention`, `H3SparseAttentionAdvanced`, `H3AIMDOResidencyLimiter` | MiniMaxH3 (VSA Attention, AIMDO), LTXH3 (VSA / H3 Sparse Advanced / Memory Optimization) |
| **LTXWeb-VideoConcat** *(optional, bundled)* | `comfy_nodes/ltxweb_videoconcat/` | `VideoColorMatch`, `VideoCrossFadeTransition`, `AudioCrossFade`, `VideoCacheCleanup` | MiniMaxH3 / LTXV / LTXH3 (Video Concatenation multi-section; already provided automatically when running on SwarmUI with `VideoConcat`) |

The MiniMaxH3 and MMH3X2 3D Latent Upscaler uses the native ComfyUI nodes `LatentUpscaleModelLoader` + `MiniMaxH3LatentUpscaleWithModel` (ComfyUI commit `35060f0` or newer, model `minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors` in `models/latent_upscale_models/`). The optional 2D network (selectable in MiniMaxH3, MMH3X2 and LTXH3, with a 1–6 sharpness setting) uses `MinimaxH3LatentUpscalerNode2D` from [Comfyui_Minimax_h3_latent_Upscaler](https://github.com/LBH-123-AI/Comfyui_Minimax_h3_latent_Upscaler) with `minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors` from [LBH-123-AI/Minimax_h3_latent_Upscaler](https://huggingface.co/LBH-123-AI/Minimax_h3_latent_Upscaler).

> [!TIP]
> You can run `python3 diagnostico_comfyui.py` at any time to automatically check which nodes are installed on your backend.

---

## Model Placement & Directory Structure

Place your model weights and assets in the corresponding ComfyUI subdirectories:

| Category | ComfyUI Directory | Example Models / Files |
|---|---|---|
| **Diffusion Models** | `models/diffusion_models/` | `ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors`, MiniMax H3 |
| **Checkpoints** | `models/checkpoints/` | Flux2, Krea2, Qwen 2.1 |
| **Text Encoders** | `models/text_encoders/` | `gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot-v2.safetensors`, Qwen3-VL |
| **VAEs** | `models/vae/` | `ltx-2.5-video-vae-conv-bf16.safetensors`, `qwen_image_vae.safetensors` |
| **LoRAs** | `models/loras/` | LTXV LoRAs (up to 4 concurrent slots in LTXV), Flux/Qwen LoRAs |
| **Element Trackers** | `models/ultralytics/` | `face_yolov8m.pt`, `hand_yolov8s.pt`, `hair_yolov8n-seg_60.pt`, `skin_yolov8m-seg_400.pt`, `person_yolov8m-seg.pt` |
| **3D LUTs** | `models/luts/` | `.cube` color presets (e.g. `Teal and Orange.cube`, `Blade Runner.cube`) |
| **Interpolation** | `models/frame_interpolation/` | `rife_v4.26.safetensors` |

---

## Getting Started

### 1. Clone the Repository
```bash
git clone https://github.com/tonetxo/Krea2H32LTX.git
cd Krea2H32LTX
```

### 2. Pre-Flight Diagnostics
Run the diagnostic script to verify your ComfyUI connection, GPU status, custom nodes, and Ollama:
```bash
python3 diagnostico_comfyui.py
```
If any custom node is missing, the script will output the exact `git clone` command to run inside your `custom_nodes/` folder.

### 3. Custom Configuration (Optional)
If your ComfyUI install is in a standard location (`~/ComfyUI`, `../ComfyUI`, `~/SwarmUI/dlbackend/ComfyUI`), it will be **auto-detected automatically**.

If you use custom paths, ports, or a remote server, copy and edit the configuration file:
```bash
cp config.example.json config.json
```
Example `config.json`:
```json
{
  "comfyui": {
    "url": "http://127.0.0.1:8188",
    "root_dir": "/path/to/ComfyUI",
    "models_dir": "/path/to/models",
    "output_dir": "/path/to/ComfyUI/output"
  },
  "ollama": {
    "url": "http://127.0.0.1:11434"
  },
  "ports": {
    "ltxv": 8000,
    "krea2": 8001,
    "minimaxh3": 8002,
    "mmh3x2": 8003,
    "kreaqwen": 8004,
    "ltxh3": 8005
  }
}
```

### 4. Build the Web Interfaces
The `*_WebUI*.html` files are not versioned (they embed your local model and LoRA lists). The `lanzar_*.sh` scripts and the UI launcher regenerate them on every start; to build them by hand:
```bash
# Build all interfaces at once:
python3 generar_mmh3x2.py && python3 generar_minimaxh3.py && python3 generar_krea2.py && python3 generar_kreaqwen.py && python3 generar_ltxv.py && python3 generar_ltxh3.py
```

### 5. Launch the Web Servers
Launch whichever interface you want to use:

```bash
# LTXH3 (LTX-2.5 ⇄ MiniMax H3 hybrid base + 2x refine) - Port 8005
./lanzar_ltxh3.sh

# KreaQwen (Qwen 2.1 + Krea2/Flux2 image generation & guided editing) - Port 8004
./lanzar_kreaqwen.sh

# MMH3X2 (2-segment continuous video generation) - Port 8003
./lanzar_mmh3x2.sh

# MiniMaxH3 (Single-segment i2v / flf2v / r2v video generation) - Port 8002
./lanzar_minimaxh3.sh

# LTXV (LTX-Video / LTX-2.5 high-speed video) - Port 8000
./lanzar_ltxv.sh

# Krea2 (Flux2 / Krea2 image generation) - Port 8001
./lanzar_krea2.sh
```

Open your browser at `http://localhost:8003` (or replace with the port of the interface you launched; e.g. `http://localhost:8000/` automatically opens `LTXV_WebUI.html`).

---

## LAN Access from Mobile Devices

To access your interfaces from a phone or tablet on the same Wi-Fi network:

1. Ensure ComfyUI was started with `--listen 0.0.0.0` (or configured for LAN).
2. The launcher scripts automatically serve on `0.0.0.0`.
3. Open your mobile browser and navigate to:
   ```text
   http://<YOUR_PC_LOCAL_IP>:8003/MMH3X2_WebUI.html
   ```
4. You can monitor the GPU, queue prompts, and play back generated videos directly on your phone.

---

## ComfyUI Workflows

For users wishing to inspect or run workflows directly inside standard ComfyUI:

- **`MMH3X2_4IMG.json`** — Standard 2-segment pipeline (Kitchen Attention + Sigma Shift).
- **`MMH3X2_4IMG_BLOCKATT.json`** — Advanced 2-segment pipeline with `H3SparseAttentionAdvanced`, AIMDO, and Spectrum optimization.
- **`MiniMaxH3_I2V.json`** — Universal official vanilla workflow for single-segment MiniMax H3.
- **`Krea2_OK.json`** — Flux2 / Krea2 text-to-image with RGB variance control.
- **`video_ltx2_3_i2v_comfyui.json`** — LTXV two-pass video generation.

---

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.
