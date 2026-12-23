# python export.py m.pt plan-net.onnx   (weights stored in half precision to halve the download)
import torch, sys, onnx, numpy as np
from onnx import numpy_helper, helper, TensorProto
from net import *
m = PlanNet(); m.load_state_dict(torch.load(sys.argv[1])); m.eval()
torch.onnx.export(m, torch.zeros(1, 1, 320, 320), sys.argv[2], input_names=['ink'], output_names=['scores'], dynamic_axes={'ink': {2: 'h', 3: 'w'}, 'scores': {2: 'h', 3: 'w'}}, opset_version=17, dynamo=False)
g = onnx.load(sys.argv[2]); casts = []
for t in g.graph.initializer:
    a = numpy_helper.to_array(t)
    if a.dtype == np.float32 and a.size > 500:
        name = t.name; t.CopyFrom(numpy_helper.from_array(a.astype(np.float16), name + '_half')); casts.append(helper.make_node('Cast', [name + '_half'], [name], to=TensorProto.FLOAT))
nodes = list(g.graph.node); del g.graph.node[:]; g.graph.node.extend(casts + nodes)
onnx.checker.check_model(g); onnx.save(g, sys.argv[2])
