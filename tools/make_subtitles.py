# MyTube subtitle maker (Windows PC, free, works offline after the first run).
#
# Drag video/audio files or folders onto 字幕を作る.bat. For each file a subtitle file with the
# same name is written next to it (mix.mp4 → mix.srt). Save both in MyTube on the iPad (choose
# them together in ファイルを保存), or open the video's ⋯ menu → 字幕ファイルを読み込む.
#
# Speech recognition: ReazonSpeech k2 v2 (Japanese, Apache-2.0), full precision with beam
# search, which in tests was more accurate on Japanese than Whisper large-v3. Speech is found
# with Silero VAD (MIT). Words in 優先する言葉.txt (next to this file, one per line) are
# preferred when they are close to what was heard. Repeated kana (こしこし, ゴシゴシ) are
# written in hiragana. First run downloads about 620 MB into %LOCALAPPDATA%\MyTubeSubtitles.
import os, sys, subprocess, shutil, re, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(os.environ.get('LOCALAPPDATA', HERE), 'MyTubeSubtitles')
MODEL = 'https://huggingface.co/csukuangfj/reazonspeech-k2-v2/resolve/7ebed8f70b8ef67f656aa08e3084e5885202d0e6/'
FILES = {
    'encoder-epoch-99-avg-1.onnx': MODEL + 'encoder-epoch-99-avg-1.onnx',
    'decoder-epoch-99-avg-1.onnx': MODEL + 'decoder-epoch-99-avg-1.onnx',
    'joiner-epoch-99-avg-1.onnx': MODEL + 'joiner-epoch-99-avg-1.onnx',
    'tokens.txt': MODEL + 'tokens.txt',
    'silero_vad.onnx': 'https://kee0974.github.io/Mytube/silero_vad.onnx',
}
MEDIA = ('.mp4', '.mp3', '.m4a', '.mov', '.mkv', '.webm', '.wav', '.aac', '.flac', '.ogg')
SR = 16000
PRE_ROLL, PAD = 0.3, 0.3          # audio kept before each utterance; silence added around it
MAX_LINE = 32                      # characters per subtitle line before it is split


def say(*a):
    print(*a, flush=True)


def ensure_packages():
    need = []
    for mod, pkg in (('numpy', 'numpy'), ('sherpa_onnx', 'sherpa-onnx')):
        try:
            __import__(mod)
        except ImportError:
            need.append(pkg)
    if shutil.which('ffmpeg') is None:
        try:
            import imageio_ffmpeg  # noqa: F401
        except ImportError:
            need.append('imageio-ffmpeg')
    if need:
        say('初回の準備：必要な部品をインストールしています…', ' '.join(need))
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--user', '-q', *need], check=True)


def ffmpeg_path():
    path = shutil.which('ffmpeg')
    if path:
        return path
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def ensure_models():
    os.makedirs(DATA, exist_ok=True)
    for name, url in FILES.items():
        path = os.path.join(DATA, name)
        if os.path.exists(path) and os.path.getsize(path) > 0:
            continue
        say(f'初回の準備：AIのデータをダウンロード中 {name} …')
        tmp = path + '.part'
        with urllib.request.urlopen(url) as r, open(tmp, 'wb') as f:
            total = int(r.headers.get('content-length') or 0)
            got = 0
            while True:
                b = r.read(1 << 20)
                if not b:
                    break
                f.write(b)
                got += len(b)
                if total:
                    print(f'\r  {got * 100 // total}%', end='', flush=True)
        print()
        os.replace(tmp, path)


def load_words():
    path = os.path.join(HERE, '優先する言葉.txt')
    if not os.path.exists(path):
        return None
    words = [w.strip() for w in open(path, encoding='utf-8-sig').read().splitlines() if w.strip()]
    if not words:
        return None
    out = os.path.join(DATA, 'hotwords.txt')
    open(out, 'w', encoding='utf-8').write('\n'.join(words) + '\n')
    say('優先する言葉：' + '、'.join(words))
    return out


def recognizer(hotwords):
    import sherpa_onnx
    p = lambda n: os.path.join(DATA, n)
    extra = dict(hotwords_file=hotwords, hotwords_score=2.5, modeling_unit='cjkchar') if hotwords else {}
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=p('encoder-epoch-99-avg-1.onnx'), decoder=p('decoder-epoch-99-avg-1.onnx'),
        joiner=p('joiner-epoch-99-avg-1.onnx'), tokens=p('tokens.txt'),
        num_threads=max(1, (os.cpu_count() or 4) - 1), decoding_method='modified_beam_search',
        max_active_paths=8, **extra)


def read_audio(path):
    import numpy as np
    raw = subprocess.run([ffmpeg_path(), '-v', 'error', '-i', path, '-vn', '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).copy()


def utterances(x):
    """Speech pieces (start, end) in samples, found with Silero VAD after evening out the volume."""
    import numpy as np, sherpa_onnx
    # Quiet recordings: raise to a steady level first (VAD misses quiet speech).
    level, y = 0.07, x.copy()
    for i in range(0, len(y), 512):
        w = y[i:i + 512]
        r = float(np.sqrt((w * w).mean())) if len(w) else 0.0
        level = 0.7 * level + 0.3 * r if r > level else max(level * 0.99, 0.0007)
        y[i:i + 512] = w * min(100.0, max(1.0, 0.07 / level))
    cfg = sherpa_onnx.VadModelConfig()
    cfg.silero_vad.model = os.path.join(DATA, 'silero_vad.onnx')
    cfg.silero_vad.threshold = 0.3
    cfg.silero_vad.min_silence_duration = 0.3
    cfg.silero_vad.min_speech_duration = 0.15
    cfg.silero_vad.max_speech_duration = 8
    cfg.sample_rate = SR
    vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=60)
    out = []

    def drain():
        while not vad.empty():
            s = vad.front.start
            out.append((s, s + len(vad.front.samples)))
            vad.pop()
    for i in range(0, len(y), 512):
        vad.accept_waveform(y[i:i + 512])
        drain()
    vad.flush()
    drain()
    # Pieces split by a very short gap belong to one phrase (森|永のおいしい): join them.
    merged = []
    for s, e in out:
        if merged and s - merged[-1][1] < 0.3 * SR and e - merged[-1][0] < 8 * SR:
            merged[-1] = (merged[-1][0], e)
        else:
            merged.append((s, e))
    return y, merged


def kana_repeats_to_hiragana(t):
    def hira(m):
        return ''.join(chr(ord(c) - 0x60) if 'ァ' <= c <= 'ヶ' else c for c in m.group(0))
    return re.sub(r'([ぁ-ゖァ-ヶ]{2})\1+', hira, t)


def srt_time(t):
    t = max(0.0, t)
    h, m, s = int(t // 3600), int(t % 3600 // 60), t % 60
    return f'{h:02d}:{m:02d}:{int(s):02d},{int(round((s - int(s)) * 1000)) % 1000:03d}'


def transcribe(path, rec):
    import numpy as np
    x = read_audio(path)
    if not len(x):
        return []
    y, pieces = utterances(x)
    pad = np.zeros(int(PAD * SR), np.float32)
    streams, spans = [], []
    for s, e in pieces:
        a = max(0, s - int(PRE_ROLL * SR))
        st = rec.create_stream()
        st.accept_waveform(SR, np.concatenate([pad, y[a:e], pad]))
        streams.append(st)
        spans.append((a, e))
    for i in range(0, len(streams), 16):
        rec.decode_streams(streams[i:i + 16])
    cues = []
    for st, (a, e) in zip(streams, spans):
        res = st.result
        toks, times = list(res.tokens), list(res.timestamps)
        if not ''.join(toks).strip():
            continue
        start = a / SR
        # Split long pieces into lines at the biggest pause near each MAX_LINE characters.
        lines, cur, cur_t = [], [], []
        for tok, tt in zip(toks, times):
            cur.append(tok)
            cur_t.append(tt)
            if len(''.join(cur)) >= MAX_LINE:
                gaps = [cur_t[k + 1] - cur_t[k] for k in range(len(cur_t) - 1)]
                half = len(gaps) // 2   # cut in the second half so no tiny line is left
                k = max(range(half, len(gaps)), key=lambda j: gaps[j]) + 1 if len(gaps) > half else len(cur)
                lines.append((cur[:k], cur_t[:k]))
                cur, cur_t = cur[k:], cur_t[k:]
        if cur:
            lines.append((cur, cur_t))
        for n, (lt, ltimes) in enumerate(lines):
            t0 = start + max(0.0, ltimes[0] - PAD) if n else start + max(0.0, ltimes[0] - PAD - 0.2)
            t1 = start + (lines[n + 1][1][0] - PAD) if n + 1 < len(lines) else e / SR + 0.2
            text = kana_repeats_to_hiragana(''.join(lt)).strip()
            if text:
                cues.append([t0, max(t1, t0 + 0.8), text])
    for i in range(len(cues) - 1):            # no overlaps
        cues[i][1] = min(cues[i][1], cues[i + 1][0] - 0.01)
    return cues


def main(args):
    targets = []
    for a in args:
        a = a.strip('"')
        if os.path.isdir(a):
            for root, _, files in os.walk(a):
                targets += [os.path.join(root, f) for f in sorted(files) if f.lower().endswith(MEDIA)]
        elif a.lower().endswith(MEDIA):
            targets.append(a)
    if not targets:
        say('動画・音声ファイル（またはフォルダ）を「字幕を作る.bat」の上にドラッグしてください。')
        return
    ensure_packages()
    ensure_models()
    rec = recognizer(load_words())
    for n, path in enumerate(targets, 1):
        out = os.path.splitext(path)[0] + '.srt'
        say(f'[{n}/{len(targets)}] {os.path.basename(path)}')
        started = time.time()
        try:
            cues = transcribe(path, rec)
        except subprocess.CalledProcessError:
            say('  読み込めませんでした（音声のないファイル？）')
            continue
        with open(out, 'w', encoding='utf-8') as f:
            for i, (a, b, t) in enumerate(cues, 1):
                f.write(f'{i}\n{srt_time(a)} --> {srt_time(b)}\n{t}\n\n')
        say(f'  → {os.path.basename(out)}（{len(cues)}行、{time.time() - started:.0f}秒）')
    say('完了しました。動画と .srt をいっしょにiPadのMyTubeで保存してください。')


if __name__ == '__main__':
    main(sys.argv[1:])
