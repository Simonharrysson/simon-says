# Röster on an open model: plan

Decided by Simon on 2026-12-07. pyannoteAI is paid and its credits ran out. Röster now runs on our own Vercel functions in Stockholm (arn1), with an open speaker-embedding model. There is no new vendor.

## Why this model
`speechbrain/spkrec-ecapa-voxceleb` (Apache-2.0, ungated, about 21M parameters). We tested it locally on 2026-12-07 on Simon's real meetings and kept only numbers:
- At about 2 % false accepts (raw cosine 0.42–0.45), it recognised 69 % of 1.5–3 s lines, 94 % of 3–6 s lines and 99 % of lines over 6 s. AUC was 0.96–0.996.
- pyannote's stored results scored lower at every line length.
- Scoring each transcript **line** on its own is part of the win, so we keep it. We do not score 30 s chunks.

## Decisions
- **Runtime: Node on Vercel, `onnxruntime-node`.** Only the linux-x64 CPU binary is traced into the functions that run the model. `.npmrc` skips ORT's CUDA download.
- **The model is one ONNX file in the repo** (`lib/voice/model/ecapa-voxceleb-1.onnx`, about 42 MB):
  - The STFT is a fixed conv1d and the fbank is SpeechBrain's own code, both inside the graph. The input is 16 kHz mono float PCM; the output is the 192-dim embedding.
  - Weights are stored as float16 and cast to float32 at load, so the maths is float32.
  - It is built by `scripts/voice-model/export.py` and pinned by its sha256 in `lib/voice/embed.ts`.
  - Equivalence: cosine ≥ 0.9998 against SpeechBrain's own `encode_batch` on synthetic clips of 1.5–37 s. `lib/voice/embed.test.ts` checks the Node path against stored PyTorch embeddings in CI.
- **Decoding:**
  - Meeting chunks are WebM/Opus. A small WebM reader of our own (`lib/voice/audio/webm.ts`) feeds `opus-decoder` (libopus as WASM, MIT), which decodes straight to 16 kHz. Stereo is mixed down. There is no ffmpeg.
  - For enrolment and "Testa", the browser decodes its own recording (WebM or Safari's MP4) and sends 16 kHz mono WAV.
- **Voiceprint:** the mean of normalised embeddings over 4 s windows (2 s hop) of the enrolment reading. It is stored encrypted (`voiceprint_enc`, `lib/crypto.ts`) with `model = 'ecapa-voxceleb-1'`.
- **Never mix models.** Every reader of "enrolled" asks for the current model through new RPCs (0106), so old functions keep working for the old app.
  - Old pyannote voiceprints are not deleted.
  - Konto shows them as "spela in igen", and they match nothing.
- **Meetings:**
  - Each saved chunk is queued as before.
  - A chunk is scored once its lines are in: 60 s after the chunk ends, or once the meeting has ended.
  - Only lines with a browser time (`wall_start_at`) and at least 1.5 s are scored. The audio is cut by timestamps, and a line that runs into the next chunk takes that chunk's audio too.
  - The best-scoring enrolled member of the org (Privat: the owner only) is stored as one `voice_turns` row spanning the line, if at or above the suggest bar.
  - The write replaces the chunk's turns, so it can be re-run.
  - After the meeting ends, the cron scores again any chunk whose number of lines grew since it was scored.
  - Precedence, names, suggestions and `voiceLevel` are unchanged.
- **Scale:** we keep the stored 0–100 scale and its bars, so old turns, the DB check and the UI stay valid.
  - `cosineToPercent` in `lib/voice/score.ts` is one tested, monotone, piecewise-linear map.
  - Match: cosine ≥ 0.45 → 70 %. Suggest: cosine ≥ 0.35 → 50 %.
  - Cosine ≤ 0.10 shows 0 %. Cosine ≥ 0.75 shows 100 %.
- **"Testa":** one embedding of the clip against one's own voiceprint, on the same bars. The answer is "short" when the clip holds less than 4 s of speech (energy VAD on the server).
- **pyannote is removed:**
  - The client, the webhook route, the env vars, the e2e fake, the cost booking (`voice_usd`, unused from now on and kept in the DB) and the access alert all go.
  - The enrolment and test rate limits stay, because they bound compute.
  - Consent version `2026-12-07.2`.
  - The privacy and trust pages say that voice recognition runs on our own servers in Stockholm and that the audio for it never leaves them. The ElevenLabs word-following while reading is unchanged and still stated.
- **Migrations: 0106 only, additive.** It widens the model check, adds new RPCs and adds two nullable job columns. Nothing is dropped.

## Steps
- [x] Feasibility: export, equivalence, Node inference, sizes
- [x] Runtime: `embed.ts`, model file, export script, equivalence test
- [x] Decoding: WebM reader + Opus decode (fixture recorded by Chrome's MediaRecorder from a `say` voice)
- [x] `score.ts`: cosine, percent map, voiceprint, speech seconds
- [x] 0106 migration + DB tests
- [x] Enrolment + "Testa" on the new runtime; the browser sends WAV; "spela in igen" for old voiceprints
- [x] Meeting pipeline: per-line scoring, upload kick, `/api/cron/voice`, final pass
- [x] Remove pyannote; gates read `voiceIdOn()`
- [x] Privacy, trust and consent copy (sv, en)
- [x] e2e: real model, synthetic voice
- [x] Build: trace sizes per route; preview: cold start and latency. Measured on a preview (arn1, 1 vCPU) with a temporary probe: the function is 60.7 MB; the model loads in 390 ms cold; embedding takes 3 s in ~0.2 s, 10 s in ~0.65 s and 20 s in ~1.3 s (about 4 s per minute of audio); memory ~0.5–0.7 GB.

## Known limits
- Lines under 1.5 s are not scored. They still get a name from their label's dominant voice (`dominantVoice`).
- Lines from pages without a browser time are not scored.
- With N enrolled members, someone who is not enrolled has N chances to be taken for one of them. The suggest band and "Stämmer inte" remain the safety net.

## Review round (2026-12-07)

- **Poison jobs:** a try is counted when a run starts; after 3 the job is given up (first run: failed; after-meeting pass, which counts its own tries in `final_attempts`: kept). A chunk scores at most 40 lines and 120 s of audio; out of time between lines it is handed back without counting the try.
- **Rollback safety:** `voice_candidates` (the pre-0106 app's) now only sees `precision-2` prints, so an old deployment can never send an ECAPA print to pyannote.
- **Many voices:** the match bar rises by 0.02 per doubling past four candidates (50: ~0.52). A match also needs a 0.08 lead over the second-best voice (else at most a suggestion). Overruling a person's naming (≥ 85) needs a 0.15 lead. On the synthetic voices the gap between the right voice and the next is ≥ 0.5.
- **Own line:** each turn stores its `line_key` and is read for that line only; older turns are read by time.
- **Readiness** is by the server's `uploaded_at`. Ready and after-meeting work is picked in SQL (`voice_ready_jobs`, `voice_late_jobs`), so open meetings never crowd out ended ones. A first-run write after the after-meeting pass is refused.
