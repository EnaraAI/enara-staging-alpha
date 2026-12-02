"""Find the body joints on a front render with MediaPipe Pose (Apache-2.0).

  python joints.py front.png cam.json joints2d.json [debug.png]

Writes the 33 landmarks as world X/Z (Blender, metres) using the orthographic
mapping that render.py wrote (cam.json). Depth comes later, from the mesh (rig.py).
MediaPipe "left" is the person's left = +X here (the model faces the camera).
"""
import json
import sys

import cv2
import mediapipe as mp

img_p, cam_p, out_p = sys.argv[1:4]
dbg = sys.argv[4] if len(sys.argv) > 4 else None
cam = json.load(open(cam_p))
img = cv2.imread(img_p)
h, w = img.shape[:2]
names = [l.name.lower() for l in mp.solutions.pose.PoseLandmark]
with mp.solutions.pose.Pose(static_image_mode=True, model_complexity=2, min_detection_confidence=0.3) as pose:
    res = pose.process(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
if not res.pose_landmarks:
    sys.exit("MediaPipe found no person on the render")
out = {}
for n, lm in zip(names, res.pose_landmarks.landmark):
    u, v = lm.x * w, lm.y * h
    X = cam["cx"] + (u - w / 2) * cam["m_per_px"]
    Z = cam["cz"] - (v - h / 2) * cam["m_per_px"]
    out[n] = {"x": X, "z": Z, "vis": lm.visibility, "px": [u, v]}
json.dump(out, open(out_p, "w"), indent=1)
low = [n for n, v in out.items() if v["vis"] < 0.5]
print(f"{len(out)} landmarks; low visibility: {low or 'none'}")
if dbg:
    for n, v in out.items():
        cv2.circle(img, (int(v["px"][0]), int(v["px"][1])), 4, (0, 0, 255) if v["vis"] > 0.5 else (0, 160, 255), -1)
    cv2.imwrite(dbg, img)
