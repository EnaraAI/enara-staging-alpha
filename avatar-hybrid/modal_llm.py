"""The tutor's main model (Gemma 4 31B, 4-bit) as a standing OpenAI-compatible endpoint on Modal.

Runs ONLY while it is being called: no container when idle (min_containers=0); one L40S starts on the first call
(about 4 minutes to load) and stops IDLE_S seconds after the last call. While it loads, the backend's fallback model
answers (TUTOR_LLM_FALLBACK_*). Callers must send the workspace proxy token (Modal-Key / Modal-Secret).

Deploy: avatar-hybrid workflow, job `llmdeploy`. Backend settings: TUTOR_LLM_PROVIDER=own,
TUTOR_LLM_ENDPOINT=<printed URL>/v1, TUTOR_LLM_MODEL=gemma-4-31b.
"""
import subprocess

import modal

REPO = "google/gemma-4-31B-it-qat-w4a16-ct"
NAME = "gemma-4-31b"
IDLE_S = 300

app = modal.App("tutor-gemma")
work = modal.Volume.from_name("avatar-hybrid-work")
image = (
    modal.Image.from_registry("nvidia/cuda:12.9.0-devel-ubuntu22.04", add_python="3.12")
    .entrypoint([])
    .pip_install("vllm==0.34.0", "hf_transfer==0.1.9")
    .env({"PYTHONUNBUFFERED": "1", "HF_HOME": "/work/hf_llm", "HF_HUB_OFFLINE": "1"})
)


@app.function(image=image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=3600,
              min_containers=0, max_containers=1, scaledown_window=IDLE_S)
@modal.concurrent(max_inputs=32)
@modal.web_server(8000, startup_timeout=1500, requires_proxy_auth=True)
def serve():
    subprocess.Popen(["vllm", "serve", REPO, "--served-model-name", NAME, "--host", "0.0.0.0", "--port", "8000",
                      "--max-model-len", "8192", "--gpu-memory-utilization", "0.92",
                      "--limit-mm-per-prompt", '{"image": 0, "audio": 0}'])
