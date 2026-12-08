"""The ALLaM-7B base for mishkat-allam, downloaded from Hugging Face straight into the new workspace's mishkat-7b-hf volume,
at the revision the service pins, in the layout it reads (HF_HOME=/hf/ft). CPU only."""
import modal

MODEL, REV = "humain-ai/ALLaM-7B-Instruct-preview", "a28dd1e67420cde72d3629c8633a974cf7d9c366"
app = modal.App("move-hfget")
vol = modal.Volume.from_name("mishkat-7b-hf", create_if_missing=True)
img = modal.Image.debian_slim(python_version="3.11").pip_install("huggingface_hub==0.30.2", "hf_transfer==0.1.9").env(
    {"HF_HOME": "/hf/ft", "HF_HUB_ENABLE_HF_TRANSFER": "1"})


@app.function(image=img, volumes={"/hf": vol}, cpu=2, memory=4096, timeout=3600)
def get() -> dict:
    import os
    from huggingface_hub import snapshot_download
    p = snapshot_download(MODEL, revision=REV, ignore_patterns=["original/*", "*.pth", "*.bin", "*.gguf"])
    vol.commit()
    fs = sorted(os.listdir(p))
    return {"n_files": len(fs), "safetensors": sum(f.endswith(".safetensors") for f in fs), "gb": round(sum(os.path.getsize(os.path.join(p, f)) for f in fs) / 1e9, 2)}


@app.local_entrypoint()
def main():
    print("HFGET", get.remote())
