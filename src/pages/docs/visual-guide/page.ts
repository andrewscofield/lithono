import type { Loader, PageMeta } from 'lithono';
import {
  parseFocus,
  parseLayers,
  parseView,
  parseZoom,
  type VisualFocus,
  type VisualView,
  type VisualZoom,
} from '@/lib/visual-guide-model.ts';

export const hydrate = false;

export interface VisualGuidePageData {
  zoom: VisualZoom;
  focus: VisualFocus;
  view: VisualView;
  layers: string;
}

export function loader({ url }: Loader): VisualGuidePageData {
  const zoom = parseZoom(url.searchParams.get('zoom'), 'blueprint');
  const focus = parseFocus(url.searchParams.get('focus'), 'all');
  const view = parseView(url.searchParams.get('view'), 'source');
  const layers = parseLayers(url.searchParams.get('layers'), ['html', 'css', 'ts']).join(',');
  return { zoom, focus, view, layers };
}

export function meta(): PageMeta {
  return {
    title: 'Visual architecture guide · Lithono',
    description:
      'Zoom between colored architecture blocks, file blueprints, and real code to see how Lithono layouts, pages, fragments, and component trios fit together.',
  };
}
