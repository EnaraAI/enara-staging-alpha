# ENARA listening on the card: Meta Omnilingual (omniASR_LLM_1B)

Own venv, Python 3.11 (omnilingual-asr 0.2.0 allows Python <= 3.12.0 only, so the card's 3.12.x is refused):

    uv venv -p 3.11 /opt/stt            # or: apt python3.11 && python3.11 -m venv /opt/stt
    VIRTUAL_ENV=/opt/stt uv pip install -r requirements.txt     # torch 2.8.0 (cu128 wheels), its own copy
    apt-get install -y libsndfile1 ffmpeg

Weights, at image build (the card is fixed by the omnilingual-asr 0.2.0 package; nothing downloads at start):

    FAIRSEQ2_CACHE_DIR=/opt/stt/fs2 XDG_CACHE_HOME=/opt/stt/cache /opt/stt/bin/python -c "from omnilingual_asr.models.inference.pipeline import ASRInferencePipeline as P; P(model_card='omniASR_LLM_1B')"

Start (one process for all 3 lessons; prints "listening on ws://127.0.0.1:8765/ws" when ready):

    FAIRSEQ2_CACHE_DIR=/opt/stt/fs2 XDG_CACHE_HOME=/opt/stt/cache /opt/stt/bin/python listen.py serve --port 8765

One websocket per lesson: ws://127.0.0.1:8765/ws?lang=ar|en|msa|   (ar = Egyptian; msa = fusha; empty = no hint)
In: binary PCM16 mono 16 kHz (20 ms frames are fine). Out: JSON
  {"type":"partial"|"final","u","text","gpu_ms","audio_s","lag_ms"}   (a partial every ~0.8 s of speech; final ~0.32 s after the student stops)
  text {"type":"end"} forces a final; {"type":"stats"} returns gpu_busy_s, decodes, gpu_mem_peak_gb, gpu_mem_now_gb.
