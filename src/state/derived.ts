import { useMemo } from 'react';
import type { Drawing } from '../core/drawing/types';
import type { FacadeModel } from '../core/parametric/regenerate';
import { getDrawings, getModel } from './modelCache';
import { useStore } from './store';

export { getDrawings, getModel } from './modelCache';

export function useModel(): FacadeModel {
  const doc = useStore((s) => s.doc);
  const facadeId = useStore((s) => s.activeFacadeId);
  return useMemo(() => getModel(doc, facadeId), [doc, facadeId]);
}

export function useDrawings(): Drawing[] {
  const m = useModel();
  return useMemo(() => getDrawings(m), [m]);
}
