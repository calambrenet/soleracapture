import { Rect } from '../../shared/core';

export type ToolId =
  | 'select'
  | 'rect'
  | 'filled-rect'
  | 'ellipse'
  | 'arrow'
  | 'line'
  | 'pen'
  | 'highlighter'
  | 'text'
  | 'counter'
  | 'mosaic'
  | 'spotlight'
  | 'crop';

export type WatermarkPreset = 'none' | 'activate-solera' | 'timestamp' | 'image';
export type WatermarkCorner = 'br' | 'bl' | 'tr' | 'tl';

export interface WatermarkConfig {
  preset: WatermarkPreset;
  imagePath: string;
  opacity: number;
  corner: WatermarkCorner;
}

export interface Point {
  x: number;
  y: number;
}

export type Annotation =
  | {
      id: number;
      kind: 'rect' | 'filled-rect' | 'ellipse' | 'arrow' | 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      strokeWidth: number;
    }
  | {
      id: number;
      kind: 'pen' | 'highlighter';
      points: Point[];
      color: string;
      strokeWidth: number;
    }
  | {
      id: number;
      kind: 'text';
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize: number;
    }
  | {
      id: number;
      kind: 'counter';
      x: number;
      y: number;
      num: number;
      color: string;
      radius: number;
    }
  | {
      id: number;
      kind: 'mosaic';
      x: number;
      y: number;
      width: number;
      height: number;
      blockSize: number;
      blur: boolean;
    }
  | {
      id: number;
      kind: 'spotlight';
      x: number;
      y: number;
      width: number;
      height: number;
    };

export interface EditorState {
  annotations: Annotation[];
  crop: Rect | null;
  watermark: WatermarkConfig;
  nextCounter: number;
}

export function createInitialEditorState(): EditorState {
  return {
    annotations: [],
    crop: null,
    watermark: {
      preset: 'none',
      imagePath: '',
      opacity: 0.45,
      corner: 'br',
    },
    nextCounter: 1,
  };
}

export function cloneData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class EditorHistory {
  private stack: EditorState[];
  private index = 0;

  constructor(initial: EditorState = createInitialEditorState()) {
    this.stack = [cloneData(initial)];
  }

  get current(): EditorState {
    return this.stack[this.index];
  }

  push(next: EditorState): void {
    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push(cloneData(next));
    this.index = this.stack.length - 1;
  }

  canUndo(): boolean {
    return this.index > 0;
  }

  canRedo(): boolean {
    return this.index < this.stack.length - 1;
  }

  undo(): EditorState {
    if (this.canUndo())
      this.index--;
    return this.current;
  }

  redo(): EditorState {
    if (this.canRedo())
      this.index++;
    return this.current;
  }
}

export function parseHexRgba(hex: string, alpha = 1): [number, number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return [r / 255, g / 255, b / 255, alpha];
}

export function getAnnotationBounds(ann: Annotation): Rect {
  switch (ann.kind) {
    case 'rect':
    case 'filled-rect':
    case 'ellipse':
    case 'arrow':
    case 'line': {
      const x = Math.min(ann.x1, ann.x2);
      const y = Math.min(ann.y1, ann.y2);
      return {
        x,
        y,
        width: Math.max(8, Math.abs(ann.x2 - ann.x1)),
        height: Math.max(8, Math.abs(ann.y2 - ann.y1)),
      };
    }
    case 'pen':
    case 'highlighter': {
      if (ann.points.length === 0)
        return { x: 0, y: 0, width: 0, height: 0 };
      let minX = ann.points[0].x;
      let maxX = minX;
      let minY = ann.points[0].y;
      let maxY = minY;
      for (const p of ann.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return { x: minX - 4, y: minY - 4, width: maxX - minX + 8, height: maxY - minY + 8 };
    }
    case 'text': {
      const width = Math.max(24, ann.text.length * ann.fontSize * 0.62);
      const height = ann.fontSize * 1.3;
      return { x: ann.x, y: ann.y - ann.fontSize, width, height };
    }
    case 'counter':
      return {
        x: ann.x - ann.radius,
        y: ann.y - ann.radius,
        width: ann.radius * 2,
        height: ann.radius * 2,
      };
    case 'mosaic':
    case 'spotlight':
      return { x: ann.x, y: ann.y, width: ann.width, height: ann.height };
  }
}

export function hitTestAnnotation(annotations: Annotation[], x: number, y: number): Annotation | null {
  const isBackground = (a: Annotation) => a.kind === 'spotlight' || a.kind === 'mosaic';
  // Prefer foreground annotations over background spotlight/mosaic masks
  for (const bgPass of [false, true]) {
    for (let i = annotations.length - 1; i >= 0; i--) {
      const ann = annotations[i];
      if (isBackground(ann) !== bgPass)
        continue;
      const b = getAnnotationBounds(ann);
      if (x >= b.x - 6 && x <= b.x + b.width + 6 && y >= b.y - 6 && y <= b.y + b.height + 6)
        return ann;
    }
  }
  return null;
}

export function translateAnnotation(ann: Annotation, dx: number, dy: number): Annotation {
  switch (ann.kind) {
    case 'rect':
    case 'filled-rect':
    case 'ellipse':
    case 'arrow':
    case 'line':
      return { ...ann, x1: ann.x1 + dx, y1: ann.y1 + dy, x2: ann.x2 + dx, y2: ann.y2 + dy };
    case 'pen':
    case 'highlighter':
      return { ...ann, points: ann.points.map(p => ({ x: p.x + dx, y: p.y + dy })) };
    case 'text':
    case 'counter':
      return { ...ann, x: ann.x + dx, y: ann.y + dy };
    case 'mosaic':
    case 'spotlight':
      return { ...ann, x: ann.x + dx, y: ann.y + dy };
  }
}
