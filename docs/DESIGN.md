# 如期（Cadence）— macOS Native Visual Hierarchy Rules (Inset Grouped & One-Signal Layering)

> **Core Principle**: *"Structure should be felt, not seen."* Neither card-in-card AI clutter nor borderless floating text. Every visual boundary uses **exactly one** perceptible signal.

1. **One Signal Per Level (单信号分层，不叠加也不全省)**
   - **Canvas → Group (`surface`)**: Subtle tonal step (`ΔL* ≥ 4.5` in dark; light uses `#FFFFFF` + `1.17` hairline border) + `radii.card (10px)`. Keep **≤ 4 surfaces** on screen; **zero nested surfaces** (no card-in-card).
   - **Group → Rows (Inset Grouped)**: Put multiple related rows inside **one** `surface` container, separated by **inset 1px `divider`** (`marginLeft: 12`, `marginRight: 12`, low contrast `1.15–1.20`). **Never draw a divider after the last row** (*draw each border once*). Never give individual rows their own bordered card.
   - **Recessed Input / Strip (`well`)**: Inputs, model picker trigger, and compact history strip use `well` (slightly darker in dark mode, warmer/darker in light mode) to signal interactivity.
   - **Canvas → Floating Overlay (`overlay`)**: Popovers, menus, and toasts are the only elements using `overlay` + `1px border` + shadow.
2. **Fixed Header Anchor & Scroll Edge (固定页头锚点)**
   - Both the main header (`任务 / 新建 / 设置`) and the task detail header MUST live **outside** `<Scroll>` (`flexShrink: 0`), separated from scrolling content by a single full-width `1px divider` (scroll edge hairline).
   - At most **one** `primaryButton` per viewport; in Task Detail (a reading view), `立即运行` uses `secondaryButton`.
3. **Typography, Contrast & Rhythm (字阶、对比度与节奏)**
   - Minimum font size `>= 12px`. The scale is a macOS desktop tool's: caption 12 / body 13 / base 14 / title 15 / heading & display 17, with line heights 18 / 21 / 21 / 22 / 24. All three text tiers (`textPrimary`, `textSecondary`, `textTertiary`) MUST pass **WCAG AA ≥ 4.5:1** on both `background` and `surface`.
   - Comfortable reading line height (`~1.5×–1.65×` for prose/descriptions); list row spacing-between vs. spacing-within ratio `>= 2.0`.
   - Group titles sit **outside** the `surface` container (`13px`, `textSecondary`, `marginBottom: 8`).
   - Controls: `radii.control (6px)` for buttons/inputs; **Segmented Control** (`segment` / `segmentActive`) for in-place mode switches (like Appearance) so they never look identical to top-level navigation tabs; `radii.pill` only for switches and toasts.
4. **Zero Decorative AI Slop & Zero Redundancy (不可退让红线)**
   - **No decorative icon boxes** in task rows or empty states.
   - **No left-stripe callout bars** and no dashed boxes.
   - **No redundant metadata**: never repeat task status/timestamp in Result area when History bar already shows it; never show format noise (`· 表格`) in task list rows.
   - Tables keep only **one** hairline under the header row (no row-by-row grid lines); KPI grids use inset vertical `1px divider` between columns.
