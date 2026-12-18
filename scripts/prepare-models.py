"""How public/models/*.onnx were made from the official OpenCV Zoo files.

  face_detection_yunet_2023mar.onnx   (MIT)        sha256 8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4
  face_recognition_sface_2021dec.onnx (Apache 2.0) sha256 0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79
  from https://github.com/opencv/opencv_zoo (models/face_detection_yunet, models/face_recognition_sface)

Changes (no retraining, results match OpenCV to cosine > 0.999, see scripts/face-parity):
  * YuNet: input height/width made dynamic (the graph already supports it), so any photo size works.
  * SFace: weights stored as 16-bit floats with a Cast back to 32-bit at load time (37 MB -> 19 MB),
    and initializers removed from the graph inputs so ONNX Runtime can optimise the graph.

Usage: pip install onnx && python scripts/prepare-models.py <dir with the two official files>
"""
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

src = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
out = Path(__file__).resolve().parent.parent / "public" / "models"

m = onnx.load(src / "face_detection_yunet_2023mar.onnx")
dims = m.graph.input[0].type.tensor_type.shape.dim
for d, name in ((dims[2], "height"), (dims[3], "width")):
    d.ClearField("dim_value"); d.dim_param = name
for o in m.graph.output:
    o.type.tensor_type.shape.dim[1].ClearField("dim_value"); o.type.tensor_type.shape.dim[1].dim_param = "n"
del m.graph.value_info[:]
onnx.checker.check_model(m)
onnx.save(m, out / "yunet-2023mar-dyn.onnx")

m = onnx.load(src / "face_recognition_sface_2021dec.onnx")
g = m.graph
inits = {i.name for i in g.initializer}
keep = [i for i in g.input if i.name not in inits]
del g.input[:]; g.input.extend(keep)
new_inits, casts = [], []
for init in list(g.initializer):
    a = numpy_helper.to_array(init)
    if a.dtype == np.float32 and a.size > 16:
        new_inits.append(numpy_helper.from_array(a.astype(np.float16), init.name + "_fp16"))
        casts.append(helper.make_node("Cast", [init.name + "_fp16"], [init.name], to=TensorProto.FLOAT, name="cast_" + init.name))
    else:
        new_inits.append(init)
del g.initializer[:]; g.initializer.extend(new_inits)
nodes = list(g.node); del g.node[:]; g.node.extend(casts + nodes)
onnx.checker.check_model(m)
onnx.save(m, out / "sface-2021dec-fp16w.onnx")
print("written to", out)
