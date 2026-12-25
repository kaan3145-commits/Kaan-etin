# KAD Geometry Engine — Parametric Reconstruction System

A module of **KAD Atlas** that converts measured façades, user-defined regions and
reference images into dimensionally exact, editable 2D drawings and 3D models.

```
01 POINT → 02 LINE → 03 PLANE → 04 SOLID → 05 CAD / BIM OUTPUT
```

The axonometric 3D view is a visualization; the geometry itself is parametric and lives in
real-world millimetre coordinates, so every view and export comes from the same model.

## Quick start

```bash
npm install
npm run dev        # → http://localhost:5173
npm test           # unit + milestone acceptance tests
npm run example    # regenerate the sample outputs in examples/
```

The app opens with the milestone-1 example: a 4200 × 2800 mm wall with five 800 mm panels,
10 mm gaps, 18 mm thick, centred (80 mm side margins). The *Furnished wall* button in the left
panel loads the milestone-2 example built from bricks.

## What works in v0.1

- **2D geometry editor (XZ façade plane)** — point, line and rectangle tools; grid / endpoint /
  axis snapping; drag points (constraint solver keeps H/V, fixed and length constraints);
  closed contours become faces automatically; invalid contours (crossing, open, nested) are
  reported.
- **Parametric panel systems** — count, width, gap, alignment, fill-width mode, offsets,
  per-panel overrides (material, thickness, omit). Changing the wall re-derives every panel.
- **Brick system** — click-to-build furnishing with eight parametric modules, magnetic
  placement, fill and a cut list (see below).
- **Parametric 3D** — thickness, standoff and linear repeat per region; synchronized
  orthographic viewer (isometric, front, top, side), orbit/pan, selection shared with 2D.
- **Reference image** — 4-corner perspective calibration; image rectified onto the façade;
  digitised points keep their pixel coordinates.
- **Technical drawings** — front elevation, plan, section A-A, chain and overall dimensions.
- **Export** — layer-separated DXF (R12, mm), SVG at scale, JSON project (save/reopen,
  fully editable), CSV cut list, GLB visual model. STEP is intentionally disabled until a
  B-Rep kernel (OpenCascade.js) is integrated — meshes are never exported as STEP.
- **Engineering** — typed versioned document (schema v2; v1 projects open unchanged),
  undo/redo, validation, deterministic output, about 500 unit tests including one acceptance
  test per milestone.

Sample outputs: [`examples/`](examples) — `wall-paneling.{kad.json,dxf,svg}` and
`furnished-wall.{kad.json,dxf,svg,csv}`.

## Brick system (milestone 2)

Furnishing a wall works like building with LEGO: pick a brick, move the pointer, click.
A *brick* is a parametric module — a cabinet, a panel, a shelf, a countertop. The document
stores one region per brick: its position, width, height, depth and catalog type. The boards
inside it (sides, bottom, top, back, shelves, kick, doors or drawer fronts) are derived from
that box on every regeneration, so the 2D editor, the 3D model, the drawings and the cut list
always agree, and a brick stays editable after it is placed.

### The eight bricks

| Key | Brick | Türkçe | Default W × H × D (mm) | Rests | Made of |
|---|---|---|---|---|---|
| `1` | Lower cabinet | Alt dolap | 600 × 820 × 580 | on the floor | carcass with doors, 100 mm plinth, 1 shelf |
| `2` | Upper cabinet | Üst dolap | 600 × 720 × 340 | at 1460 mm | carcass with doors, 2 shelves |
| `3` | Tall cabinet | Boy dolap | 600 × 2180 × 580 | on the floor | carcass with doors, 100 mm plinth, 4 shelves |
| `4` | Drawer unit | Çekmeceli modül | 600 × 820 × 580 | on the floor | carcass with 3 drawer fronts, 100 mm plinth |
| `5` | Wall panel | Duvar paneli | 600 × up to the ceiling × 18 | on the floor | one board with a 3 mm joint; a wall skin |
| `6` | Wall shelf | Duvar rafı | 900 × 40 × 250 | where you put it | one board |
| `7` | Open unit | Niş / açık raf | 800 × 800 × 300 | where you put it | open carcass, 1 shelf |
| `8` | Countertop | Tezgâh | 600 × 40 × 600 | on the unit below, else at 820 mm | one board |

Every size is editable inside the range of its type (cabinets 300–1200 mm wide, for
example). Cabinets get one door up to 600 mm and two above unless the door count is set.
Plinth height and the number of shelves, doors or drawers are parameters of the brick; the
catalog lives in [`src/core/blocks/catalog.ts`](src/core/blocks/catalog.ts).

### Placing

1. **Arm a brick** — click it in the *Bricks* palette of the left panel or press its digit
   `1`–`8` (top row or numpad). `B` arms the brick tool with the settings of the selected
   brick, otherwise with the last brush. The right panel shows *Next brick*: type, width
   presets, width / height / depth, materials and parameters.
2. **Aim** — a ghost follows the pointer in the 2D editor and in the 3D view, with its size
   as a label.
   - The brick knows its height: lowers lock to the floor, uppers to 1460 mm, a countertop to
     the top of the unit under the cursor. You only aim sideways.
   - Sideways the ghost is magnetic: contact with a neighbour first, then the wall edge, then
     alignment with bricks on other rows, then a 50 mm grid.
   - Bricks never overlap. Over an occupied slot the ghost slides to the nearest free one; in
     a gap that is too narrow it shrinks to fit, down to the minimum width of its type.
   - Over a wall skin (a lambri panel system, or a wall panel brick under the cursor) the
     brick mounts in front of it; the label then shows the standoff, e.g. `+18`. A wall panel
     itself is never stacked on a wall panel brick: it slides beside it.
   - Ghost colours: blue = will be placed, amber = shrunk to fit a gap, red = blocked (the
     reason is shown next to it).
3. **Click** to place the brick. One click is one undo step.
4. **Click again** without moving the pointer to add the next brick beside the last one —
   click, click, click builds a row.
5. **Shift+click** fills the free run of the row in one step: cabinets, shelves and open
   units repeat at the brush width (the remaining gap is shown), wall panels divide the run
   into equal widths, a countertop spans the run of units below it in one piece.
6. **Alt** switches snapping off: free placement in 1 mm steps, still inside the wall and
   clear of other bricks.
7. `Esc` (or a right-click in the 2D editor) returns to the select tool with the last placed
   brick selected. `Enter` places at the current ghost, `Shift+Enter` fills.

### Editing a placed brick

- **Select** it by clicking in either view. The right panel shows the *Brick* section: type
  (swap in place), X, Z, width, height (empty = up to the ceiling), depth, standoff,
  materials and parameters.
- **`+` handles** at the left, right and top edge of the selected brick (2D editor) add a
  copy in the neighbouring slot; they appear only where there is room. `Shift+←` / `→` /
  `↑` do the same from the keyboard.
- **Drag** the body to move it; it snaps by the same rules as the ghost. **Grips** on the
  left, right and top edge (and the bottom edge of shelves and open units) resize it: the
  edge snaps to neighbours, the wall edge, the edges of other bricks, datum heights and the
  50 mm grid, and stops at the first obstacle and at the size limits of the type.
- **Arrow keys** nudge by 50 mm, `Alt`+arrow by 1 mm; the brick stops flush against
  neighbours and wall edges.
- `Del` removes it. Every edit is one undo step, a whole drag included.

### Furnished-wall example and cut list

`createFurnishedWallExample()` furnishes the 4200 × 2800 mm wall with five clicks through
the same placement rules the editor uses: a tall cabinet, a ceiling-high end panel, then
three fills — five lower cabinets, five upper cabinets and a 3000 mm countertop over the
lowers. That is 13 bricks and 93 boards. Its outputs are committed in
[`examples/`](examples): project file, DXF, SVG and cut list.

The **cut list** (Export → *CSV cut list*) lists every board of the project grouped by
material and size: part, quantity, length, width, thickness, material (semicolon-separated,
millimetres). For the furnished wall it has 14 rows. It is derived from the same solids as
the drawings; grain direction, edge banding and hardware are not part of it yet.

## Shortcuts

`V` select · `P` point · `L` line · `R` rectangle · `F` fit · `Esc` cancel · `Del` delete ·
`Ctrl+Z` / `Ctrl+Shift+Z` undo / redo · space-drag or middle-drag to pan.

Bricks: `1`–`8` arm a brick · `B` brick tool · click place · click again next ·
`Shift+click` fill row · `Alt` free placement · `Enter` / `Shift+Enter` place / fill ·
arrows nudge 50 mm (`Alt`: 1 mm) · `Shift+←/→/↑` add a neighbour.

## Coordinate system

X = width, Y = depth (+Y into the wall), Z = height, millimetres. The wall surface is at
y = 0; components project toward the viewer (negative Y).

## Docs

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — layers, data model, algorithms, decisions
- [`CLAUDE.md`](CLAUDE.md) — engineering rules for development sessions

---

### Türkçe özet

KAD Geometry Engine, ölçüsü girilen bir cepheyi ve kullanıcının tanımladığı bölgeleri
ölçülendirilebilir, düzenlenebilir 2D/3D geometriye ve CAD çıktısına dönüştürür. İlk sürüm
2.5D parametrik cephe modellemeye odaklanır (lambri, panel, niş, raf, dolap gövdesi).
Tek doğru kaynak parametrik belge modelidir; aksonometrik görünüm, plan, kesit ve DXF aynı
geometriden üretilir. Ölçülmemiş değerler "assumed" (varsayım) olarak işaretli kalır.

**Tuğla (brick) sistemi — LEGO gibi tıkla, yerleştir.** Duvar hazır parametrik modüllerle
döşenir. Her tuğla belgede tek bir bölgedir: konumu, genişliği, yüksekliği, derinliği ve
katalog tipi saklanır. İçindeki parçalar (yan, alt, üst, arkalık, raf, baza, kapak veya
çekmece önü) bu kutudan her seferinde yeniden türetilir; bu yüzden 2D editör, 3D model,
çizimler ve kesim listesi hep aynı sonucu verir.

Sekiz tuğla (`1`–`8` tuşları): Alt dolap, Üst dolap, Boy dolap, Çekmeceli modül, Duvar
paneli, Duvar rafı, Niş / açık raf, Tezgâh.

Yerleştirme:

- Tuğlayı sol paneldeki *Bricks* paletinden ya da `1`–`8` tuşlarıyla seçin, imleci 2D
  editörde veya 3D görünümde gezdirin. Önizleme (hayalet) imleci izler: mavi = yerleşir,
  turuncu = boşluğa sığması için daraltıldı, kırmızı = yer yok (nedeni yanında yazar).
- Tuğla yüksekliğini kendi bilir: alt dolap zemine, üst dolap 1460 mm'ye, tezgâh altındaki
  dolabın üstüne kilitlenir. Yatayda önce komşusuna, sonra duvar kenarına, sonra diğer
  sıralardaki tuğlalara, en son 50 mm ızgaraya yapışır. Tuğlalar üst üste binmez; dolu bir
  yere gelen önizleme en yakın boş yere kayar. Lambri ya da duvar paneli üzerine gelen
  tuğla onun önüne monte edilir; duvar paneli ise başka bir duvar panelinin önüne dizilmez.
- **Tıkla**: yerleştirir. **Fareyi oynatmadan tekrar tıkla**: bir sonrakini yanına ekler.
  **Shift+tık**: sıradaki boşluğu tek adımda doldurur (dolaplar tekrarlanır, paneller eşit
  bölünür, tezgâh alttaki dolapların üstünü tek parça kaplar). **Alt**: yakalama olmadan
  1 mm adımla serbest yerleştirme. `Esc`: seçim aracına döner.
- Seçili tuğlanın sol, sağ ve üst kenarındaki `+` tutamaçları komşu yuvaya bir kopyasını
  ekler. Gövdesinden sürükleyerek taşıyın, kenar tutamaçlarından boyutlandırın; ok tuşları
  50 mm, `Alt`+ok 1 mm kaydırır.

Örnek — *Furnished wall* (döşenmiş duvar): 4200 × 2800 mm duvar beş tıkla döşenir; boy
dolap, tavana kadar bitiş paneli, beş alt dolap, beş üst dolap ve 3000 mm tezgâh (13 tuğla,
93 parça). Çıktıları `examples/furnished-wall.*` dosyalarındadır.

Kesim listesi: Export bölümündeki *CSV cut list* düğmesi projedeki bütün parçaları malzeme
ve ölçüye göre gruplar (parça, adet, boy, en, kalınlık, malzeme).
