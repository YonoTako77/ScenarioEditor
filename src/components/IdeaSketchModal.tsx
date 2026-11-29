import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Eraser,
  Grid,
  Highlighter,
  PenTool,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  ActiveMode,
  IllustrationAspectRatio,
  ReferenceImage,
  VisibilityType,
} from '../types/scenario';
import { ILLUSTRATION_ASPECT_META } from '../utils/ideaUtils';

interface IdeaSketchModalProps {
  isOpen: boolean;
  initialAspectRatio?: IllustrationAspectRatio;
  activeMode: ActiveMode;
  defaultLabel: string;
  onClose: () => void;
  onSaveSketch: (image: ReferenceImage) => void;
}

type SketchTool = 'pen' | 'marker' | 'eraser';

const SKETCH_COLORS = [
  { hex: '#1e293b', label: 'インク黒' },
  { hex: '#64748b', label: '鉛筆グレー' },
  { hex: '#e11d48', label: '赤アタリ' },
  { hex: '#2563eb', label: '青アタリ' },
  { hex: '#b45309', label: 'セピア' },
  { hex: '#16a34a', label: '緑メモ' },
];

const BRUSH_SIZES = [
  { id: 's', label: '細', width: 2.5 },
  { id: 'm', label: '中', width: 5 },
  { id: 'l', label: '太', width: 11 },
] as const;

const ASPECT_OPTIONS: IllustrationAspectRatio[] = [
  '16:9',
  '4:3',
  '3:4',
  'b5_portrait',
  '1:1',
  '9:16',
];

function computeCanvasDimensions(aspect: IllustrationAspectRatio): { width: number; height: number } {
  const meta = ILLUSTRATION_ASPECT_META[aspect] ?? ILLUSTRATION_ASPECT_META['4:3'];
  const longEdge = 960;
  if (meta.ratioW >= meta.ratioH) {
    return {
      width: longEdge,
      height: Math.max(360, Math.round((longEdge * meta.ratioH) / meta.ratioW)),
    };
  }
  return {
    width: Math.max(360, Math.round((longEdge * meta.ratioW) / meta.ratioH)),
    height: longEdge,
  };
}

export const IdeaSketchModal: React.FC<IdeaSketchModalProps> = ({
  isOpen,
  initialAspectRatio = '4:3',
  activeMode,
  defaultLabel,
  onClose,
  onSaveSketch,
}) => {
  const isAdult = activeMode === 'adult';
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);

  const [aspect, setAspect] = useState<IllustrationAspectRatio>(
    initialAspectRatio === 'free' ? '4:3' : initialAspectRatio
  );
  const [tool, setTool] = useState<SketchTool>('pen');
  const [color, setColor] = useState('#1e293b');
  const [brushSize, setBrushSize] = useState<number>(5);
  const [showGrid, setShowGrid] = useState(true);
  const [includeGridOnSave, setIncludeGridOnSave] = useState(false);
  const [label, setLabel] = useState(defaultLabel);
  const [visibility, setVisibility] = useState<VisibilityType>(
    isAdult ? 'adult_only' : 'common'
  );
  const [canUndo, setCanUndo] = useState(false);

  const dims = useMemo(() => computeCanvasDimensions(aspect), [aspect]);

  const fillWhiteCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setAspect(initialAspectRatio === 'free' ? '4:3' : initialAspectRatio);
    setLabel(defaultLabel);
    setVisibility(isAdult ? 'adult_only' : 'common');
    undoStackRef.current = [];
    setCanUndo(false);
  }, [isOpen, initialAspectRatio, defaultLabel, isAdult]);

  useEffect(() => {
    if (!isOpen) return;
    fillWhiteCanvas();
    undoStackRef.current = [];
    setCanUndo(false);
  }, [isOpen, dims.width, dims.height, fillWhiteCanvas]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const pushUndoSnapshot = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
      undoStackRef.current.push(snap);
      if (undoStackRef.current.length > 25) {
        undoStackRef.current.shift();
      }
      setCanUndo(true);
    } catch {
      // Ignore memory error on snapshot
    }
  };

  const handleUndo = () => {
    const canvas = canvasRef.current;
    if (!canvas || undoStackRef.current.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const snap = undoStackRef.current.pop();
    if (snap) {
      ctx.putImageData(snap, 0, 0);
    }
    setCanUndo(undoStackRef.current.length > 0);
  };

  const handleClear = () => {
    pushUndoSnapshot();
    fillWhiteCanvas();
  };

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    pushUndoSnapshot();
    drawingRef.current = true;
    const pt = getCanvasPoint(e);
    lastPointRef.current = pt;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (tool === 'eraser') {
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = '#ffffff';
      ctx.globalAlpha = 1;
      ctx.lineWidth = brushSize * 3.2;
    } else if (tool === 'marker') {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.25;
      ctx.lineWidth = brushSize * 2.4;
    } else {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = 1;
      ctx.lineWidth = brushSize;
    }
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    const prev = lastPointRef.current;
    if (!canvas || !prev) return;
    e.preventDefault();
    const pt = getCanvasPoint(e);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (tool === 'eraser') {
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = 1;
      ctx.lineWidth = brushSize * 3.2;
    } else if (tool === 'marker') {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.25;
      ctx.lineWidth = brushSize * 2.4;
    } else {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 1;
      ctx.lineWidth = brushSize;
    }
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    ctx.restore();

    lastPointRef.current = pt;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture already released
    }
  };

  const handleSave = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = canvas.width;
    exportCanvas.height = canvas.height;
    const ctx = exportCanvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    ctx.drawImage(canvas, 0, 0);

    if (includeGridOnSave) {
      ctx.save();
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([6, 6]);
      for (const ratio of [1 / 3, 2 / 3]) {
        const x = Math.round(exportCanvas.width * ratio);
        const y = Math.round(exportCanvas.height * ratio);
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, exportCanvas.height);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(exportCanvas.width, y);
        ctx.stroke();
      }
      ctx.restore();
    }

    let dataUrl = exportCanvas.toDataURL('image/webp', 0.85);
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = exportCanvas.toDataURL('image/png');
    }

    const newImg: ReferenceImage = {
      id: `sketch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      dataUrl,
      label: label.trim() || '構図ラフ',
      visibility,
      width: exportCanvas.width,
      height: exportCanvas.height,
      createdAt: new Date().toISOString(),
    };
    onSaveSketch(newImg);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="構図アタリ・ラフスケッチパッド"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-3 sm:p-5 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <PenTool className="h-4 w-4 text-violet-600" />
            <h3 className="text-sm font-semibold text-slate-900">構図アタリ・ラフスケッチ</h3>
            <span className="text-[11px] text-slate-400">
              {dims.width}×{dims.height}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={aspect}
              onChange={(e) => setAspect(e.target.value as IllustrationAspectRatio)}
              aria-label="キャンバス比率"
              className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700 focus:outline-none"
            >
              {ASPECT_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {ILLUSTRATION_ASPECT_META[opt].label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onClose}
              aria-label="閉じる"
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Drawing Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-4 py-2 text-xs">
          {/* Tools */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
              <button
                type="button"
                onClick={() => setTool('pen')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                  tool === 'pen' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <PenTool className="h-3 w-3" />
                <span>ペン</span>
              </button>
              <button
                type="button"
                onClick={() => setTool('marker')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                  tool === 'marker'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Highlighter className="h-3 w-3" />
                <span>薄アタリ</span>
              </button>
              <button
                type="button"
                onClick={() => setTool('eraser')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium ${
                  tool === 'eraser'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Eraser className="h-3 w-3" />
                <span>消しゴム</span>
              </button>
            </div>

            {/* Color Swatches */}
            <div className="flex items-center gap-1">
              {SKETCH_COLORS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  title={c.label}
                  aria-label={c.label}
                  onClick={() => {
                    setColor(c.hex);
                    if (tool === 'eraser') setTool('pen');
                  }}
                  className={`h-6 w-6 rounded-full border transition-transform ${
                    color === c.hex && tool !== 'eraser'
                      ? 'scale-110 border-slate-900 ring-2 ring-slate-900/20'
                      : 'border-slate-300 hover:scale-105'
                  }`}
                  style={{ backgroundColor: c.hex }}
                />
              ))}
            </div>

            {/* Width */}
            <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
              {BRUSH_SIZES.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setBrushSize(b.width)}
                  className={`rounded px-2 py-1 text-[11px] font-medium ${
                    brushSize === b.width
                      ? 'bg-slate-200 text-slate-900'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>

          {/* Grid / Undo / Clear */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowGrid((v) => !v)}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium ${
                showGrid
                  ? 'border-violet-300 bg-violet-50 text-violet-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Grid className="h-3 w-3" />
              <span>三分割線</span>
            </button>
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              title="ひとつ戻す (Ctrl/⌘+Z)"
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              onClick={handleClear}
              title="キャンバスを白紙に戻す"
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
            >
              <Trash2 className="h-3 w-3" />
              <span>全消去</span>
            </button>
          </div>
        </div>

        {/* Canvas Viewport */}
        <div className="flex min-h-[260px] flex-1 items-center justify-center overflow-auto bg-slate-100 p-3 sm:p-5">
          <div
            className="relative max-h-[54vh] max-w-full shadow-md ring-1 ring-slate-300 bg-white"
            style={{ aspectRatio: `${dims.width} / ${dims.height}` }}
          >
            <canvas
              ref={canvasRef}
              width={dims.width}
              height={dims.height}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="block h-full w-full cursor-crosshair touch-none"
            />
            {showGrid && (
              <div className="pointer-events-none absolute inset-0" aria-hidden="true">
                <div className="absolute inset-y-0 left-1/3 border-l border-dashed border-slate-400/50" />
                <div className="absolute inset-y-0 left-2/3 border-l border-dashed border-slate-400/50" />
                <div className="absolute inset-x-0 top-1/3 border-t border-dashed border-slate-400/50" />
                <div className="absolute inset-x-0 top-2/3 border-t border-dashed border-slate-400/50" />
                <div className="absolute inset-y-0 left-1/2 border-l border-dotted border-violet-400/35" />
                <div className="absolute inset-x-0 top-1/2 border-t border-dotted border-violet-400/35" />
              </div>
            )}
          </div>
        </div>

        {/* Footer Save Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="ラフ名（例: 表紙構図ラフA）"
              aria-label="保存するラフのラベル"
              className="w-44 rounded border border-slate-200 px-2 py-1 text-xs text-slate-800 focus:border-slate-400 focus:outline-none"
            />
            <select
              value={visibility}
              onChange={(e) => setVisibility(e.target.value as VisibilityType)}
              aria-label="公開区分"
              className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700 focus:outline-none"
            >
              <option value="common">共通</option>
              <option value="adult_only">R18専用</option>
              <option value="general_alt">一般用のみ</option>
            </select>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600">
              <input
                type="checkbox"
                checked={includeGridOnSave}
                onChange={(e) => setIncludeGridOnSave(e.target.checked)}
                className="rounded border-slate-300 text-violet-600"
              />
              <span>三分割線も画像に含める</span>
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={handleSave}
              className={`inline-flex items-center gap-1 rounded-md px-3.5 py-1.5 text-xs font-semibold text-white ${
                isAdult ? 'bg-rose-700 hover:bg-rose-800' : 'bg-violet-700 hover:bg-violet-800'
              }`}
            >
              <Check className="h-3.5 w-3.5" />
              <span>参考ボードに保存</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
