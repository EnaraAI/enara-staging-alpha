"""Wan 2.2 TI2V-5B clips from the start frame, with an optional last-frame anchor.

TI2V-5B conditions on the first frame by keeping its clean latent and giving its tokens timestep 0
(diffusers `expand_timesteps`). `last=True` does the same for the LAST latent frame, with the start frame encoded
as a static 5-frame clip (latent index 1 = a 4-frame chunk, the statistics a non-first latent has), so every clip
ends in the start pose. The model was not trained for this; the dry run compares it with the plain I2V."""
import numpy as np

WAN_ID, WAN_REV = "Wan-AI/Wan2.2-TI2V-5B-Diffusers", "b8fff7315c768468a5333511427288870b2e9635"
FPS = 24

WHO = ("A man teacher with short black hair, wearing a navy blazer over a cream crew-neck T-shirt, dark navy "
       "trousers and black shoes")
SCENE = ("{who} stands in a bright, plain classroom, to the right of a large white whiteboard that is on the left "
         "side of the picture, on his right side. ")
COMMON = ("Natural, relaxed, realistic human motion at normal speed. He stays on the same spot with his feet planted, "
          "the whole body visible from head to feet. At the end he is back in the same relaxed standing pose as at "
          "the start, arms hanging at his sides, facing the camera. Same person, same face, same clothes, same "
          "classroom, static locked-off camera, no camera movement, no zoom, no cuts, photorealistic, real video.")
NEGATIVE = ("different person, identity change, changing face, face morphing, changing clothes, distorted body, extra "
            "limbs, extra arms, extra hands, extra fingers, missing hands, fused fingers, extra people, second person, "
            "props, objects in hands, pen, marker, writing on the board, touching the whiteboard, walking, stepping "
            "away, leaving, cropped feet, cut off head, out of frame, camera movement, zoom in, zoom out, panning, "
            "camera shake, cut, scene change, background change, text, watermark, logo, subtitles, harsh shadows, "
            "blurry, low quality, flicker, static image, frozen frame, cartoon, 3d render, CGI, T-pose, stiff")
CLIPS = {
    "idle_a": "He stands relaxed and calm, arms hanging loosely at his sides, slowly shifting his weight from one leg "
              "to the other, breathing calmly, blinking naturally, small natural movements.",
    "idle_b": "He stands relaxed, arms at his sides, shifts his weight slightly, glances briefly toward the "
              "whiteboard and back to the camera, breathing naturally.",
    "talk_calm": "He talks calmly to the camera, explaining something, with small relaxed hand gestures at waist "
                 "height, the hands coming back to rest at his sides between gestures.",
    "talk_explain": "He explains something to the camera with natural open-palm hand gestures at chest height, both "
                    "hands moving as he talks, a friendly engaged expression, then he lowers his hands to his sides.",
    "talk_emph": "He talks to the camera with energy and emphasis: a firm beat gesture with his right hand on the key "
                 "words, then both hands open outward, then he relaxes and lowers his hands to his sides.",
    "talk_count": "He explains the steps to the camera, counting on the fingers of his hands at chest height and "
                  "nodding slightly as he talks, then lowers his hands to his sides.",
    "point_left": "He turns his upper body to his right toward the whiteboard and points with his right arm "
                  "stretched out toward the far left end of the whiteboard, at the upper part of the board, without "
                  "touching it, looks at that spot and holds the point for a moment, then turns back to the camera "
                  "and lowers his arm to his side.",
    "point_mid": "He turns a little to his right toward the whiteboard and points with his right arm toward the "
                 "middle of the whiteboard, at chest height, without touching it, holds the point for a moment, then "
                 "looks back at the camera and lowers the arm to his side.",
    "point_right": "He turns a little to his right and points with his right hand at the nearest part of the "
                   "whiteboard just beside him, at chest height, without touching it, holds the point, then looks "
                   "back at the camera and lowers the arm to his side.",
    "turn": "He turns his head and shoulders to his right to look at the whiteboard for a moment as if reading it, "
            "then turns back to face the camera.",
    "listen": "He listens attentively to a student in front of him, nodding slowly a few times, hands relaxed at "
              "his sides, with a slight friendly smile.",
    "think": "He pauses to think, raises his right hand to his chin, looks up and to the side for a moment, then "
             "lowers the hand to his side and looks back at the camera.",
    "handover": "He invites the student to try: he turns slightly to his right and presents the nearby part of the "
                "whiteboard with the open palm of his right hand, arm extended in a welcoming gesture, looks at the "
                "camera with an encouraging smile, then lowers his arm to his side.",
}


def prompt_for(clip):
    return SCENE.format(who=WHO) + CLIPS[clip] + " " + COMMON


class WanGen:
    def __init__(self):
        import torch
        from diffusers import AutoencoderKLWan, WanImageToVideoPipeline
        from huggingface_hub import snapshot_download

        path = snapshot_download(WAN_ID, revision=WAN_REV, local_files_only=True)
        vae = AutoencoderKLWan.from_pretrained(path, subfolder="vae", torch_dtype=torch.float32)
        self.pipe = WanImageToVideoPipeline.from_pretrained(path, vae=vae, torch_dtype=torch.bfloat16).to("cuda")
        self.torch = torch
        self._last = None
        orig = self.pipe.prepare_latents

        def prepare_latents(*a, **k):
            latents, cond, mask = orig(*a, **k)
            if self._last is None:
                return latents, cond, mask
            T = latents.shape[2]
            cond = cond.repeat(1, 1, T, 1, 1)
            cond[:, :, -1] = self._last.to(cond.dtype)
            mask = mask.clone()
            mask[:, :, -1] = 0
            return latents, cond, mask

        self.pipe.prepare_latents = prepare_latents

    def _encode_static(self, img, w, h):
        """Latent of the image held still for 5 frames; index 1 = the 4-frame chunk latent (normalised)."""
        torch = self.torch
        from diffusers.pipelines.wan.pipeline_wan_i2v import retrieve_latents

        vae = self.pipe.vae
        x = self.pipe.video_processor.preprocess(img, height=h, width=w).to("cuda", torch.float32)
        x = x.unsqueeze(2).repeat(1, 1, 5, 1, 1)
        lat = retrieve_latents(vae.encode(x), sample_mode="argmax")
        mean = torch.tensor(vae.config.latents_mean).view(1, -1, 1, 1, 1).to(lat)
        std = 1.0 / torch.tensor(vae.config.latents_std).view(1, -1, 1, 1, 1).to(lat)
        return ((lat - mean) * std)[:, :, 1]

    def gen(self, img, prompt, seed, w, h, frames=121, steps=50, guidance=5.0, last=False, negative=NEGATIVE):
        torch = self.torch
        with torch.no_grad():
            self._last = self._encode_static(img, w, h).to(torch.bfloat16) if last else None
        out = self.pipe(image=img, prompt=prompt, negative_prompt=negative, height=h, width=w, num_frames=frames,
                        num_inference_steps=steps, guidance_scale=guidance, output_type="np",
                        generator=torch.Generator("cuda").manual_seed(int(seed))).frames[0]
        self._last = None
        return (np.clip(out, 0, 1) * 255).round().astype(np.uint8)
