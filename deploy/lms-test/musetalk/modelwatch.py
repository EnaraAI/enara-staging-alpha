# Reads a Modal app's live log on stdin and writes ONLY markers, never the text: "<epoch ms> REQ" for a model request
# line, "<epoch ms> BOARD" when the line also carries the smart board's own instruction (the board prompt's fixed header).
# Used to tell which model drew the board in the MuseTalk lesson proof (our Gemma app vs the DeepSeek fallback app).
# Usage: modal app logs -f <app> | python modelwatch.py > markers.txt
import sys
import time

REQ = ("POST /v1/chat/completions", "Received request", "/v1/completions", "chatcmpl-")
BOARD = ("THE BOARD IS BUILT UP", "data-step", "BOARD_FORMAT")
for line in sys.stdin:
    t = int(time.time() * 1000)
    if any(k in line for k in BOARD):
        print(t, "BOARD", flush=True)
    elif any(k in line for k in REQ):
        print(t, "REQ", flush=True)
