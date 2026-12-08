import modal
app = modal.App("move-probe")

@app.function(image=modal.Image.debian_slim().pip_install("fastapi[standard]==0.115.12"), cpu=0.125, max_containers=1)
@modal.fastapi_endpoint()
def hi() -> dict:
    return {"ok": True}
