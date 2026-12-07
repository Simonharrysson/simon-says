"""
Röster's speaker model (docs/superpowers/plans/2026-12-07-open-voice-id.md): SpeechBrain's ECAPA-TDNN
(speechbrain/spkrec-ecapa-voxceleb, Apache-2.0) as one ONNX file, fbank included.

    uv venv -p 3.11 .venv && uv pip install -p .venv/bin/python torch torchaudio speechbrain==1.1.2 onnx onnxruntime soundfile numpy
    HF_HOME=/tmp/hf .venv/bin/python scripts/voice-model/export.py

Writes lib/voice/model/ecapa-voxceleb-1.onnx and, for each fixtures/voice/*.wav (16 kHz mono PCM16,
synthetic voices only), fixtures/voice/refs.json: SpeechBrain's own encode_batch embedding of it, so
lib/voice/embed.test.ts proves the Node path matches PyTorch (cosine >= 0.999) in CI.

Input: wav [1, N] float32, 16 kHz, -1..1. Output: embedding [1, 192] (not normalised; compare by cosine).
- torch.stft does not export, so SpeechBrain's STFT (n_fft 400, hop 160, periodic Hamming, centred,
  zero padded) is replaced by the same transform as a fixed conv1d; everything after it (power
  spectrum, mel filterbank, dB with top_db 80 per utterance) is SpeechBrain's own code.
- Sentence mean normalisation (InputNormalization, norm_type sentence, std_norm False) for batch 1.
- Weights are stored as float16 and cast back to float32 in the graph (half the file; the maths is
  float32). Pinned by sha256 in lib/voice/embed.ts.
"""

import glob
import json
import os
import sys

import numpy as np
import onnx
import onnxruntime as ort
import soundfile as sf
import torch
from huggingface_hub import snapshot_download
from onnx import TensorProto, helper, numpy_helper
from speechbrain.inference.speaker import EncoderClassifier

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "lib", "voice", "model", "ecapa-voxceleb-1.onnx")
FIXTURES = os.path.join(ROOT, "fixtures", "voice")
REVISION = "0f99f2d0ebe89ac095bcc5903c4dd8f72b367286"

src = snapshot_download("speechbrain/spkrec-ecapa-voxceleb", revision=REVISION)
enc = EncoderClassifier.from_hparams(source=src, savedir=os.path.join(os.environ.get("HF_HOME", "/tmp/hf"), "sb-ecapa"), run_opts={"device": "cpu"})
enc.eval()


def read(path):
    w, sr = sf.read(path, dtype="float32")
    assert sr == 16000 and w.ndim == 1, path
    return w


# PyTorch references first, with SpeechBrain's own STFT (the swap below changes the module in place).
clips = sorted(glob.glob(os.path.join(FIXTURES, "*.wav")))
refs = {}
with torch.no_grad():
    for p in clips:
        refs[os.path.basename(p)] = enc.encode_batch(torch.from_numpy(read(p))[None]).reshape(-1).tolist()


class ConvSTFT(torch.nn.Module):
    def __init__(self, ref):
        super().__init__()
        n_fft, self.hop = ref.n_fft, ref.hop_length
        assert ref.win_length == n_fft and ref.center and ref.pad_mode == "constant" and not ref.normalized_stft
        w = ref.window.double()
        n = torch.arange(n_fft, dtype=torch.float64)
        k = torch.arange(n_fft // 2 + 1, dtype=torch.float64)[:, None]
        ang = 2 * torch.pi * k * n / n_fft
        self.register_buffer("kern", torch.cat([w * torch.cos(ang), -w * torch.sin(ang)], 0)[:, None, :].float())
        self.pad = n_fft // 2
        self.bins = n_fft // 2 + 1

    def forward(self, x):
        y = torch.nn.functional.conv1d(torch.nn.functional.pad(x[:, None, :], (self.pad, self.pad)), self.kern, stride=self.hop)
        return y.reshape(y.shape[0], 2, self.bins, -1).permute(0, 3, 2, 1)  # [B, T, F, (re, im)]


class Embed(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.feats = enc.mods.compute_features
        self.feats.compute_STFT = ConvSTFT(self.feats.compute_STFT)
        self.emb = enc.mods.embedding_model

    def forward(self, wav):
        f = self.feats(wav)
        f = f - f.mean(dim=1, keepdim=True)
        return self.emb(f).reshape(1, 192)


tmp = OUT + ".fp32"
with torch.no_grad():
    torch.onnx.export(Embed().eval(), (torch.randn(1, 64000) * 0.05,), tmp, input_names=["wav"], output_names=["embedding"],
                      dynamic_axes={"wav": {1: "n"}}, opset_version=17, dynamo=False)

m = onnx.load(tmp)
g = m.graph
inits, casts = [], []
for init in g.initializer:
    a = numpy_helper.to_array(init)
    if a.dtype == np.float32 and a.size >= 1024:
        h = numpy_helper.from_array(a.astype(np.float16), init.name + "_fp16")
        inits.append(h)
        casts.append(helper.make_node("Cast", [h.name], [init.name], to=TensorProto.FLOAT, name=init.name + "_cast"))
    else:
        inits.append(init)
del g.initializer[:]
g.initializer.extend(inits)
nodes = list(g.node)
del g.node[:]
g.node.extend(casts + nodes)
onnx.checker.check_model(m)
onnx.save(m, OUT)
os.remove(tmp)

sess = ort.InferenceSession(OUT, providers=["CPUExecutionProvider"])
worst = 1.0
for p in clips:
    e = sess.run(None, {"wav": read(p)[None]})[0].reshape(-1)
    r = np.array(refs[os.path.basename(p)])
    worst = min(worst, float(e @ r / np.linalg.norm(e) / np.linalg.norm(r)))
print(f"{OUT}: {os.path.getsize(OUT)} bytes, worst cosine vs PyTorch {worst:.6f} over {len(clips)} clips")
if worst < 0.999:
    sys.exit("equivalence below 0.999")
with open(os.path.join(FIXTURES, "refs.json"), "w") as f:
    json.dump({k: [round(x, 7) for x in v] for k, v in refs.items()}, f)
