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


SCENE_M = ("Waist-up medium shot of {who}, standing in a bright, plain classroom; the right edge of a large white "
           "whiteboard is on the left side of the picture. ")
COMMON_M = ("Natural, relaxed, realistic human motion at normal speed, natural blinks and breathing. He stays on the "
            "same spot, framed from the waist up. At the end he is back in the same relaxed pose as at the start, "
            "facing the camera. Same person, same face, same clothes, same classroom, static locked-off camera, no "
            "camera movement, no zoom, no cuts, photorealistic, real video.")
CLIPS_M = {
    "m_talk_still": "He talks calmly to the camera, explaining something, keeping his head mostly still and his gaze on "
                    "the camera, with small relaxed hand gestures at waist height.",
    "m_talk_move": "He explains something to the camera with an engaged, friendly face, nodding and tilting his head a "
                   "little as he talks, eyebrows moving naturally, with open-palm gestures at chest height.",
    "m_listen": "He listens attentively to a student in front of him, nodding slowly a few times with a slight "
                "friendly smile, hands relaxed.",
    "m_greet": "He greets the student warmly with a genuine smile and a small welcoming open-hand gesture, then "
               "relaxes.",
    "m_ask": "He asks the student a question: eyebrows raised, head tilted slightly forward, both palms open "
             "toward the camera, waiting for the answer with an encouraging look.",
    "m_encourage": "He encourages the student: a warm smile, a small nod, and his right hand placed lightly on his "
                   "chest, saying well done.",
    "m_count": "He lists points on his fingers at chest height, counting one, two, three, looking at the camera.",
    "m_think": "He pauses to think, looks up and slightly to the side for a moment, a hand briefly at his chin, then "
               "looks back at the camera.",
    "m_idle": "He stands relaxed, breathing calmly, blinking, a small weight shift, looking at the camera.",
}


# 5 Dec: waist-up teacher from the REAL photo (plain light-grey studio wall), for the AVTR-1 face. Lightning overacted
# before, so every prompt asks for calm, small, natural motion and a closed mouth (the face layer does the talking).
WHO_B = "a man with short black hair, wearing an open navy blue blazer over a beige crew-neck T-shirt"
SCENE_B = ("Real video, waist-up medium shot of {who}, standing in front of a plain light grey studio wall, facing "
           "the camera, soft even studio light. ")
COMMON_B = ("Calm, natural, subtle and unhurried movement at normal speed, small natural head motion, natural blinks "
            "and breathing. His lips stay closed and relaxed, he does not talk. He stays on the same spot. At the end "
            "he is back in exactly the same relaxed pose as at the start, hands resting together in front of his "
            "waist, facing the camera. Same person, same face, same clothes, same plain wall, static locked-off "
            "camera, no camera movement, no zoom, no cuts, photorealistic.")
NEGATIVE_B = (NEGATIVE + ", talking, speaking, mouth moving, open mouth, lip movement, exaggerated gestures, fast "
              "movement, big arm movements, dramatic acting, waving, jumping, leaning out of frame, hands out of frame, "
              "deformed hands, blurry hands")
CLIPS_B = {
    "b_explain": "He calmly explains something to the viewer with small, natural hand gestures in front of his chest, "
                 "palms slightly open, then his hands come back to rest together in front of his waist.",
    "b_explain2": "He makes a gentle open-palm gesture with both hands at chest height as if offering an idea, nods "
                  "slightly once, then lowers his hands back to rest together in front of his waist.",
    "b_count": "He calmly counts on the fingers of his left hand at chest height with his right index finger, one, "
               "two, three, looking at the camera, then lowers his hands to rest together in front of his waist.",
    "b_idle": "He stands still and relaxed, breathing calmly, blinking, a very small shift of his weight, hands "
              "resting together in front of his waist, looking at the camera.",
    "b_idle2": "He stands relaxed, shifts his weight slowly from one leg to the other, his shoulders move a little "
               "as he breathes, hands loosely together in front of his waist, looking at the camera.",
    "b_point_left": "He makes a light, relaxed gesture with his right hand toward the empty space on the left side of "
                    "the frame, as if showing something on a screen beside him, glances briefly in that direction, "
                    "then looks back at the camera and brings his hand back to rest in front of his waist.",
}


# v2 (owner fix list): Lightning runs at CFG 1 (the negative prompt does little), so everything goes into the
# positive prompt: eyes open and relaxed, lips closed, a still head, hands always fully in the picture.
COMMON_B2 = ("Calm, natural, subtle and unhurried movement at normal speed. His head stays almost still, turning "
             "only very slightly. His eyes stay open, relaxed and looking at the camera, with only a rare natural "
             "blink; no squinting, no frowning. His lips stay closed and relaxed, he does not talk. Both hands and "
             "arms stay fully inside the picture at all times, every hand clearly visible with five fingers. He "
             "stays on the same spot. At the end he is back in exactly the same relaxed pose as at the start, hands "
             "resting together in front of his waist, facing the camera. Same person, same face, same clothes, "
             "evenly lit plain light grey wall with no shadows on it, static locked-off camera, no camera movement, "
             "no zoom, no cuts, photorealistic, sharp, in focus.")
CLIPS_B2 = {
    "b2_explain": "He calmly explains something to the viewer with small, natural hand gestures in front of his "
                  "chest, palms slightly open, then his hands come back to rest together in front of his waist.",
    "b2_explain2": "He makes a gentle open-palm gesture with both hands at chest height, close to his body, as if "
                   "offering an idea, nods slightly once, then lowers his hands back to rest together in front of "
                   "his waist.",
    "b2_count": "He raises his left hand to chest height and counts on it with his right index finger, one, two, "
                "three, slowly and clearly; only these two hands, each fully visible, then he lowers both hands to "
                "rest together in front of his waist.",
    "b2_idle": "He stands still and relaxed, breathing calmly, a very small shift of his weight, hands resting "
               "together in front of his waist, looking at the camera.",
    "b2_idle2": "He stands relaxed, shifts his weight slowly from one leg to the other, his shoulders move a little "
                "as he breathes, hands loosely together in front of his waist, looking at the camera.",
    "b2_point_left": "He lifts his right hand to chest height and makes a light, open-palm gesture toward the empty "
                     "wall on the left side of the picture, his hand staying well inside the picture, as if showing "
                     "something on a screen beside him; his head turns only slightly toward it and his eyes stay "
                     "open, then he looks back at the camera and brings his hand back to rest in front of his waist.",
}


# 6 Dec, gesture library: 8 named gestures, 65 frames (4 s), each starts and ends on the start frame (FLF). Calm,
# small, purposeful hand motion; the head keeps facing the camera in EVERY clip (Wan turned it ~25-45 deg in v2).
COMMON_B3 = ("Calm, natural and unhurried movement at normal speed, small and purposeful hand motion close to his "
             "body. His head stays still and keeps facing the camera the whole time; he keeps looking straight into "
             "the lens; only his arms and hands move. His eyes stay open and relaxed, with only a rare natural blink; "
             "no squinting, no frowning. His lips stay closed and relaxed, he does not talk. Both hands stay fully "
             "inside the picture at all times, solid and clearly visible with five fingers, never blurred. He stays "
             "on the same spot. At the end he is back in exactly the same relaxed pose as at the start, hands "
             "resting together in front of his waist. Same person, same face, same clothes, evenly lit plain light "
             "grey wall with no shadows on it, static locked-off camera, no camera movement, no zoom, no cuts, "
             "photorealistic, sharp, in focus.")
CLIPS_B3 = {
    "g_listen": "He stands still and listens attentively to someone, relaxed, breathing calmly, a very small nod, "
                "hands resting together in front of his waist.",
    "g_explain": "He calmly explains something with one small, gentle open-palm gesture of both hands in front of "
                 "his chest, close to his body, then his hands come back to rest together in front of his waist.",
    "g_emphasis": "He makes one firm, small downward beat with his right hand at chest height, palm down, to stress "
                  "an important point, his left hand staying at his waist, then he brings his right hand back to "
                  "rest together with the left in front of his waist.",
    "g_count": "He raises his right hand to chest height in front of his body and counts on his fingers slowly and "
               "clearly: first one finger up, then two fingers, then three fingers, palm facing the camera, his left "
               "hand staying at his waist; then he lowers his right hand back to rest together with the left in "
               "front of his waist.",
    "g_point": "He raises his right arm and points with his open right hand toward the empty wall on the left side "
               "of the picture at chest height, as if showing something on a board beside him, his hand staying well "
               "inside the picture; his head does not turn, he keeps facing and looking at the camera; then he "
               "brings his hand back to rest in front of his waist.",
    "g_ask": "He asks the viewer a question: he opens both hands slightly toward the camera at waist height, palms "
             "up, and tilts his head a tiny bit, still facing the camera, waiting for an answer; then his hands come "
             "back to rest together in front of his waist.",
    "g_praise": "He gives a warm, approving gesture: he raises his right hand to chest height with a small thumbs-up "
                "toward the camera and a slight nod, still facing the camera, then lowers his hand back to rest "
                "together with the left in front of his waist.",
    "g_encourage": "He gives a gentle, reassuring gesture: both hands open slightly forward at waist height, palms "
                   "up, a small calm nod, still facing the camera, then his hands come back to rest together in "
                   "front of his waist.",
}


def prompt_for(clip):
    if clip in CLIPS_B3:
        return SCENE_B.format(who=WHO_B) + CLIPS_B3[clip] + " " + COMMON_B3
    if clip in CLIPS_B2:
        return SCENE_B.format(who=WHO_B) + CLIPS_B2[clip] + " " + COMMON_B2
    if clip in CLIPS_B:
        return SCENE_B.format(who=WHO_B) + CLIPS_B[clip] + " " + COMMON_B
    if clip in CLIPS_M:
        return SCENE_M.format(who=WHO) + CLIPS_M[clip] + " " + COMMON_M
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


# ------------------------------------------------------------------------------------------------ A14B
A14B_ID, A14B_REV = "Wan-AI/Wan2.2-I2V-A14B-Diffusers", "596658fd9ca6b7b71d5057529bbf319ecbc61d74"
LIGHT_ID, LIGHT_REV = "lightx2v/Wan2.2-Lightning", "18bccf8884ec0a078eed79785eb4ef13ea16ce1e"
LIGHT_DIR = "Wan2.2-I2V-A14B-4steps-lora-rank64-Seko-V1"
A14B_FPS = 16


class WanBig:
    """Wan 2.2 I2V-A14B (two 14B experts) + the Wan2.2-Lightning 4-step LoRAs (high / low noise), CFG 1."""

    def __init__(self, lightning=True, offload=True, path=None, fused=False):
        import torch
        from diffusers import WanImageToVideoPipeline
        from huggingface_hub import snapshot_download

        path = path or snapshot_download(A14B_ID, revision=A14B_REV, local_files_only=True)
        self.pipe = WanImageToVideoPipeline.from_pretrained(path, torch_dtype=torch.bfloat16)
        self.lightning = lightning
        if lightning and not fused:
            lp = snapshot_download(LIGHT_ID, revision=LIGHT_REV, local_files_only=True)
            self.pipe.load_lora_weights(f"{lp}/{LIGHT_DIR}", weight_name="high_noise_model.safetensors",
                                        adapter_name="light")
            self.pipe.load_lora_weights(f"{lp}/{LIGHT_DIR}", weight_name="low_noise_model.safetensors",
                                        adapter_name="light_2", load_into_transformer_2=True)
            self.pipe.set_adapters(["light", "light_2"], adapter_weights=[1.0, 1.0])
            self.pipe.fuse_lora(components=["transformer", "transformer_2"], lora_scale=1.0)
            self.pipe.unload_lora_weights()
        if offload:
            self.pipe.enable_model_cpu_offload()
        else:
            self.pipe.to("cuda")
        self.torch = torch

    def gen(self, img, prompt, seed, w, h, frames=81, steps=4, guidance=1.0, negative=NEGATIVE, last=None):
        torch = self.torch
        kw = dict(guidance_scale=guidance, guidance_scale_2=guidance) if self.lightning else dict(
            guidance_scale=3.5, guidance_scale_2=3.5)
        if not self.lightning:
            steps = max(steps, 40)
        if last is not None:  # first-last-frame: the clip ends on this image (diffusers Wan I2V `last_image`)
            kw["last_image"] = last
        out = self.pipe(image=img, prompt=prompt, negative_prompt=negative, height=h, width=w, num_frames=frames,
                        num_inference_steps=steps, output_type="np",
                        generator=torch.Generator("cuda").manual_seed(int(seed)), **kw).frames[0]
        return (np.clip(out, 0, 1) * 255).round().astype(np.uint8)


def retime(frames, src_fps, dst_fps, device="cuda"):
    """Motion-compensated frame-rate conversion (RAFT bidirectional flow, occlusion-weighted blend)."""
    import torch
    import torch.nn.functional as F
    from torchvision.models.optical_flow import Raft_Large_Weights, raft_large

    raft = raft_large(weights=Raft_Large_Weights.DEFAULT).eval().to(device)
    n, H, W = frames.shape[:3]
    gy, gx = torch.meshgrid(torch.arange(H, device=device), torch.arange(W, device=device), indexing="ij")

    def T(a):
        return torch.from_numpy(a).to(device).permute(2, 0, 1)[None].float() / 127.5 - 1

    def warp(img, f):
        x = (gx + f[0, 0]) / (W - 1) * 2 - 1
        y = (gy + f[0, 1]) / (H - 1) * 2 - 1
        return F.grid_sample(img, torch.stack([x, y], -1)[None], mode="bilinear", padding_mode="border",
                             align_corners=True)

    n_out = int(np.floor((n - 1) / src_fps * dst_fps)) + 1
    out = np.zeros((n_out, H, W, 3), np.uint8)
    cache = {}
    with torch.no_grad():
        for k in range(n_out):
            pos = k * src_fps / dst_fps
            i = int(np.floor(pos))
            w = pos - i
            if w < 0.02 or i >= n - 1:
                out[k] = frames[min(i, n - 1)]
                continue
            if i not in cache:
                cache.clear()
                a, b = T(frames[i]), T(frames[i + 1])
                fab = raft(a, b, num_flow_updates=12)[-1]
                fba = raft(b, a, num_flow_updates=12)[-1]
                cache[i] = (a, b, fab, fba)
            a, b, fab, fba = cache[i]
            aw, bw = warp(a, -w * fab), warp(b, -(1 - w) * fba)
            # occlusion: forward-backward consistency of each flow at the warped positions
            ea = (fab + warp(fba, fab)).norm(dim=1, keepdim=True)
            eb = (fba + warp(fab, fba)).norm(dim=1, keepdim=True)
            ca, cb = torch.exp(-warp(ea, -w * fab)), torch.exp(-warp(eb, -(1 - w) * fba))
            wa, wb = (1 - w) * ca, w * cb
            I = (wa * aw + wb * bw) / (wa + wb + 1e-6)
            out[k] = ((I[0].permute(1, 2, 0).clamp(-1, 1) + 1) * 127.5).round().byte().cpu().numpy()
    return out


# 5 Dec, character factory: the same gesture prompts for any new character (who = "a man" / "a woman"; the first
# frame shows the rest); pronouns follow the character.
def prompt_for_char(clip, she=False):
    import re
    who = ("a woman" if she else "a man") + ", the same person, clothes and hair as in the first frame"
    p = SCENE_B.format(who=who) + CLIPS_B3[clip] + " " + COMMON_B3
    if she:
        for a, b in ((r"\bHe\b", "She"), (r"\bhe\b", "she"), (r"\bHis\b", "Her"), (r"\bhis\b", "her"),
                     (r"\bhim\b", "her"), (r"\bhimself\b", "herself")):
            p = re.sub(a, b, p)
    return p
