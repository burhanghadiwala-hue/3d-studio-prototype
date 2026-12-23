import torch,sys;from net import *
m=PlanNet();m.load_state_dict(torch.load(sys.argv[1]));m.eval()
torch.onnx.export(m,torch.zeros(1,1,320,320),sys.argv[2],input_names=['ink'],output_names=['scores'],dynamic_axes={'ink':{2:'h',3:'w'},'scores':{2:'h',3:'w'}},opset_version=17,dynamo=False)
