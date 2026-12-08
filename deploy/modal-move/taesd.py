"""The TAESD decoder's Hugging Face cache on the new avatar-light-musetalk volume (/mtw/hf), at the revision the live card pins.
The volume copy carried the cache's blobs but not its snapshot links, so the card (HF_HUB_OFFLINE=1) could not find config.json."""
import modal

app = modal.App("move-taesd")
vol = modal.Volume.from_name("avatar-light-musetalk")
img = modal.Image.debian_slim(python_version="3.11").pip_install("huggingface_hub==0.30.2").env({"HF_HOME": "/mtw/hf"})


@app.function(image=img, volumes={"/mtw": vol}, cpu=1, timeout=900)
def fix() -> dict:
    import os
    from huggingface_hub import snapshot_download
    p = snapshot_download("madebyollin/taesd", revision="614f76814bbe30edbe2e627ace1c2234c81a2c0e")
    vol.commit()
    return {"files": sorted(os.listdir(p)), "config": os.path.exists(os.path.join(p, "config.json"))}


@app.local_entrypoint()
def main():
    print("TAESD", fix.remote())
