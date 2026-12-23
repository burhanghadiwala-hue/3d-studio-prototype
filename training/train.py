import torch, numpy as np, time, sys, os, copy, math, plans; from net import *
import torch.nn.functional as F
class D(torch.utils.data.IterableDataset):
    def __iter__(s):
        w = torch.utils.data.get_worker_info(); plans.seed(int(time.time() * 1000) % 10 ** 9 + 7919 * w.id)
        while True:
            try: im, lab = plans.sample(320)
            except Exception as e: continue
            yield torch.from_numpy(norm(im)[None].astype('float32')), torch.from_numpy(lab.astype('int64'))
if __name__ == '__main__':
    N = int(sys.argv[1]); torch.set_num_threads(3); m = PlanNet().to(memory_format=torch.channels_last); print('params', sum(p.numel() for p in m.parameters()))
    if os.path.exists('init.pt'): m.load_state_dict(torch.load('init.pt')); print('continuing')
    ema = copy.deepcopy(m); o = torch.optim.AdamW(m.parameters(), 2e-3, weight_decay=1e-3); L = float(os.environ.get('LR', 2.5e-3)); W = torch.tensor([1., 1.6, 3.5, 2.5]); t = time.time(); run = 0
    for i, (x, y) in enumerate(torch.utils.data.DataLoader(D(), 12, num_workers=2)):
        if i >= N: break
        for g in o.param_groups: g['lr'] = L * min(1, (i + 1) / 200) * (.02 + .98 * .5 * (1 + math.cos(math.pi * i / N)))
        with torch.autocast("cpu", torch.bfloat16): p = m(x.to(memory_format=torch.channels_last))
        p = p.float(); q = p.softmax(1); h = F.one_hot(y, 4).permute(0, 3, 1, 2).float(); dice = 1 - (2 * (q * h).sum((0, 2, 3)) + 50) / ((q + h).sum((0, 2, 3)) + 50)
        loss = F.cross_entropy(p, y, W) + dice[1:].mean(); o.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(m.parameters(), 2); o.step(); run += (loss.item() - run) * (.02 if i > 50 else .2)
        with torch.no_grad():
            k = min(.998, i / (i + 20))
            for a, b in zip(ema.state_dict().values(), m.state_dict().values()): a.lerp_(b, 1 - k) if a.dtype.is_floating_point else a.copy_(b)
        if i % 100 == 0: print(i, round(run, 4), 'dice', [round(1 - v, 3) for v in dice.tolist()], f'{time.time() - t:.0f}s', flush=True)
        if i % 500 == 499 or i == N - 1: torch.save(ema.state_dict(), 'm.tmp'); os.replace('m.tmp', 'm.pt'); torch.save(ema.state_dict(), f'k{i + 1}.pt')
    print('END')
