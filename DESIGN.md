# Listen — Dark Audio Studio Design System

Blended from **Spotify** (audio-native warmth, pill primary CTAs, album-art-first dark cocoon) and **Linear** (precision obsidian surfaces, crisp hairline borders, technical hierarchy).

## 1. Color Palette & Tokens

| Token | Value | Role |
|---|---|---|
| `--bg-canvas` | `#090a0b` | Deep obsidian page background |
| `--bg-surface-1` | `#111214` | Primary panels, input bar, tracklist card |
| `--bg-surface-2` | `#18191c` | Elevated hover rows, segmented controls, chips |
| `--bg-surface-3` | `#222428` | Active control pills, pressed states |
| `--border-hairline` | `#23252a` | Subtle structural borders (Linear precision) |
| `--border-strong` | `#34373f` | Interactive hover borders & focus framing |
| `--ink-primary` | `#f7f8f8` | Primary headings, track titles |
| `--ink-secondary` | `#b3b8c2` | Artist names, secondary metadata |
| `--ink-muted` | `#6e737d` | Durations, index numbers, helper hints |
| `--accent` | `#1ed760` | Primary audio green (Spotify) — CTAs, active progress, selected checks |
| `--accent-hover` | `#1fdf64` | Hover state for primary green CTAs |
| `--accent-soft` | `rgba(30, 215, 96, 0.12)` | Active pills, subtle focus glow, completed badge tint |
| `--semantic-error` | `#f3727f` | Failed track status, validation errors |
| `--semantic-warn` | `#ffa42b` | 50-track cap warning, fallback format notice |
| `--semantic-info` | `#539df5` | Spotify match indicator, downloading state |

## 2. Typography
- **Sans (`Geist`)**: Clean geometric UI text, tight tracking (`-0.025em`) on headings, tabular numbers (`tabular-nums`) for track counts and durations.
- **Mono (`Geist Mono`)**: Bitrates (`320 kbps`), file formats (`MP3`, `M4A`, `ZIP`), track numbers (`01`), provider status pills.

## 3. Geometry & Elevation
- **Primary CTAs & Mode Pills:** Full pill (`rounded-full`) for tactile audio-player controls.
- **Panels & Tracklist Containers:** `rounded-2xl` (`16px`) with `1px solid var(--border-hairline)` and soft drop shadows (`0 12px 32px rgba(0, 0, 0, 0.45)`).
- **Track Rows & Cover Art:** `rounded-xl` rows with `rounded-lg` square album thumbnails (`44×44` in list, `72×72` in single/header cards).
- **Content-first darkness:** Keep chrome neutral and understated so album cover art and emerald progress indicators stand out cleanly.

## 4. Interaction Principles
- Dense, scannable track rows (Spotify playlist density) without visual clutter.
- Instant visual feedback: pasted URLs auto-badge platform (`YouTube` / `Spotify`) and mode (`Single` / `Playlist`).
- Sticky bottom action dock during playlist selection & active ZIP downloads so progress and primary action are always reachable on mobile and desktop.
