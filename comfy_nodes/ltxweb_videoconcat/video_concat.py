"""
Nodos ComfyUI para concatenación multi-sección de vídeo y audio en LTXWeb.
Compatibles al 100% con los nombres, entradas y salidas de VideoConcat (SwarmUI).
"""

import logging
import torch

__version__ = "2.6.0"

logger = logging.getLogger("LTXWebVideoConcat")


class VideoColorMatch:
    """
    Iguala la media y desviación estándar por canal de un vídeo respecto a otro de referencia.
    Soporta los modos 'decay', 'constant' y 'fade_out' sin mutar el tensor de entrada.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "video": ("IMAGE",),
                "reference": ("IMAGE",),
                "strength": (
                    "FLOAT",
                    {
                        "default": 0.5,
                        "min": 0.0,
                        "max": 1.0,
                        "step": 0.05,
                        "tooltip": "Fuerza del ajuste cromático al inicio del vídeo.",
                    },
                ),
                "blend_frames": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 500,
                        "step": 1,
                        "tooltip": "Frames de decaimiento lineal en modo decay (0 = constante).",
                    },
                ),
            },
            "optional": {
                "mode": (
                    ["decay", "constant", "fade_out"],
                    {
                        "default": "decay",
                        "tooltip": "decay: por frame; constant: corrección única medida en source_frames; fade_out: atenúa hasta el último frame.",
                    },
                ),
                "source_frames": (
                    "INT",
                    {
                        "default": 1,
                        "min": 1,
                        "max": 500,
                        "tooltip": "Frames iniciales de 'video' que comparten contenido con 'reference'.",
                    },
                ),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "match_colors"
    CATEGORY = "LTXWeb/video"
    DESCRIPTION = "Iguala el color entre secciones de vídeo para mantener coherencia visual."

    def match_colors(self, video, reference, strength, blend_frames=0, mode="decay", source_frames=1):
        if strength <= 0 or video.shape[0] == 0 or reference.shape[0] == 0:
            return (video,)

        if reference.device != video.device or reference.dtype != video.dtype:
            reference = reference.to(device=video.device, dtype=video.dtype)

        ref_flat = reference.reshape(-1, reference.shape[-1])
        ref_var, ref_mean = torch.var_mean(ref_flat, dim=0, correction=0)
        ref_std = ref_var.sqrt().clamp_(min=0.01).reshape(1, 1, 1, -1)
        ref_mean = ref_mean.reshape(1, 1, 1, -1)

        if mode in ("constant", "fade_out"):
            src = video[: max(1, min(source_frames, video.shape[0]))]
            src_flat = src.reshape(-1, src.shape[-1])
            src_var, src_mean = torch.var_mean(src_flat, dim=0, correction=0)
            src_std = src_var.sqrt().clamp_(min=0.01).reshape(1, 1, 1, -1)
            src_mean = src_mean.reshape(1, 1, 1, -1)

            r = ref_std / src_std
            shift = ref_mean - src_mean * r
            if mode == "fade_out":
                if video.shape[0] == 1:
                    weight = video.new_zeros((1, 1, 1, 1))
                else:
                    weight = torch.linspace(
                        strength, 0.0, video.shape[0], device=video.device, dtype=video.dtype
                    ).view(-1, 1, 1, 1)
            else:
                weight = strength
            eff_scale = 1.0 + weight * (r - 1.0)
            eff_shift = weight * shift
            return (torch.addcmul(eff_shift, video, eff_scale).clamp_(0.0, 1.0),)

        vid_var, vid_mean = torch.var_mean(video, dim=(1, 2), keepdim=True, correction=0)
        vid_std = vid_var.sqrt().clamp_(min=0.01)

        r = ref_std / vid_std
        shift = ref_mean - vid_mean * r

        if blend_frames > 0 and blend_frames < video.shape[0]:
            weight = torch.zeros((video.shape[0], 1, 1, 1), device=video.device, dtype=video.dtype)
            weight[:blend_frames, 0, 0, 0] = torch.linspace(
                strength, 0.0, blend_frames, device=video.device, dtype=video.dtype
            )
        else:
            weight = strength

        eff_scale = 1.0 + weight * (r - 1.0)
        eff_shift = weight * shift
        return (torch.addcmul(eff_shift, video, eff_scale).clamp_(0.0, 1.0),)


class VideoCrossFadeTransition:
    """
    Crea una transición por fundido/crossfade entre dos secciones de vídeo, con suavizado opcional en la costura.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "video_a": ("IMAGE",),
                "video_b": ("IMAGE",),
                "transition_frames": (
                    "INT",
                    {
                        "default": 12,
                        "min": 1,
                        "max": 60,
                        "tooltip": "Número de frames para la transición.",
                    },
                ),
                "blend_mode": (
                    ["crossfade", "fade_to_black", "fade_to_white", "dissolve"],
                    {"default": "crossfade"},
                ),
                "include_overlap": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "tooltip": "Si es True, conserva todos los frames de solape.",
                    },
                ),
            },
            "optional": {
                "seam_smooth_strength": (
                    "FLOAT",
                    {
                        "default": 0.0,
                        "min": 0.0,
                        "max": 1.0,
                        "step": 0.05,
                        "tooltip": "Suavizado temporal simétrico alrededor de la unión.",
                    },
                ),
                "seam_smooth_frames": (
                    "INT",
                    {
                        "default": 4,
                        "min": 1,
                        "max": 30,
                        "tooltip": "Frames a cada lado de la unión afectados por el suavizado.",
                    },
                ),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "crossfade"
    CATEGORY = "LTXWeb/video"
    DESCRIPTION = "Une dos secciones de vídeo con transición y suavizado de costura."

    def crossfade(
        self,
        video_a,
        video_b,
        transition_frames,
        blend_mode,
        include_overlap=False,
        seam_smooth_strength=0.0,
        seam_smooth_frames=4,
    ):
        frames_a = video_a.shape[0]
        frames_b = video_b.shape[0]
        if frames_a == 0:
            return (video_b,)
        if frames_b == 0:
            return (video_a,)

        if video_a.shape[1:] != video_b.shape[1:]:
            raise ValueError(
                f"VideoCrossFadeTransition shape mismatch: video_a={tuple(video_a.shape[1:])}, video_b={tuple(video_b.shape[1:])}"
            )

        if video_b.device != video_a.device or video_b.dtype != video_a.dtype:
            video_b = video_b.to(device=video_a.device, dtype=video_a.dtype)

        trans = max(0, min(transition_frames, frames_a, frames_b))
        h, w, c = video_a.shape[1], video_a.shape[2], video_a.shape[3]

        if trans == 0:
            result = torch.cat([video_a, video_b], dim=0)
            if seam_smooth_strength > 0:
                result = self._smooth_seam(result, frames_a, seam_smooth_strength, seam_smooth_frames)
            return (result,)

        output_frames = (frames_a + frames_b) if include_overlap else (frames_a + frames_b - trans)
        result = torch.empty((output_frames, h, w, c), dtype=video_a.dtype, device=video_a.device)

        if include_overlap:
            result[:frames_a] = video_a
            result[frames_a:] = video_b
            trans_start = frames_a - trans
        else:
            trans_start = frames_a - trans
            if trans_start > 0:
                result[:trans_start] = video_a[:trans_start]
            if frames_b > trans:
                result[trans_start + trans :] = video_b[trans:]

        va = video_a[frames_a - trans : frames_a]
        vb = video_b[:trans]
        out_slice = result[trans_start : trans_start + trans]
        t_flat = torch.arange(trans, device=video_a.device, dtype=video_a.dtype) / trans

        if blend_mode == "crossfade":
            t = t_flat.view(trans, 1, 1, 1)
            out_slice.copy_(va).lerp_(vb, t)
        elif blend_mode == "fade_to_black":
            first_half = t_flat < 0.5
            second_half = ~first_half
            if first_half.any():
                w_a = (1.0 - t_flat[first_half] * 2.0).view(-1, 1, 1, 1)
                out_slice[first_half] = va[first_half] * w_a
            if second_half.any():
                w_b = ((t_flat[second_half] - 0.5) * 2.0).view(-1, 1, 1, 1)
                out_slice[second_half] = vb[second_half] * w_b
        elif blend_mode == "fade_to_white":
            first_half = t_flat < 0.5
            second_half = ~first_half
            if first_half.any():
                alpha = (t_flat[first_half] * 2.0).view(-1, 1, 1, 1)
                out_slice[first_half] = va[first_half] * (1.0 - alpha) + alpha
            if second_half.any():
                beta = ((t_flat[second_half] - 0.5) * 2.0).view(-1, 1, 1, 1)
                out_slice[second_half] = (1.0 - beta) + vb[second_half] * beta
        elif blend_mode == "dissolve":
            t = t_flat.view(trans, 1, 1, 1)
            mask = torch.rand((trans, h, w, c), device=video_a.device, dtype=video_a.dtype) < t
            torch.where(mask, vb, va, out=out_slice)
        else:
            out_slice.copy_(va)

        if seam_smooth_strength > 0:
            result = self._smooth_seam(result, frames_a, seam_smooth_strength, seam_smooth_frames)

        return (result,)

    @staticmethod
    def _smooth_seam(video, seam, strength, radius):
        """Suaviza los frames próximos a 'seam' mezclando vecinos con decaimiento lineal."""
        frames = video.shape[0]
        lo = max(1, seam - radius)
        hi = min(frames - 1, seam + radius)
        if lo >= hi:
            return video
        window = video[lo - 1 : hi + 1].clone()
        count = hi - lo
        idx = torch.arange(lo, hi, device=video.device, dtype=video.dtype)
        dist = (idx + 0.5 - seam).abs()
        w = (strength * 0.5 * (1.0 - dist / (radius + 0.5)).clamp_(min=0.0)).view(-1, 1, 1, 1)
        nbr_avg = (window[0:count] + window[2 : count + 2]) * 0.5
        video[lo:hi] = window[1 : count + 1] * (1.0 - w) + nbr_avg * w
        return video


class AudioCrossFade:
    """
    Mezcla con crossfade dos pistas de audio en la zona de solape manteniendo sincronía con el vídeo.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "audio_a": ("AUDIO",),
                "audio_b": ("AUDIO",),
                "crossfade_samples": (
                    "INT",
                    {
                        "default": 882,
                        "min": 1,
                        "max": 88200,
                        "tooltip": "Muestras de audio para crossfade (882 ≈ 20 ms a 44.1 kHz).",
                    },
                ),
            },
            "optional": {
                "crossfade_seconds": (
                    "FLOAT",
                    {
                        "default": 0.0,
                        "min": 0.0,
                        "max": 10.0,
                        "step": 0.001,
                        "tooltip": "Si > 0, reemplaza crossfade_samples usando el sample_rate real.",
                    },
                ),
                "trim_b_seconds": (
                    "FLOAT",
                    {
                        "default": 0.0,
                        "min": 0.0,
                        "max": 10.0,
                        "step": 0.001,
                        "tooltip": "Segundos recortados al inicio de audio_b antes del crossfade.",
                    },
                ),
            },
        }

    RETURN_TYPES = ("AUDIO",)
    FUNCTION = "crossfade"
    CATEGORY = "LTXWeb/audio"
    DESCRIPTION = "Crossfade sincronizado entre dos pistas de audio."

    def crossfade(self, audio_a, audio_b, crossfade_samples, crossfade_seconds=0.0, trim_b_seconds=0.0):
        sample_rate = audio_a.get("sample_rate", 44100) if isinstance(audio_a, dict) else 44100
        sample_rate_b = audio_b.get("sample_rate", sample_rate) if isinstance(audio_b, dict) else sample_rate
        if crossfade_seconds > 0:
            crossfade_samples = max(1, int(round(crossfade_seconds * sample_rate)))
        if crossfade_samples <= 0:
            return (audio_a,)

        waveform_a = audio_a.get("waveform", audio_a) if isinstance(audio_a, dict) else audio_a
        waveform_b = audio_b.get("waveform", audio_b) if isinstance(audio_b, dict) else audio_b

        was_3d = waveform_a.dim() == 3 or waveform_b.dim() == 3

        if waveform_a.dim() == 3:
            waveform_a = waveform_a[0]
        elif waveform_a.dim() == 1:
            waveform_a = waveform_a.unsqueeze(0)

        if waveform_b.dim() == 3:
            waveform_b = waveform_b[0]
        elif waveform_b.dim() == 1:
            waveform_b = waveform_b.unsqueeze(0)

        if waveform_b.device != waveform_a.device or waveform_b.dtype != waveform_a.dtype:
            waveform_b = waveform_b.to(device=waveform_a.device, dtype=waveform_a.dtype)

        if (
            sample_rate_b != sample_rate
            and sample_rate_b > 0
            and sample_rate > 0
            and waveform_b.shape[-1] > 0
        ):
            target_len = max(1, int(round(waveform_b.shape[-1] * sample_rate / sample_rate_b)))
            logger.info(
                "[AudioCrossFade] Remuestreando audio_b de %s Hz a %s Hz (%s -> %s muestras)",
                sample_rate_b,
                sample_rate,
                waveform_b.shape[-1],
                target_len,
            )
            waveform_b = torch.nn.functional.interpolate(
                waveform_b.unsqueeze(0),
                size=target_len,
                mode="linear",
                align_corners=False,
            ).squeeze(0)

        if waveform_a.shape[-1] == 0:
            return (audio_b,)
        if waveform_b.shape[-1] == 0:
            return (audio_a,)

        trim = int(round(trim_b_seconds * sample_rate))
        if trim > 0 and waveform_b.shape[-1] > 1:
            trim = min(trim, waveform_b.shape[-1] - 1)
            waveform_b = waveform_b[:, trim:]

        samples_a = waveform_a.shape[-1]
        samples_b = waveform_b.shape[-1]
        crossfade = min(crossfade_samples, samples_a, samples_b)

        if crossfade <= 0:
            return (audio_a,)

        num_channels_a = waveform_a.shape[0]
        num_channels_b = waveform_b.shape[0]
        output_channels = max(num_channels_a, num_channels_b)

        if num_channels_a < output_channels:
            repeats = (output_channels + num_channels_a - 1) // num_channels_a
            waveform_a = waveform_a.repeat(repeats, 1)[:output_channels]
        if num_channels_b < output_channels:
            repeats = (output_channels + num_channels_b - 1) // num_channels_b
            waveform_b = waveform_b.repeat(repeats, 1)[:output_channels]

        non_overlap_a = samples_a - crossfade
        total_samples = samples_a + samples_b - crossfade

        result = torch.zeros(
            (output_channels, total_samples),
            dtype=waveform_a.dtype,
            device=waveform_a.device,
        )

        result[:, :non_overlap_a] = waveform_a[:, :non_overlap_a]

        fade_out = torch.linspace(1.0, 0.0, crossfade, dtype=waveform_a.dtype, device=waveform_a.device)
        fade_in = torch.linspace(0.0, 1.0, crossfade, dtype=waveform_b.dtype, device=waveform_b.device)

        result[:, non_overlap_a:samples_a] = (
            waveform_a[:, non_overlap_a:] * fade_out.unsqueeze(0)
            + waveform_b[:, :crossfade] * fade_in.unsqueeze(0)
        )

        result[:, samples_a:] = waveform_b[:, crossfade:]

        if was_3d:
            result = result.unsqueeze(0)

        if isinstance(audio_a, dict):
            return ({"waveform": result, "sample_rate": sample_rate},)
        return (result,)


class VideoCacheCleanup:
    """
    Libera modelos en caché (VRAM/DynamicVRAM) y ejecuta gc + limpieza CUDA entre secciones o antes del post-proceso.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
            },
            "optional": {
                "unload_models": (
                    "BOOLEAN",
                    {
                        "default": True,
                        "tooltip": "Descargar modelos cacheados de VRAM.",
                    },
                ),
                "free_memory": (
                    "BOOLEAN",
                    {
                        "default": True,
                        "tooltip": "Liberar RAM del sistema (gc) y caché CUDA.",
                    },
                ),
                "only_if_dynamic": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "tooltip": "Si es True, descarga solo cuando hay modelos dinámicos (comfy-aimdo) cargados.",
                    },
                ),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "cleanup"
    CATEGORY = "LTXWeb/video"
    DESCRIPTION = "Limpia cachés de modelos y memoria CUDA tras procesar secciones de vídeo."

    def cleanup(self, images, unload_models=True, free_memory=True, only_if_dynamic=False):
        if unload_models:
            try:
                import comfy.model_management as mm

                should_unload = True
                if only_if_dynamic:
                    loaded = getattr(mm, "current_loaded_models", None) or []
                    should_unload = any(
                        getattr(lm, "model", None) is not None
                        and callable(getattr(lm.model, "is_dynamic", None))
                        and lm.model.is_dynamic()
                        for lm in loaded
                    )
                if should_unload:
                    mm.unload_all_models()
                    mm.cleanup_models()
            except Exception as e:
                logger.warning("[VideoCacheCleanup] fallo en unload_models: %s", e)

        if free_memory:
            try:
                import gc

                gc.collect()
                try:
                    import comfy.model_management as mm

                    mm.soft_empty_cache()
                except Exception:
                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
            except Exception as e:
                logger.warning("[VideoCacheCleanup] fallo en free_memory: %s", e)

        return (images,)


NODE_CLASS_MAPPINGS = {
    "VideoColorMatch": VideoColorMatch,
    "VideoCrossFadeTransition": VideoCrossFadeTransition,
    "AudioCrossFade": AudioCrossFade,
    "VideoCacheCleanup": VideoCacheCleanup,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "VideoColorMatch": "Video Color Match (LTXWeb/SwarmUI)",
    "VideoCrossFadeTransition": "Video CrossFade Transition (LTXWeb/SwarmUI)",
    "AudioCrossFade": "Audio CrossFade (LTXWeb/SwarmUI)",
    "VideoCacheCleanup": "Video Cache Cleanup (LTXWeb/SwarmUI)",
}
