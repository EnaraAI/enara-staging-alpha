"""Waist-up start frame (5 Dec), local CPU step after `avbody:frame`: the real portrait placed in the window, the
Qwen edit of its crude body continuation aligned to it (scale / shift on edge maps, then a fine search on the cut band),
tone-fitted on the overlap, and the real head / neck / shoulders kept (person only, cut at KEEP_Y with a soft band).
Writes inputs/avbody_start.png + inputs/avbody_start_plate.json and the sharpness numbers.

    python avatar-hybrid/tools/avbody_start.py 600 24 <edit_raw.jpg> <out_dir>
"""
import sys, json, cv2, numpy as np
import os
HERE=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0,HERE)
from PIL import Image
from hyb import avbody as ab
from scipy.ndimage import binary_erosion, binary_dilation, binary_fill_holes
KEEP_Y=int(sys.argv[1]); SIG=float(sys.argv[2]); RAW=sys.argv[3]
OUT=sys.argv[4]
por=np.asarray(Image.open(HERE+'/inputs/teacher_m2_portrait.jpg').convert('RGB'))
wallc=np.median(np.concatenate([por[:100,:100].reshape(-1,3),por[:100,-100:].reshape(-1,3)]),0)
mat=((np.abs(por.astype(float)-wallc).sum(2)>40)*255).astype(np.uint8)
pre,known,alpha,c,rect,sig=ab.place(por,mat)
# the edit (Qwen-Image-Edit-2511, plain edit of the crude continuation) re-frames the man slightly: find its
# scale / shift by matching edge maps of the head and shoulders against the placed real photo
def edges(im):
    g=cv2.GaussianBlur(cv2.cvtColor(im.astype(np.uint8),cv2.COLOR_RGB2GRAY).astype(np.float32),(0,0),2)
    return np.hypot(cv2.Sobel(g,cv2.CV_32F,1,0),cv2.Sobel(g,cv2.CV_32F,0,1))
ed=cv2.cvtColor(cv2.imread(RAW),cv2.COLOR_BGR2RGB)
T=edges(pre)[20:640,320:880]; E2=edges(ed); best=None
for s_ in np.arange(0.85,1.35,0.01):
    E2s=cv2.resize(E2,None,fx=s_,fy=s_)
    if E2s.shape[0]<T.shape[0] or E2s.shape[1]<T.shape[1]: continue
    r=cv2.matchTemplate(E2s,T,cv2.TM_CCOEFF_NORMED); _,v,_,loc=cv2.minMaxLoc(r)
    if best is None or v>best[0]: best=(v,s_,loc)
v,s_,(lx,ly)=best; print('align',round(v,3),round(s_,3),320-lx,20-ly)
raw=cv2.warpAffine(ed,np.float32([[s_,0,320-lx],[0,s_,20-ly]]),(ab.WS,ab.WS),flags=cv2.INTER_LANCZOS4,
                   borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
x0,y0,x1,y1=rect
# person in the placed portrait: not wall-coloured, holes filled, the biggest blob
pm=(alpha>0.5); pm=binary_fill_holes(binary_dilation(binary_erosion(pm,iterations=2),iterations=4))
n,lab,st,_=cv2.connectedComponentsWithStats(pm.astype(np.uint8)); big=1+np.argmax(st[1:,cv2.CC_STAT_AREA]); pm=lab==big
band=pm & (np.arange(ab.WS)[:,None]>=KEEP_Y-90) & (np.arange(ab.WS)[:,None]<KEEP_Y)
# refine the alignment on the overlap band (lapels, shoulders): small scale / shift search on edge maps
def E(im):
    g=cv2.GaussianBlur(cv2.cvtColor(im.astype(np.uint8),cv2.COLOR_RGB2GRAY).astype(np.float32),(0,0),1.5)
    return np.hypot(cv2.Sobel(g,cv2.CV_32F,1,0),cv2.Sobel(g,cv2.CV_32F,0,1))
bb=binary_dilation(pm,iterations=6) & (np.arange(ab.WS)[:,None]>=KEEP_Y-120) & (np.arange(ab.WS)[:,None]<KEEP_Y+20)
Ep=E(pre); best=(1e18,1,0,0); cx,cy=(x0+x1)/2,KEEP_Y
for sc in np.arange(0.97,1.031,0.005):
    for dx in range(-8,9,2):
        for dy in range(-8,9,2):
            M=np.float32([[sc,0,(1-sc)*cx+dx],[0,sc,(1-sc)*cy+dy]])
            w=cv2.warpAffine(raw,M,(ab.WS,ab.WS),flags=cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)
            v=float(np.abs(E(w)-Ep)[bb].mean())
            if v<best[0]: best=(v,sc,dx,dy)
v,sc,dx,dy=best; print('refine',best)
M=np.float32([[sc,0,(1-sc)*cx+dx],[0,sc,(1-sc)*cy+dy]])
raw=cv2.warpAffine(raw,M,(ab.WS,ab.WS),flags=cv2.INTER_LANCZOS4,borderMode=cv2.BORDER_REPLICATE)
gain={}
rw=np.median(raw[:150,:150].reshape(-1,3),0)
sm=cv2.GaussianBlur(raw.astype(np.uint8),(0,0),2)
ff=np.zeros((ab.WS+2,ab.WS+2),np.uint8)
for sx,sy in ((2,2),(ab.WS-3,2),(2,ab.WS-3),(ab.WS-3,ab.WS-3),(ab.WS//2,2)):
    if ff[sy+1,sx+1]==0:
        cv2.floodFill(sm.copy(),ff,(sx,sy),0,(3,3,3),(3,3,3),4|cv2.FLOODFILL_MASK_ONLY|(255<<8))
person=binary_fill_holes(ff[1:-1,1:-1]==0)
rp=cv2.GaussianBlur(binary_dilation(person,iterations=3).astype(np.float32),(0,0),3)[...,None]
Image.fromarray((person*255).astype(np.uint8)).resize((272,272)).save(OUT+'/rawperson.png')
raw0=raw.copy()
for ch in range(3):  # per-channel linear tone fit of the edit to the real photo on the overlap band
    A=np.c_[raw[...,ch][band], np.ones(band.sum())]
    g,o=np.linalg.lstsq(A, pre[...,ch][band], rcond=None)[0]
    raw[...,ch]=raw[...,ch]*g+o; gain[ch]=(round(float(g),3),round(float(o),1))
raw=raw0*(1-rp)+raw*rp  # tone fit on the person only; the wall stays the edit's own
print('tone fit',gain)
keep=(pm & (np.arange(ab.WS)[:,None]<KEEP_Y)).astype(np.float32)
keep[:, :x0+2]=0; keep[:, x1-2:]=0
keep=cv2.GaussianBlur(keep,(0,0),SIG)
# the edge band of the person: softer only at the cut line, tight (3 px) along the silhouette
edge=cv2.GaussianBlur((binary_dilation(pm,iterations=12) & (np.arange(ab.WS)[:,None]<KEEP_Y)).astype(np.float32),(0,0),5)
keep=np.where(np.arange(ab.WS)[:,None]<KEEP_Y-3*SIG, edge, keep)
xx=np.arange(ab.WS)[None,:]
keep*=np.clip((xx-x0)/50,0,1)*np.clip((x1-xx)/50,0,1)  # the portrait's cut sides fade out, no vertical edge
comb=pre*keep[...,None]+raw*(1-keep[...,None])
gen=1-keep
before=ab.sharp_report(comb.astype(np.uint8),gen)
final,steps=ab.match_sharp(comb,gen,sig,2.0)
after=ab.sharp_report(final,gen)
wm=np.median(final[:200,:200].reshape(-1,3),0)
wall=binary_erosion(np.abs(final.astype(float)-wm).sum(2)<18, iterations=10)
cw=ab.wall_fit(final.astype(np.float32),wall)
pl=ab.plate(cw,sig)
f1080=ab.Composer(pl)(final)
Image.fromarray(final).save(HERE+'/inputs/avbody_start.png')
json.dump({"c":cw.tolist(),"sigma":sig},open(HERE+'/inputs/avbody_start_plate.json','w'))
Image.fromarray(f1080).save(OUT+'/start_frame_avtr_body_1080.png')
Image.fromarray(f1080[300:900, 820:1560]).save(OUT+'/seam.png')
json.dump({"keep_y":KEEP_Y,"sigma":SIG,"before":before,"after":after,"steps":steps,"photo_native":ab.sharp_report(por)},open(OUT+'/start_frame_numbers.json','w'))
print(json.dumps(after))
