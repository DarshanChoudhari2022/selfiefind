# Reference faces from OpenCV (cv2.FaceDetectorYN + FaceRecognizerSF) for the parity test.
# Expects official models in /tmp/m and OpenCV sample images in /tmp/ocv/samples/data. Writes /tmp/m/ref.json.

import cv2, numpy as np, glob, json, sys
det = cv2.FaceDetectorYN.create('/tmp/m/face_detection_yunet_2023mar.onnx', "", (320,320), 0.75, 0.3, 5000)
rec = cv2.FaceRecognizerSF.create('/tmp/m/face_recognition_sface_2021dec.onnx', "")
out = {}
imgs = sorted(glob.glob('/tmp/ocv/samples/data/*.jpg')+glob.glob('/tmp/ocv/samples/data/*.png'))
cap = cv2.VideoCapture('/tmp/ocv/samples/data/Megamind.avi'); i=0
import os; os.makedirs('/tmp/frames',exist_ok=True)
while True:
    ok,f = cap.read()
    if not ok: break
    if i%40==0: cv2.imwrite(f'/tmp/frames/mm{i:04d}.png', f); imgs.append(f'/tmp/frames/mm{i:04d}.png')
    i+=1
for p in imgs:
    bgr = cv2.imread(p)
    if bgr is None: continue
    h,w = bgr.shape[:2]
    det.setInputSize((w,h)); _, raw = det.detect(bgr)
    if raw is None: continue
    faces=[]
    for row in raw:
        a = rec.alignCrop(bgr,row); e = rec.feature(a).reshape(-1); e/=np.linalg.norm(e)
        faces.append({'row':row.tolist(),'emb':e.tolist()})
    out[p]=faces
    # raw rgba for node
    rgba = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGBA)
    open(p.replace('/','_')+'.rgba','wb').write(rgba.tobytes())
    print(p, w,h, len(faces), [round(f['row'][14],3) for f in faces])
json.dump(out, open('/tmp/m/ref.json','w'))
