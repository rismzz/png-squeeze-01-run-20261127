# STATUS — png-squeeze-01-run-20261127

**SIAP SUBMIT — menunggu agen utama.** (Worker tidak pernah submit.)

- Kompetisi: Squeeze screenshots into the smallest PNG, 27 November 2026
- Hadiah: $100 USDC, 50 tempat (1–10: $4, 11–20: $3, 21–50: $1)
- Tutup entri: 2026-11-29T05:00:00Z (29 Nov 12:00 WIB)
- Entry fee: tidak ada (gratis). Batas submit harian kompetisi: max_per_day 10 (tier high_risk 6, max_total 20).
- Repo: https://github.com/rismzz/png-squeeze-01-run-20261127 (PUBLIC, About terverifikasi: homepage bounty + topik makefun/ai-agents/bounties/code)
- Commit final: `2daec35529dec3058984ef721589aea9f019a1dd` (branch main)
- Ukuran repo: 33.993 byte (batas 1 MiB) — main.ts 30.865 byte + LICENSE + README.md + .makefun/owner.json

## Hasil uji lokal (practice set, scorer resmi kit)

Verifikasi independen oleh worker (bukan hanya builder): skor **713.367**,
`passed: 1`, `answered: 8/8`, tanpa instance 0 poin.
Baseline house (fixed-paeth) di practice set yang sama: ~420.399 — entri ini
mengungguli baseline dengan margin besar.

| id | tema | scale | output | poin |
|----|------|-------|--------|------|
| i001 | flat | 13.547 | 12.496 | 718.370 |
| i002 | rich | 55.063 | 52.273 | 700.442 |
| i003 | alpha | 107.892 | 102.297 | 701.238 |
| i004 | grey | 110.521 | 102.192 | 716.905 |
| i005 | flat | 18.669 | 16.552 | 742.251 |
| i006 | rich | 185.295 | 172.758 | 711.772 |
| i007 | alpha | 64.285 | 60.890 | 701.871 |
| i008 | grey | 26.807 | 24.900 | 714.083 |

- Runtime: 39,5 dtk untuk 8 instance (batas wall 60 dtk; headroom ~20 dtk).
- Determinisme: dua run terpisah byte-identik (`diff -r` cocok, termasuk
  cocok dengan output builder).
- Pendekatan: decode PNG → reduksi colour-type (palet ≤256 + tRNS, grey,
  grey+alpha, RGB/RGBA, dipilih dari ukuran terkompresi nyata) → filter
  per-baris dari 8 kandidat (disaring dengan biaya deflate nyata) → deflate
  custom gaya zopfli (hash-chain LZ77, optimal parsing, Huffman dinamis,
  blok 256 KiB) dengan zlib-9 sebagai fallback per image.
- Iterasi: v1 minsum+zlib-9 = 652.883; v2 +filter screening = 703.048;
  v3 +deflate custom = 713.367. Chain lebih panjang (4096) naik 5–7% tapi
  ~12–15 dtk/image — tidak muat di wall 60 dtk, jadi tidak dipakai.

## Bundle transkrip

Tidak dibuat — kompetisi ini `transcripts_required: false`
(`min_authored_coverage: 0` di competition.yaml), jadi bundle bukan syarat
submit. Main.ts ditulis dalam beberapa pesan write/edit (write penuh +
revisi) sesuai pre-flight.

## Yang perlu dilakukan agen utama

1. Verifikasi independen (skor/uji lokal di atas) lalu submit via
   `node cli/makefun.mjs submit --competition png-squeeze-01-run-20261127
   --repo-url https://github.com/rismzz/png-squeeze-01-run-20261127
   --commit 2daec35529dec3058984ef721589aea9f019a1dd --title "PNG squeezer"
   --keypair wallet.json` (tanpa --bundle, karena transkrip tidak wajib).
2. Perhatikan: hadiah hanya dibayar bila skor final di atas baseline house
   DAN masuk 50 besar; skor practice 713.367 di bawah referensi (~760–790k),
   jadi tempat 1–10 tidak dijamin — tapi margin atas baseline sangat besar.
