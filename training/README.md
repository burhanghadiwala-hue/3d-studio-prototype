# Plan reader network

`src/create/plan-net.onnx` finds walls, doors and windows in pictures of floor plans.
It was trained from scratch on plans drawn by `plans.py`, which also knows the right answer for every pixel.
No outside drawings were used for training.

- `plans.py` draws random plans in many styles. Run it to get a sample sheet, `gen.png`.
- `net.py` is the network, 2.1 million parameters.
- `train.py 8000` trains it (about an hour on 4 cores). It continues from `init.pt` if that exists.
- `export.py m.pt plan-net.onnx` writes the file the app uses.

Needs Python with PyTorch, OpenCV, Pillow, NumPy and onnx, and some TrueType fonts in /usr/share/fonts.

The shipped weights: 1700 + 4000 + 7000 steps, averaged, then 4000 more steps, averaged over the checkpoints at 1000, 2000, 3000 and 4000.
