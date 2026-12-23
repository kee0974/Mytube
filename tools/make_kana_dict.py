# Builds kana.bin (used by kana.js to write captions in hiragana) from the mecab-ipadic CSV files:
#   python make_kana_dict.py <mecab-ipadic folder> ../kana.bin
import sys, os, glob, gzip, struct, csv
import numpy as np
SRC, OUT = sys.argv[1:3]
SKIP = {'Noun.org.csv', 'Symbol.csv', 'Filler.csv'}
hira = lambda s: ''.join(chr(ord(c) - 0x60) if 'ァ' <= c <= 'ヶ' else c for c in s)
kanji = lambda s: any('一' <= c <= '鿿' or c in '々〆' for c in s)
kana = lambda s: all('ぁ' <= c <= 'ゖ' or c == 'ー' for c in s)
words = {}
for path in sorted(glob.glob(os.path.join(SRC, '*.csv'))):
    base = os.path.basename(path)
    if base in SKIP: continue
    for r in csv.reader(open(path, encoding='utf-8', newline='')):
        w, l, rr, cost, read = r[0], int(r[1]), int(r[2]), int(r[3]), hira(r[11] if len(r) > 11 else r[0])
        if not kanji(w):
            if base.startswith('Noun') and all('ァ' <= c <= 'ヶ' or c == 'ー' for c in w): continue   # katakana is read as written
            if base in ('Noun.name.csv', 'Noun.place.csv', 'Noun.proper.csv'): continue
            read = hira(w)
        if not kana(read): 
            if not kanji(w): read = ''
            else: continue
        if len(w) > 15 or len(read) > 250: continue
        assert l == rr
        e = words.setdefault(w, {})
        if l not in e or cost < e[l][0]: e[l] = (cost, read)
# Of entries of one word with the same reading, all are kept: they connect differently.
names = sorted(words, key=lambda w: w.encode('utf-16-be'))
m = open(os.path.join(SRC, 'matrix.def'))
R, L = map(int, m.readline().split())
M = np.loadtxt(m, dtype=np.int32)
mat = np.zeros((R, L), np.int16); mat[M[:, 0], M[:, 1]] = np.clip(M[:, 2], -32768, 32767)
rows, ri = np.unique(mat, axis=0, return_inverse=True)
cols, ci = np.unique(rows, axis=1, return_inverse=True)
text = ''.join(names).encode('utf-16-le')
wl = bytes(len(w) for w in names)
ec, ids, costs, rl, rt = bytearray(), [], [], bytearray(), bytearray()
for w in names:
    es = sorted(words[w].items(), key=lambda x: x[1][0]); ec.append(min(255, len(es)))
    for i, (c, rd) in es[:255]:
        ids.append(i); costs.append(c)
        rd = '' if rd == hira(w) else rd
        rl.append(len(rd)); rt += bytes(0xff if c == 'ー' else ord(c) - 0x3041 for c in rd)
head = struct.pack('<8I', 0x4b414e41, len(names), len(ids), len(text) // 2, len(rt), R, cols.shape[0], cols.shape[1])
pad = lambda b: bytes(b) + b'\0' * (-len(b) % 4)
u16 = lambda a: np.asarray(a, '<u2').tobytes()
body = head + b''.join(map(pad, [text, wl, bytes(ec), u16(ids), np.asarray(costs, '<i2').tobytes(), bytes(rl), bytes(rt), u16(ri.ravel()), u16(ci.ravel()), cols.astype('<i2').tobytes()]))
open(OUT, 'wb').write(gzip.compress(body, 9, mtime=0))
print(len(names), 'words', len(ids), 'entries; matrix', cols.shape, 'raw', len(body), 'gz', os.path.getsize(OUT))
