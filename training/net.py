import torch, torch.nn as nn, torch.nn.functional as F
def cb(a, b, s=1, g=1, k=3): return nn.Sequential(nn.Conv2d(a, b, k, s, k // 2, groups=g, bias=False), nn.BatchNorm2d(b), nn.ReLU(inplace=True))
class Res(nn.Module):
    def __init__(s, c, d=1):
        super().__init__(); s.a = cb(c, c); s.b = nn.Sequential(nn.Conv2d(c, c, 3, 1, d, dilation=d, bias=False), nn.BatchNorm2d(c))
    def forward(s, x): return F.relu(x + s.b(s.a(x)), inplace=True)
class PlanNet(nn.Module):
    def __init__(s, C=(8, 16, 32, 56, 96, 128)):
        super().__init__(); s.stem = cb(1, C[0]); s.down = nn.ModuleList([nn.Sequential(cb(C[i], C[i + 1], 2), *[Res(C[i + 1]) for _ in range(1 if i < 2 else 2)]) for i in range(5)])
        s.mid = nn.Sequential(Res(C[5], 2), Res(C[5], 3)); s.up = nn.ModuleList([cb(C[i + 1] + C[i], C[i]) for i in range(5)]); s.out = nn.Conv2d(C[0], 4, 3, 1, 1)
    def forward(s, x):
        f = [s.stem(x)]
        for d in s.down: f.append(d(f[-1]))
        y = s.mid(f[-1])
        for i in range(4, -1, -1): y = s.up[i](torch.cat([F.interpolate(y, scale_factor=2., mode='nearest'), f[i]], 1))
        return s.out(y)
def norm(im): # ink 1, paper 0, whatever the exposure
    import numpy as np
    f = im.astype('float32'); hi, lo = np.percentile(f, 90), np.percentile(f, 1); return np.clip((hi - f) / max(30., hi - lo), 0, 1.2)
