import { useState } from 'react';
import { BLOCK_CATALOG } from '../../core/blocks/catalog';
import { blockRect } from '../../core/blocks/geometry';
import { fullImageCorners } from '../../core/calibration/homography';
import { formatMm } from '../../core/drawing/dimensions';
import { createFurnishedWallExample } from '../../core/examples/furnishedWall';
import { createDocument } from '../../core/model/factory';
import type { BlockRegion, Facade, Region } from '../../core/model/types';
import * as ops from '../../core/ops/operations';
import { createWallPanelingExample } from '../../core/examples/wallPaneling';
import type { Solid } from '../../core/parametric/regenerate';
import { useModel } from '../../state/derived';
import { type Selection, type Tool, useStore } from '../../state/store';
import { openProjectFile, saveProject } from './exporters';
import { Section, Toggle } from './fields';

const TOOLS: Array<{ id: Tool; label: string; key: string; hint: string }> = [
  { id: 'select', label: 'Select', key: 'V', hint: 'Select and drag points; drag empty space to pan' },
  { id: 'point', label: 'Point', key: 'P', hint: 'Place reference points' },
  { id: 'line', label: 'Line', key: 'L', hint: 'Connect points into lines and closed contours' },
  { id: 'rect', label: 'Rectangle', key: 'R', hint: 'Rectangular contour with H/V constraints' },
];

function ReferencePanel() {
  const model = useModel();
  const apply = useStore((s) => s.apply);
  const setCalibrating = useStore((s) => s.setCalibrating);
  const beginLive = useStore((s) => s.beginLive);
  const applyLive = useStore((s) => s.applyLive);
  const facade = model.facade;
  const ref = facade.reference;

  const upload = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        const img = new Image();
        img.onload = () => {
          const ok = apply(
            ops.setReference(facade.id, {
              dataUrl,
              pixelWidth: img.naturalWidth,
              pixelHeight: img.naturalHeight,
              corners: fullImageCorners(img.naturalWidth, img.naturalHeight),
              opacity: 0.6,
              visible: true,
            }),
            'Place reference image',
          );
          if (ok) setCalibrating(true);
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    };
    input.click();
  };

  return (
    <Section title="Reference image">
      {ref ? (
        <>
          <img className="ref-thumb" src={ref.dataUrl} alt="Reference" />
          <div className="row">
            <button onClick={() => setCalibrating(true)}>Calibrate corners</button>
            <button onClick={() => apply(ops.setReference(facade.id, null), 'Remove reference image')}>Remove</button>
          </div>
          <Toggle label="Show on façade" checked={ref.visible} onChange={(v) => apply(ops.setReferenceProps(facade.id, { visible: v }), 'Toggle reference')} />
          <label className="field">
            <span className="field-label">Opacity</span>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={ref.opacity}
              onPointerDown={() => beginLive('Reference opacity')}
              onChange={(e) => applyLive(ops.setReferenceProps(facade.id, { opacity: Number(e.target.value) }))}
            />
          </label>
          <p className="hint">
            {ref.pixelWidth} × {ref.pixelHeight} px, mapped onto {facade.width} × {facade.height} mm (4-point perspective correction).
          </p>
        </>
      ) : (
        <>
          <button className="btn-wide" onClick={upload}>
            Place reference image…
          </button>
          <p className="hint">Optional. The image is a tracing aid only; dimensions always come from the entered façade size.</p>
        </>
      )}
    </Section>
  );
}

function BricksPanel() {
  const armed = useStore((s) => (s.tool === 'brick' ? s.brush?.type : undefined));
  const armBrick = useStore((s) => s.armBrick);
  return (
    <Section title="Bricks">
      <div className="brick-grid" data-testid="bricks-palette">
        {BLOCK_CATALOG.map((d) => (
          <button
            key={d.type}
            data-testid={`brick-${d.type}`}
            className={armed === d.type ? 'active' : ''}
            aria-pressed={armed === d.type}
            title={`${d.name}: ${d.width.def} × ${d.toCeiling ? 'ceiling' : d.height.def} × ${d.depth.def} mm (${d.hotkey})`}
            onClick={() => armBrick(d.type)}
          >
            <span className="brick-name">{d.name}</span>
            <span className="brick-tr" lang="tr">
              {d.nameTr}
            </span>
            <kbd className="hotkey">{d.hotkey}</kbd>
          </button>
        ))}
      </div>
      <p className="hint">Pick a brick, click on the wall. Click again for the next one, Shift+click fills the row.</p>
    </Section>
  );
}

function ToolsPanel() {
  const activeRegionId = useStore((s) => s.activeRegionId);
  const setActiveRegion = useStore((s) => s.setActiveRegion);
  const activeName = useModel().facade.regions.find((r) => r.id === activeRegionId)?.name;
  const tool = useStore((s) => s.tool);
  const setTool = useStore((s) => s.setTool);
  const snaps = useStore((s) => s.snaps);
  const setSnaps = useStore((s) => s.setSnaps);
  const showDimensions = useStore((s) => s.showDimensions);
  const setShowDimensions = useStore((s) => s.setShowDimensions);
  return (
    <Section title="Geometry tools">
      <div className="tool-grid">
        {TOOLS.map((t) => (
          <button key={t.id} data-testid={`tool-${t.id}`} className={tool === t.id ? 'active' : ''} title={`${t.hint} (${t.key})`} onClick={() => setTool(t.id)}>
            {t.label}
            <kbd>{t.key}</kbd>
          </button>
        ))}
      </div>
      <div className="active-sketch">
        <span>
          Drawing into: <b>{activeName ?? 'new sketch region'}</b>
        </span>
        {activeName && (
          <button className="btn-link" title="The next contour starts a new sketch region" onClick={() => setActiveRegion(null)}>
            + New region
          </button>
        )}
      </div>
      <div className="snaps">
        <Toggle label="Grid snap" checked={snaps.grid} onChange={(v) => setSnaps({ grid: v })} />
        <Toggle label="Endpoint snap" checked={snaps.endpoint} onChange={(v) => setSnaps({ endpoint: v })} />
        <Toggle label="Axis alignment" checked={snaps.axis} onChange={(v) => setSnaps({ axis: v })} />
        <Toggle label="Dimensions" checked={showDimensions} onChange={setShowDimensions} />
      </div>
    </Section>
  );
}

function TreeItem(p: { label: string; meta?: string; sel: Selection; depth: number; onClick?: () => void; active?: boolean; testId?: string }) {
  const selection = useStore((s) => s.selection);
  const select = useStore((s) => s.select);
  const isSel = !!p.sel && !!selection && selection.kind === p.sel.kind && selection.id === p.sel.id;
  return (
    <li
      data-testid={p.testId}
      className={`tree-item${isSel ? ' selected' : ''}${p.active ? ' active' : ''}`}
      style={{ paddingLeft: 8 + p.depth * 12 }}
      onClick={() => (p.onClick ? p.onClick() : select(p.sel))}
    >
      <span>{p.label}</span>
      {p.meta && <span className="meta">{p.meta}</span>}
    </li>
  );
}

const solidMeta = (s: Solid) => `${Math.round(s.bbox.max.x - s.bbox.min.x)} × ${Math.round(s.bbox.max.z - s.bbox.min.z)} × ${Math.round(s.thickness)}`;

/** The bricks of a façade as one collapsible group. A part row selects its brick: parts are derived, never edited. */
function BrickTree({ facade, solids }: { facade: Facade; solids: Solid[] }) {
  const select = useStore((s) => s.select);
  const [closed, setClosed] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const bricks = facade.regions.filter((r): r is BlockRegion => r.source === 'block');
  if (bricks.length === 0) return null;
  return (
    <>
      <li className={`tree-item tree-group${closed ? '' : ' open'}`} data-testid="bricks-node" style={{ paddingLeft: 44 }} onClick={() => setClosed((c) => !c)}>
        <span>Bricks ({bricks.length})</span>
      </li>
      {!closed &&
        bricks.map((r) => {
          const { x, width } = blockRect(r, facade.height);
          const sel: Selection = { kind: 'region', id: r.id };
          return (
            <div key={r.id}>
              <TreeItem
                testId="bricks-item"
                label={`${openId === r.id ? '▾' : '▸'} ${r.name}`}
                meta={r.visible ? `${formatMm(width)} @ x ${formatMm(x)}` : 'hidden'}
                sel={sel}
                depth={4}
                onClick={() => {
                  select(sel);
                  setOpenId((id) => (id === r.id ? null : r.id));
                }}
              />
              {openId === r.id &&
                solids
                  .filter((s) => s.regionId === r.id)
                  .map((s) => <TreeItem key={s.id} testId="bricks-part" label={s.part?.name ?? 'Part'} meta={solidMeta(s)} sel={null} depth={5} onClick={() => select(sel)} />)}
            </div>
          );
        })}
    </>
  );
}

function HierarchyPanel() {
  const doc = useStore((s) => s.doc);
  const activeRegionId = useStore((s) => s.activeRegionId);
  const select = useStore((s) => s.select);
  const setActiveRegion = useStore((s) => s.setActiveRegion);
  const model = useModel();
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const regionMeta = (r: Region) => {
    const n = model.solids.filter((s) => s.regionId === r.id).length;
    return `${r.semantic} · ${n} solid${n === 1 ? '' : 's'}${r.visible ? '' : ' · hidden'}`;
  };

  return (
    <Section title="Geometry hierarchy">
      <ul className="tree" data-testid="hierarchy">
        <TreeItem label={doc.project.name} meta="project" sel={null} depth={0} />
        {doc.project.spaces.map((space) => (
          <div key={space.id}>
            <TreeItem label={space.name} meta="space" sel={null} depth={1} />
            {space.facades.map((f) => (
              <div key={f.id}>
                <TreeItem label={f.name} meta={`${f.width} × ${f.height}`} sel={{ kind: 'facade', id: f.id }} depth={2} />
                {f.regions.filter((r) => r.source !== 'block').map((r) => (
                  <div key={r.id}>
                    <TreeItem
                      label={`${open[r.id] ? '▾' : '▸'} ${r.name}`}
                      meta={regionMeta(r)}
                      sel={{ kind: 'region', id: r.id }}
                      depth={3}
                      active={r.id === activeRegionId}
                      onClick={() => {
                        select({ kind: 'region', id: r.id });
                        if (r.source === 'sketch') setActiveRegion(r.id);
                        setOpen((o) => ({ ...o, [r.id]: !o[r.id] }));
                      }}
                    />
                    {open[r.id] &&
                      model.solids
                        .filter((s) => s.regionId === r.id)
                        .map((s) => (
                          <TreeItem
                            key={s.id}
                            label={s.panelIndex !== undefined ? `Panel ${s.panelIndex + 1}` : `Solid ${s.faceId.split('/').pop()}${s.instance ? ` #${s.instance + 1}` : ''}`}
                            meta={solidMeta(s)}
                            sel={{ kind: 'solid', id: s.id, regionId: r.id }}
                            depth={4}
                          />
                        ))}
                  </div>
                ))}
                <BrickTree facade={f} solids={model.solids} />
              </div>
            ))}
          </div>
        ))}
      </ul>
    </Section>
  );
}

function ProjectPanel() {
  const load = useStore((s) => s.load);
  return (
    <Section title="Project">
      <div className="row wrap">
        <button onClick={() => load(createDocument({ name: 'New project' }))}>New</button>
        <button onClick={openProjectFile}>Open…</button>
        <button onClick={saveProject}>Save</button>
        <button onClick={() => load(createWallPanelingExample())} data-testid="load-example" title="Parametric wall panelling (milestone 1)">
          Example
        </button>
        <button onClick={() => load(createFurnishedWallExample())} data-testid="load-furnished" title="A wall furnished with bricks: tall cabinet, lower and upper runs, countertop, end panel">
          Furnished wall
        </button>
      </div>
    </Section>
  );
}

export function LeftPanel() {
  return (
    <aside className="panel left-panel">
      <ProjectPanel />
      <ReferencePanel />
      <BricksPanel />
      <ToolsPanel />
      <HierarchyPanel />
    </aside>
  );
}
