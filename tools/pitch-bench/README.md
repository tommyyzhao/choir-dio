# Pitch feedback measurements

Run from the project root with Bun. Only the explicit microphone modes request audio input. Nothing here ships in the client. Keep recordings, annotations, benchmark JSON and traces outside git. Record the checkout, runtime, CPU, OS, browser version, input/output route, power mode and load with each run.

## Runtime and reproducible build

The app ships the checked-in `src/web/pitch/yin.wasm`. Ordinary builds need only Bun. To change the kernel, edit `dsp/yin.rs`, then run the same checks as CI.

```sh
rustup toolchain install 1.94.0 --profile minimal --target wasm32-unknown-unknown
RUSTUP_TOOLCHAIN=1.94.0 bun run dsp:build
bun test test/pitch/runtime.node.test.ts
bun run check --require-worker
```

- Each capture owns 128 KiB of fixed WASM memory. The host compiles the hashed module once and clones it into the worklet. The worker accepts mono 128-sample blocks, with partial blocks and stereo selection handled by the adapter. SIMD computes 16 lags per tile, reuses overlapping differences and refines three adjacent delays together. The most recent 1,024 samples form the fixed comparison span. Both implementations use the nominal center of the full 2,048-sample analysis window as the timestamp.
- Missing SIMD, an unsupported sample rate, a nonstandard detector configuration, a failed fetch or a module-clone error selects TypeScript. A failed or stalled worklet can use the analyser. Verify the active path with `window.__choirDioTest.getState().micDiagnostics` on the rehearsal stage. The service worker precaches the versioned module. Revert the app and module together for rollback.
- The common audio clock maps each analysis center to the playback transport. Independent capture contexts estimate their offset from paired readings. Output and base latency plus the existing 45 ms allowance are applied once. This allowance is an estimate. The worklet cannot measure acoustic input delay. Old samples before the current transport anchor, across verses or delayed over 300 ms during playback are discarded. Live display and recap use the same compensated target and transition forgiveness. There is no retrospective search for the shift that maximizes the grade.
- A typical onset takes three nearby hops. Confident melodic steps can pass after two. Weak low onsets need ten. A likely octave substitution after recent voicing needs 16, about 80–87 ms from first candidate to acceptance. This trades slower intentional octave leaps for fewer false jumps. Quiet, unusually stationary tones near 60, 100 and 120 Hz are suppressed. This can suppress a very steady soft voice at precisely those frequencies. Ambiguous accompaniment matches do not earn hits or add visible trace points. Identical pitches from a singer and loudspeaker remain difficult to separate. Use headphones when possible.
- A DOM marker above the canvases moves with a transform. CSS handles its halo and respects reduced motion. Pitch position still needs new main-thread updates. Stable frames clear only the trace region and skip redundant, subpixel vertices. The trace retains its independent layer and fade. The previous experiment painting it into the moving score strip remains excluded.

## Run the benchmarks

```sh
D=.local/pitch-bench
mkdir -p "$D"
bun test tools/pitch-bench/bench.node.test.ts
bun run bench:pitch > "$D/synthetic.json"
PITCH_BACKEND=typescript bun run bench:pitch > "$D/reference.json"
bunx playwright install chromium webkit
bun run bench:pitch:browser > "$D/browser.json"
bun run bench:pitch:soak > "$D/soak.json"
```

- Synthetic replay uses the production worklet, gate, smoother and layered renderer. Mono 128-sample inputs feed 2048-sample windows every 256 samples. The paired message becomes available at the end of the second hop. Offline replay observes the canvas marker fallback at 60 simulated frames per second. Browser trials observe the DOM marker at render submission. One continuous fade counts as one appearance. Report both the number of appearances and time visible. Renderer changes must preserve the silence, positive-tone and fade controls.
- Negative controls are silence, 120 Hz hum, seeded low-frequency noise and the same noise model with 60 and 120 Hz tones. Non-silent controls have 0.012 RMS. These are synthetic stress cases. Measure actual rooms separately. Held tones cover 55–880 Hz, a quiet tone, vibrato and added noise. Center error includes intentional vibrato. Also compare voiced recall and jumps so silence cannot win a smoothness comparison.
- Browser runs drive a real AudioContext and production tracker, substituting an AudioBufferSource for the mic. Each of 24 synthetic notes lasts about 274 ms. A fixed score scrolls with no target or accompaniment reference. This isolates pitch feedback from scoring, song playback and bleed handling. Measure first correct tracker callback, third consecutive correct callback, first correct draw, first correct draw with three latest callbacks correct, and second consecutive correct draw. All are within ±50 cents of the intended register and must occur before the next note. A delivered pair can contribute two callbacks. Use the confirmed draw as the primary latency endpoint. Report misses alongside hit-only percentiles. Time is quantized AudioContext time from scheduled PCM onset through the end of the draw call. This excludes physical input, display scanout and observer perception.
- Browser kernel cost is a separate main-thread microbenchmark after playback. It times 30 batches of 128 prebuilt harmonic windows after six warm-ups. Divide median batch time by 128 for cost per window. Compare identical stimuli and inspect the checksum. Bun process timing covers 128-sample calls including non-hop calls and a synchronous port copy after a one-second warm-up. Neither proves a real-time audio-thread deadline. Repeat on idle and loaded machines, alternate candidate and baseline order and retain individual runs.

The paired streaming benchmark alternates the worklet adapters on the same 24,576 blocks per batch, checks backend selection and compares checksums. It discards three warm-up rounds and reports nine measured rounds. Report the ratio of median batch times, including slow trials. The target is 10× for processing voiced PCM. This excludes graph scheduling, real port transfer and drawing. Measure confirmed draw separately with a median goal below 60 ms and no missed synthetic notes. The 60 Hz frame budget is 20 ms at p95 and 25 ms at p99, with drawing under 4 ms at p95. Keep all budget misses.

The soak sends 20 minutes of a continuous 220 Hz tone through each browser’s offline audio graph at both rates and checks every paired reading, frequency and sample index. This accelerated continuity check cannot certify a live audio deadline, hardware glitches, thermal behavior or battery use.

## Real singing

For local noncommercial evaluation, use [Dagstuhl ChoirSet 1.2.2](https://zenodo.org/records/4608395) (CC BY-NC-SA 4.0) and [vocadito](https://zenodo.org/records/5578807) (CC BY 4.0). Requires Python 3, curl, unzip and FFmpeg. The helper verifies the archive directory digest and each selected member's CRC. It downloads about 94 MB into a sparse temporary archive. Use a filesystem supporting sparse files.

```sh
D=.local/pitch-bench
mkdir -p "$D"
python3 tools/pitch-bench/dagstuhl.py "$D/dagstuhl"
curl -fsSL --retry 3 https://zenodo.org/records/5578807/files/vocadito.zip -o "$D/vocadito.zip"
echo "dea40fd18f14d899643c4ba221b33a46  $D/vocadito.zip" | md5sum -c - &&
  unzip -qo "$D/vocadito.zip" 'Audio/*.wav' 'Annotations/F0/*.csv' 'Annotations/Notes/*.csv' -d "$D"
bun run bench:pitch:corpus "$D" > "$D/corpus.json"
PITCH_BACKEND=typescript bun run bench:pitch:corpus "$D" > "$D/corpus-ts.json"
cmp "$D/corpus.json" "$D/corpus-ts.json"
```

On macOS use `md5 -q "$D/vocadito.zip"` if md5sum is unavailable. Verify the digest above before extraction.

Each of eight close dynamic microphones from two simultaneous SATB quartets is paired to that singer's manual laryngograph reference. The tracks share music and room conditions. Treat them as two performances, never as eight independent choirs. Keep the 40 solo excerpts separate. Decode without loudness normalization, at both 44.1 and 48 kHz. Resampling preserves time, it cannot restore bandwidth. Match by timestamps within half a reference hop, skipping unlabelled margins and holes. Do not shift labels to maximize accuracy.

- `raw` and `post` evaluate the detector and smoothed output at the analysis window center. `available` scores only the newest estimate per delivered pair against the reference at delivery. Frame counts are pooled within a corpus and rate. Inspect each track as well.
- Pitch accuracy (RPA) includes every voiced reference, including missed detections. Chroma accuracy (RCA) allows octave shifts. Octave errors are nonzero integer octave shifts within ±50 cents. False alarm rate divides voiced predictions during reference silence by reference-silent frames. Other singers can still be audible during these intervals.
- Each solo note annotator has a separate result. Include events at least 150 ms long after a gap of at least 100 ms or a change of at least 150 cents, plus eligible first notes. Require three consecutive distinct delivered pairs within ±50 cents in the first 150 ms. Report the third delivery time and every miss. A note-center disagreement is different from a frame-level F0 error.

## One-singer pilot

Run `bun run bench:pitch:pilot` from the project root. Open [Six notes](http://127.0.0.1:46149/) in an ordinary browser window and keep that browser profile for both visits. Restart the same command if the server stops. The study is separate from the production app. It binds to loopback, has no upload endpoint and stores only the chosen tonic, aggregate checks and completion times in browser storage. Erase the study with **Erase pilot and start over**. To exercise the flow without hardware, run `bun run bench:pitch:pilot:smoke`. The test supplies its own synthetic stream and advances only the isolated test page’s date.

1. Choose a comfortable range. Listen once to the original six-note phrase at 75 BPM. Use headphones, the same input device and the same distance from the mic for every take.
2. Start the microphone, listen for the starting pitch and watch the three-beat countdown. Sing one “loo” per beat. The first unaided take establishes the baseline. Keep the tab visible. Stop discards an interrupted attempt.
3. Complete two guided repetitions with a melody preview and live pitch feedback. Immediately sing from memory with just the same starting note and visual pulse.
4. Avoid further rehearsal of the phrase. Return at least 24 hours after the immediate memory take. Repeat it once without pitch feedback. Scores are revealed only after this last take.

The primary outcomes are the immediate and delayed changes from the unaided baseline in percentage points within ±50 cents in the requested register. Score ten fixed instants across the middle half of each beat. Misses count against all 60 checks. Inspect voiced coverage and median absolute error among voiced checks alongside the primary outcome. A completely unvoiced take prompts a retry. An improvement in this pilot could reflect repetition or familiarity. To test the benefit of feedback itself, counterbalance matched unfamiliar phrases with and without feedback across multiple singers and repeat both memory tests before making a learning claim.

## Physical devices

With the participant's permission, run `bun run bench:pitch:browser --local`, open the printed loopback address in a foreground browser and start the check. Stop the server afterwards. Alternatively `--mic` runs once in installed Chrome using an isolated profile. Both play a brief three-note sequence through the selected output and listen through the default input. Use built-in speakers and mic at comfortable volume. Check actual routes and reported constraints. Never increase the system volume automatically. Microphone PCM stays in the browser, and the results contain timings and settings only.

This acoustic round trip starts at scheduled playback. It includes the output route, air path, capture, processing and draw submission. Three notes are a smoke test. Do not subtract guessed input or display latency. For an independent acoustic-to-pixel measurement, record the stimulus at the device mic and the actual screen on a common calibrated timebase using a reference mic plus photodiode or synchronized high-speed video. Use a known target region, verify the orb lands on the correct note, record frame interval and synchronization uncertainty and count misses. Repeat at least 30 transitions across low and high registers. For iPhone serve the same test through trusted HTTPS on a controlled test device. Loopback refers to the device itself.

Before release repeat in Safari and installed PWA on iPhone, Safari on Apple silicon, and Chromium on x86. Track route changes, Bluetooth, interruptions, visibility, rotation and low-power mode. Run a 20-minute rehearsal on each target while measuring real audio discontinuities, frame intervals, energy and thermal behavior. Test an empty quiet room, fan, playback alone and singing over playback. A short headless trace cannot certify these checks.

## Primary-source decisions

- [YIN, §V](https://www.ee.columbia.edu/~dpwe/papers/deChevK02-yin.pdf) motivates the low-frequency window boundary test. [pYIN](https://www.eecs.qmul.ac.uk/~simond/pub/2014/MauchDixon-PYIN-ICASSP2014.pdf) separates candidate selection from sequence decoding. Keep raw and smoothed outputs separate and count any future lookahead.
- [CREPE](https://arxiv.org/pdf/1802.06182) motivates separate register and chroma metrics and noise controls. [Meier et al.](https://www.audiolabs-erlangen.de/content/05_fau/professor/00_mueller/03_publications/2023_MeierSKM_PitchEstimationGames_GI_Preprint.pdf) motivates measuring causal delay and voicing alongside frame accuracy. These tests do not reproduce the papers' datasets or claim comparable rankings.
- The [Dagstuhl paper](https://www.audiolabs-erlangen.de/content/05_fau/professor/00_mueller/06_projects/86_anchor/2020_RosenzweigCWSGM_DagstuhlChoirSet_TISMIR_ePrint.pdf) distinguishes manually corrected F0 from automatic estimates. The [vocadito paper](https://arxiv.org/pdf/2110.05580) explains why note boundaries and continuous pitch need separate evaluations. [Annotated VocalSet](https://zenodo.org/records/7061507) offers technique labels for a future extension. [PTDB-TUG](https://www.spsc.tugraz.at/databases-and-tools/ptdb-tug-pitch-tracking-database-from-graz-university-of-technology.html) is a speech control, outside the singing baseline.
- [Web Audio](https://www.w3.org/TR/webaudio/#dom-audiocontext-getoutputtimestamp) maps output time to performance time. It cannot establish capture latency. [Media Capture](https://www.w3.org/TR/mediacapture-streams/#dom-mediastreamtrack-getsettings) distinguishes requested constraints from reported settings. [WebKit Layers](https://webkit.org/web-inspector/layers-tab/) and [Timelines](https://webkit.org/web-inspector/timelines-tab/) guide paint, memory and frame inspection. Record profiling overhead separately.
- [Wilson](https://patwilson.com.au/wp-content/uploads/2012/11/CIM07WilsonLearnSingTune.pdf) and the [Paney and Tharp abstract](https://journals.sagepub.com/doi/abs/10.1177/0305735619854534) concern learning outcomes. Only the abstract was accessible for the latter. Assess unaided singing separately before making learning claims.
