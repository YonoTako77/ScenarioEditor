import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Download,
  Eraser,
  ExternalLink,
  FileImage,
  Grid,
  Hand,
  Highlighter,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Maximize2,
  MessageCircle,
  Minus,
  Move,
  PenTool,
  Plus,
  Printer,
  Send,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  ActiveMode,
  CharacterData,
  IdeaNoteData,
  IllustrationAssetData,
  MangaBindingDirection,
  MangaNameBubblePlacement,
  MangaNameGuideId,
  MangaNamePageAsset,
  MangaPage,
  MangaPanel,
  MangaSpeech,
  SceneData,
  WorldSettingData,
} from '../types/scenario';
import {
  MANGA_SPEECH_TYPE_META,
  buildMangaSpreads,
  compileMangaSpeechText,
  countPageStats,
  getMangaPageSideInfo,
} from '../utils/mangaEngine';
import {
  MANGA_NAME_CANVAS_HEIGHT,
  MANGA_NAME_CANVAS_WIDTH,
  MANGA_NAME_GUIDE_TEMPLATES,
  MANGA_NAME_ZOOM_MAX,
  MANGA_NAME_ZOOM_PRESETS,
  MANGA_SPREAD_ZOOM_MAX,
  MANGA_SPREAD_ZOOM_PRESETS,
  buildAutoBubblePlacements,
  buildMangaPageSummaryForIllustration,
  clampMangaNameZoom,
  composeMangaNamePageDataUrl,
  computeMangaNameFitScale,
  computeMangaNameFitWidthScale,
  computeMangaSpreadFitScale,
  computeScaledBubbleStyle,
  downloadMangaNameContactSheetPng,
  downloadMangaNamePagePng,
  drawMangaNameGuideOverlay,
  getMangaNameForPage,
  stepMangaNameZoom,
  upsertMangaNameForPage,
  type MangaNameZoomMode,
  type MangaSpreadZoomMode,
} from '../utils/mangaNameUtils';
import { compressImageFileToDataUrl, filterReferenceImagesForMode } from '../utils/imageUtils';
import { getVisibleIllustrationImages } from '../utils/illustrationUtils';
import {
  clampMarkerOpacity,
  clearCanvas2D,
  commitOverlayStrokeToMain,
  DEFAULT_MANGA_TONE_OPACITY,
  drawIncrementalSmoothSegment,
  ERASER_WIDTH_MULTIPLIER,
  finalizeIncrementalSmoothStroke,
  MARKER_OPACITY_MAX,
  MARKER_OPACITY_MIN,
  MARKER_WIDTH_MULTIPLIER,
  renderOverlayMarkerStroke,
  resolveSnappedLineEnd,
  shouldAppendStrokePoint,
  type StrokePoint,
} from '../utils/canvasStrokeEngine';

export interface MangaNameRegisterPagePayload {
  pageIndex: number;
  pageNumber: number;
  dataUrl: string;
  summary: string;
  existingIllustrationId?: string;
}

interface MangaNameStudioProps {
  scene: SceneData;
  pages: MangaPage[];
  characters: CharacterData[];
  worldSettings: WorldSettingData[];
  ideas: IdeaNoteData[];
  illustrations: IllustrationAssetData[];
  activeMode: ActiveMode;
  binding: MangaBindingDirection;
  startPage: number;
  initialPageIndex?: number;
  initialJumpNonce?: number;
  onUpdateScene: (updated: SceneData) => void;
  onAddPage: (count?: number) => void;
  onUpdatePageNote: (pageIndex: number, note: string) => void;
  onAddPanel: (pageIndex: number) => void;
  onUpdatePanel: (pageIndex: number, panelIndex: number, patch: Partial<MangaPanel>) => void;
  onAddSpeech: (pageIndex: number, panelIndex: number) => void;
  onUpdateSpeech: (
    pageIndex: number,
    panelIndex: number,
    speechIndex: number,
    patch: Partial<MangaSpeech>
  ) => void;
  onRegisterNameToIllustrations: (
    scene: SceneData,
    payloads: MangaNameRegisterPagePayload[]
  ) => { createdCount: number; updatedCount: number; firstIllustrationId?: string };
  onOpenIllustration: (illustrationId: string) => void;
}

type StudioMode = 'draw' | 'spread';
type DrawTool = 'pen' | 'marker' | 'line' | 'eraser' | 'hand';

const ZOOM_SESSION_STORAGE_KEY = 'foliocraft_manga_name_zoom_v1';

interface PersistedZoomState {
  drawZoomMode: MangaNameZoomMode;
  drawCustomZoom: number;
  spreadZoomMode: MangaSpreadZoomMode;
  spreadCustomZoom: number;
}

function loadPersistedZoomState(): PersistedZoomState {
  const fallback: PersistedZoomState = {
    drawZoomMode: 'fit',
    drawCustomZoom: 1.0,
    spreadZoomMode: 'fit',
    spreadCustomZoom: 1.0,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.sessionStorage.getItem(ZOOM_SESSION_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedZoomState>;
    const drawZoomMode: MangaNameZoomMode =
      parsed.drawZoomMode === 'fit' ||
      parsed.drawZoomMode === 'fit-width' ||
      parsed.drawZoomMode === 'custom'
        ? parsed.drawZoomMode
        : 'fit';
    const spreadZoomMode: MangaSpreadZoomMode =
      parsed.spreadZoomMode === 'fit' || parsed.spreadZoomMode === 'custom'
        ? parsed.spreadZoomMode
        : 'fit';
    return {
      drawZoomMode,
      drawCustomZoom:
        typeof parsed.drawCustomZoom === 'number'
          ? clampMangaNameZoom(parsed.drawCustomZoom)
          : 1.0,
      spreadZoomMode,
      spreadCustomZoom:
        typeof parsed.spreadCustomZoom === 'number'
          ? clampMangaNameZoom(parsed.spreadCustomZoom, MANGA_SPREAD_ZOOM_MAX)
          : 1.0,
    };
  } catch {
    return fallback;
  }
}

interface UnderlayItem {
  id: string;
  group: 'idea' | 'illustration' | 'character';
  sourceTitle: string;
  label: string;
  dataUrl: string;
}

const PEN_COLORS = [
  { id: 'ink', label: 'インク黒', value: '#1e293b' },
  { id: 'pencil', label: '鉛筆グレー', value: '#64748b' },
  { id: 'red', label: '赤アタリ', value: '#e11d48' },
  { id: 'blue', label: '青アタリ', value: '#2563eb' },
  { id: 'green', label: '緑メモ', value: '#16a34a' },
] as const;

const BRUSH_SIZES = [
  { id: 'thin', label: '細', px: 2 },
  { id: 'medium', label: '中', px: 4 },
  { id: 'thick', label: '太', px: 9 },
] as const;

const MAX_UNDO_STEPS = 20;

export const MangaNameStudio: React.FC<MangaNameStudioProps> = ({
  scene,
  pages,
  characters,
  worldSettings,
  ideas,
  illustrations,
  activeMode,
  binding,
  startPage,
  initialPageIndex,
  initialJumpNonce,
  onUpdateScene,
  onAddPage,
  onUpdatePageNote,
  onAddPanel,
  onUpdatePanel,
  onAddSpeech,
  onUpdateSpeech,
  onRegisterNameToIllustrations,
  onOpenIllustration,
}) => {
  const isAdult = activeMode === 'adult';

  const [studioMode, setStudioMode] = useState<StudioMode>('draw');
  const [activePageIndex, setActivePageIndex] = useState<number>(() =>
    Math.max(0, Math.min(initialPageIndex ?? 0, Math.max(0, pages.length - 1)))
  );
  const [spreadCursor, setSpreadCursor] = useState<number>(0);

  // Drawing tool state
  const [tool, setTool] = useState<DrawTool>('pen');
  const [penColor, setPenColor] = useState<string>(PEN_COLORS[0].value);
  const [brushSize, setBrushSize] = useState<number>(BRUSH_SIZES[1].px);
  const [markerOpacity, setMarkerOpacity] = useState<number>(DEFAULT_MANGA_TONE_OPACITY);
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [showBubbles, setShowBubbles] = useState<boolean>(true);
  const [bubbleMoveMode, setBubbleMoveMode] = useState<boolean>(false);
  const [selectedBubbleId, setSelectedBubbleId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState<boolean>(false);
  const [undoCount, setUndoCount] = useState<number>(0);

  // Option 2: Tracing underlay state
  const [showUnderlayPicker, setShowUnderlayPicker] = useState<boolean>(false);
  const [underlayGroupFilter, setUnderlayGroupFilter] = useState<'all' | 'idea' | 'illustration' | 'character'>('all');
  const [underlay, setUnderlay] = useState<UnderlayItem | null>(null);
  const [underlayOpacity, setUnderlayOpacity] = useState<number>(35);

  // Menus & Modals
  const [showRegisterMenu, setShowRegisterMenu] = useState<boolean>(false);
  const [showExportMenu, setShowExportMenu] = useState<boolean>(false);
  const [bakeBubblesOnOutput, setBakeBubblesOnOutput] = useState<boolean>(true);
  const [bakeGuideOnOutput, setBakeGuideOnOutput] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [printSheetOpen, setPrintSheetOpen] = useState<boolean>(false);
  const [printIncludeNotes, setPrintIncludeNotes] = useState<boolean>(true);
  const [isDraggingExternalImage, setIsDraggingExternalImage] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Zoom & Pan state (方式案① + Options 1-4)
  const initialZoomState = useMemo(() => loadPersistedZoomState(), []);
  const [drawZoomMode, setDrawZoomMode] = useState<MangaNameZoomMode>(
    initialZoomState.drawZoomMode
  );
  const [drawCustomZoom, setDrawCustomZoom] = useState<number>(
    initialZoomState.drawCustomZoom
  );
  const [spreadZoomMode, setSpreadZoomMode] = useState<MangaSpreadZoomMode>(
    initialZoomState.spreadZoomMode
  );
  const [spreadCustomZoom, setSpreadCustomZoom] = useState<number>(
    initialZoomState.spreadCustomZoom
  );
  const [drawViewportSize, setDrawViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [spreadViewportSize, setSpreadViewportSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });
  const [showDrawZoomMenu, setShowDrawZoomMenu] = useState<boolean>(false);
  const [showSpreadZoomMenu, setShowSpreadZoomMenu] = useState<boolean>(false);
  const [isSpacePanning, setIsSpacePanning] = useState<boolean>(false);
  const [isPanningDrag, setIsPanningDrag] = useState<boolean>(false);

  // Canvas & viewport refs
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const guideCanvasRef = useRef<HTMLCanvasElement>(null);
  const canvasStageRef = useRef<HTMLDivElement>(null);
  const drawViewportRef = useRef<HTMLDivElement>(null);
  const spreadViewportRef = useRef<HTMLDivElement>(null);
  const imageUploadInputRef = useRef<HTMLInputElement>(null);
  const registerMenuRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const underlayMenuRef = useRef<HTMLDivElement>(null);
  const drawZoomMenuRef = useRef<HTMLDivElement>(null);
  const spreadZoomMenuRef = useRef<HTMLDivElement>(null);

  // Stroke / Undo / Pan refs
  const activeStrokeRef = useRef<{
    pointerId: number;
    tool: Exclude<DrawTool, 'hand'>;
    color: string;
    lineWidth: number;
    opacity: number;
    points: StrokePoint[];
    lineStart: StrokePoint | null;
    lastLineEnd: StrokePoint | null;
  } | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const lastLoadedDataUrlRef = useRef<string | null>(null);
  const panStateRef = useRef<{
    viewport: HTMLDivElement;
    pointerId: number;
    startX: number;
    startY: number;
    startScrollLeft: number;
    startScrollTop: number;
  } | null>(null);
  const draggingBubbleRef = useRef<{
    id: string;
    panelIndex: number;
    speechIndex: number;
    pointerId: number;
  } | null>(null);

  // Persist zoom state in sessionStorage (Option 4)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const payload: PersistedZoomState = {
        drawZoomMode,
        drawCustomZoom,
        spreadZoomMode,
        spreadCustomZoom,
      };
      window.sessionStorage.setItem(ZOOM_SESSION_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [drawZoomMode, drawCustomZoom, spreadZoomMode, spreadCustomZoom]);

  // Measure viewports via ResizeObserver for accurate auto-fit (方式案①)
  useEffect(() => {
    const el = studioMode === 'draw' ? drawViewportRef.current : spreadViewportRef.current;
    if (!el) return;

    const updateSize = () => {
      const next = { width: el.clientWidth, height: el.clientHeight };
      if (studioMode === 'draw') {
        setDrawViewportSize((prev) =>
          prev.width === next.width && prev.height === next.height ? prev : next
        );
      } else {
        setSpreadViewportSize((prev) =>
          prev.width === next.width && prev.height === next.height ? prev : next
        );
      }
    };

    updateSize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateSize);
      return () => window.removeEventListener('resize', updateSize);
    }

    const observer = new ResizeObserver(() => updateSize());
    observer.observe(el);
    return () => observer.disconnect();
  }, [studioMode]);

  const drawEffectiveScale = useMemo(() => {
    if (drawZoomMode === 'fit') {
      return computeMangaNameFitScale(drawViewportSize.width, drawViewportSize.height);
    }
    if (drawZoomMode === 'fit-width') {
      return computeMangaNameFitWidthScale(drawViewportSize.width);
    }
    return clampMangaNameZoom(drawCustomZoom, MANGA_NAME_ZOOM_MAX);
  }, [drawZoomMode, drawCustomZoom, drawViewportSize.width, drawViewportSize.height]);

  const spreadEffectiveScale = useMemo(() => {
    if (spreadZoomMode === 'fit') {
      return computeMangaSpreadFitScale(spreadViewportSize.width, spreadViewportSize.height);
    }
    return clampMangaNameZoom(spreadCustomZoom, MANGA_SPREAD_ZOOM_MAX);
  }, [spreadZoomMode, spreadCustomZoom, spreadViewportSize.width, spreadViewportSize.height]);

  const drawZoomPercent = Math.round(drawEffectiveScale * 100);
  const spreadZoomPercent = Math.round(spreadEffectiveScale * 100);
  const paperWidthPx = Math.round(MANGA_NAME_CANVAS_WIDTH * drawEffectiveScale);
  const paperHeightPx = Math.round(MANGA_NAME_CANVAS_HEIGHT * drawEffectiveScale);
  const spreadPageWidthPx = Math.round(MANGA_NAME_CANVAS_WIDTH * spreadEffectiveScale);
  const spreadPageHeightPx = Math.round(MANGA_NAME_CANVAS_HEIGHT * spreadEffectiveScale);

  const isHandPanActive = studioMode === 'draw' && (tool === 'hand' || isSpacePanning);

  const applyDrawCustomZoom = useCallback(
    (nextScale: number, anchorClient?: { x: number; y: number }) => {
      const clamped = clampMangaNameZoom(nextScale, MANGA_NAME_ZOOM_MAX);
      const vp = drawViewportRef.current;
      const prevScale = drawEffectiveScale;

      if (vp && anchorClient && prevScale > 0) {
        const rect = vp.getBoundingClientRect();
        const offsetX = anchorClient.x - rect.left;
        const offsetY = anchorClient.y - rect.top;
        const contentX = vp.scrollLeft + offsetX;
        const contentY = vp.scrollTop + offsetY;
        const ratio = clamped / prevScale;
        setDrawZoomMode('custom');
        setDrawCustomZoom(clamped);
        requestAnimationFrame(() => {
          vp.scrollLeft = Math.max(0, contentX * ratio - offsetX);
          vp.scrollTop = Math.max(0, contentY * ratio - offsetY);
        });
      } else {
        setDrawZoomMode('custom');
        setDrawCustomZoom(clamped);
      }
    },
    [drawEffectiveScale]
  );

  const applySpreadCustomZoom = useCallback(
    (nextScale: number, anchorClient?: { x: number; y: number }) => {
      const clamped = clampMangaNameZoom(nextScale, MANGA_SPREAD_ZOOM_MAX);
      const vp = spreadViewportRef.current;
      const prevScale = spreadEffectiveScale;

      if (vp && anchorClient && prevScale > 0) {
        const rect = vp.getBoundingClientRect();
        const offsetX = anchorClient.x - rect.left;
        const offsetY = anchorClient.y - rect.top;
        const contentX = vp.scrollLeft + offsetX;
        const contentY = vp.scrollTop + offsetY;
        const ratio = clamped / prevScale;
        setSpreadZoomMode('custom');
        setSpreadCustomZoom(clamped);
        requestAnimationFrame(() => {
          vp.scrollLeft = Math.max(0, contentX * ratio - offsetX);
          vp.scrollTop = Math.max(0, contentY * ratio - offsetY);
        });
      } else {
        setSpreadZoomMode('custom');
        setSpreadCustomZoom(clamped);
      }
    },
    [spreadEffectiveScale]
  );

  const handleStepDrawZoom = useCallback(
    (dir: 1 | -1) => {
      const next = stepMangaNameZoom(drawEffectiveScale, dir, MANGA_NAME_ZOOM_PRESETS);
      applyDrawCustomZoom(next);
    },
    [drawEffectiveScale, applyDrawCustomZoom]
  );

  const handleStepSpreadZoom = useCallback(
    (dir: 1 | -1) => {
      const next = stepMangaNameZoom(spreadEffectiveScale, dir, MANGA_SPREAD_ZOOM_PRESETS);
      applySpreadCustomZoom(next);
    },
    [spreadEffectiveScale, applySpreadCustomZoom]
  );

  // Option 3: Ctrl/Cmd + Wheel smooth cursor-anchored zoom on active viewport
  useEffect(() => {
    const vp = studioMode === 'draw' ? drawViewportRef.current : spreadViewportRef.current;
    if (!vp) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const dir: 1 | -1 = e.deltaY < 0 ? 1 : -1;
      const factor = dir === 1 ? 1.15 : 1 / 1.15;
      if (studioMode === 'draw') {
        applyDrawCustomZoom(drawEffectiveScale * factor, { x: e.clientX, y: e.clientY });
      } else {
        applySpreadCustomZoom(spreadEffectiveScale * factor, { x: e.clientX, y: e.clientY });
      }
    };

    vp.addEventListener('wheel', handleWheel, { passive: false });
    return () => vp.removeEventListener('wheel', handleWheel);
  }, [
    studioMode,
    drawEffectiveScale,
    spreadEffectiveScale,
    applyDrawCustomZoom,
    applySpreadCustomZoom,
  ]);

  // Option 2: Viewport hand-pan pointer handlers (draw & spread)
  const handleViewportPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    allowPan: boolean
  ) => {
    // Allow pan via middle-mouse button anytime, or left-click when hand tool / Space pan is active
    const isMiddleButton = e.button === 1;
    const isPrimaryPan = e.button === 0 && allowPan;
    if (!isMiddleButton && !isPrimaryPan) return;

    const vp = e.currentTarget;
    e.preventDefault();
    vp.setPointerCapture(e.pointerId);
    panStateRef.current = {
      viewport: vp,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startScrollLeft: vp.scrollLeft,
      startScrollTop: vp.scrollTop,
    };
    setIsPanningDrag(true);
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    const dx = e.clientX - pan.startX;
    const dy = e.clientY - pan.startY;
    pan.viewport.scrollLeft = pan.startScrollLeft - dx;
    pan.viewport.scrollTop = pan.startScrollTop - dy;
  };

  const handleViewportPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    if (pan.viewport.hasPointerCapture(e.pointerId)) {
      pan.viewport.releasePointerCapture(e.pointerId);
    }
    panStateRef.current = null;
    setIsPanningDrag(false);
  };

  // Sync external jump requests (e.g., from Daiwari thumbnail or Idea promote)
  useEffect(() => {
    if (typeof initialPageIndex === 'number' && initialPageIndex >= 0) {
      setActivePageIndex(Math.min(initialPageIndex, Math.max(0, pages.length - 1)));
      setStudioMode('draw');
    }
  }, [initialPageIndex, initialJumpNonce, pages.length]);

  // Clamp activePageIndex if pages shrink
  useEffect(() => {
    if (activePageIndex >= pages.length) {
      setActivePageIndex(Math.max(0, pages.length - 1));
    }
  }, [activePageIndex, pages.length]);

  // Close menus on outside click
  useEffect(() => {
    if (
      !showRegisterMenu &&
      !showExportMenu &&
      !showUnderlayPicker &&
      !showDrawZoomMenu &&
      !showSpreadZoomMenu
    ) {
      return;
    }
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (showRegisterMenu && registerMenuRef.current && !registerMenuRef.current.contains(target)) {
        setShowRegisterMenu(false);
      }
      if (showExportMenu && exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setShowExportMenu(false);
      }
      if (showUnderlayPicker && underlayMenuRef.current && !underlayMenuRef.current.contains(target)) {
        setShowUnderlayPicker(false);
      }
      if (showDrawZoomMenu && drawZoomMenuRef.current && !drawZoomMenuRef.current.contains(target)) {
        setShowDrawZoomMenu(false);
      }
      if (showSpreadZoomMenu && spreadZoomMenuRef.current && !spreadZoomMenuRef.current.contains(target)) {
        setShowSpreadZoomMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showRegisterMenu, showExportMenu, showUnderlayPicker, showDrawZoomMenu, showSpreadZoomMenu]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const currentPage = pages[activePageIndex] ?? pages[0];
  const currentPageNumber = startPage + activePageIndex;
  const currentSideInfo = useMemo(
    () => getMangaPageSideInfo(currentPageNumber, binding),
    [currentPageNumber, binding]
  );
  const currentNameAsset = useMemo(
    () => getMangaNameForPage(scene, activePageIndex),
    [scene, activePageIndex]
  );
  const currentGuideId: MangaNameGuideId = currentNameAsset?.guideTemplate ?? 'grid_5';

  const linkedIllustration = useMemo(() => {
    if (!currentNameAsset?.linkedIllustrationId) return undefined;
    return illustrations.find((it) => it.id === currentNameAsset.linkedIllustrationId);
  }, [currentNameAsset?.linkedIllustrationId, illustrations]);

  const spreads = useMemo(
    () => buildMangaSpreads(pages, startPage, binding),
    [pages, startPage, binding]
  );

  // Keep spreadCursor valid
  useEffect(() => {
    if (spreadCursor >= spreads.length) {
      setSpreadCursor(Math.max(0, spreads.length - 1));
    }
  }, [spreadCursor, spreads.length]);

  // Sync spreadCursor when switching into spread mode
  const openSpreadMode = () => {
    const idx = spreads.findIndex(
      (s) => s.left?.pageIndex === activePageIndex || s.right?.pageIndex === activePageIndex
    );
    if (idx >= 0) setSpreadCursor(idx);
    setStudioMode('spread');
  };

  // Option 3: Active page bubbles (auto-placed + manual overrides)
  const activeBubbles = useMemo(() => {
    if (!currentPage) return [];
    return buildAutoBubblePlacements(
      currentPage,
      binding,
      currentGuideId,
      currentNameAsset?.bubbles
    );
  }, [currentPage, binding, currentGuideId, currentNameAsset?.bubbles]);

  // Option 2: Available underlay images from ideas / illustrations / characters
  const underlayItems = useMemo<UnderlayItem[]>(() => {
    const list: UnderlayItem[] = [];
    for (const idea of ideas) {
      const imgs = filterReferenceImagesForMode(idea.images, activeMode);
      imgs.forEach((img) => {
        list.push({
          id: `idea_${idea.id}_${img.id}`,
          group: 'idea',
          sourceTitle: idea.title || '無題のアイディア',
          label: img.label || 'アイディア画像',
          dataUrl: img.dataUrl,
        });
      });
    }
    for (const it of illustrations) {
      const imgs = getVisibleIllustrationImages(it, activeMode);
      imgs.forEach((img) => {
        list.push({
          id: `illust_${it.id}_${img.id}`,
          group: 'illustration',
          sourceTitle: it.title || '無題のイラスト',
          label: img.label || 'イラスト画像',
          dataUrl: img.dataUrl,
        });
      });
    }
    for (const ch of characters) {
      const imgs = filterReferenceImagesForMode(ch.images, activeMode);
      imgs.forEach((img) => {
        list.push({
          id: `char_${ch.id}_${img.id}`,
          group: 'character',
          sourceTitle: ch.common.name || ch.shortName,
          label: img.label || '設定画',
          dataUrl: img.dataUrl,
        });
      });
    }
    return list;
  }, [ideas, illustrations, characters, activeMode]);

  const filteredUnderlayItems = useMemo(
    () =>
      underlayGroupFilter === 'all'
        ? underlayItems
        : underlayItems.filter((u) => u.group === underlayGroupFilter),
    [underlayItems, underlayGroupFilter]
  );

  // Count pages that have drawing data
  const drawnPageCount = useMemo(
    () => (scene.mangaNamePages ?? []).filter((p) => Boolean(p.dataUrl)).length,
    [scene.mangaNamePages]
  );

  // Helper to commit partial changes to current page's MangaNamePageAsset
  const commitNameAssetPatch = useCallback(
    (patch: Partial<MangaNamePageAsset>, targetPageIndex = activePageIndex) => {
      const existing = getMangaNameForPage(scene, targetPageIndex);
      const nextAsset: MangaNamePageAsset = {
        pageIndex: targetPageIndex,
        dataUrl: existing?.dataUrl ?? '',
        width: existing?.width ?? MANGA_NAME_CANVAS_WIDTH,
        height: existing?.height ?? MANGA_NAME_CANVAS_HEIGHT,
        guideTemplate: existing?.guideTemplate ?? 'grid_5',
        bubbles: existing?.bubbles,
        linkedIllustrationId: existing?.linkedIllustrationId,
        ...patch,
      };
      const nextList = upsertMangaNameForPage(scene.mangaNamePages, nextAsset);
      onUpdateScene({
        ...scene,
        mangaNamePages: nextList,
      });
    },
    [scene, activePageIndex, onUpdateScene]
  );

  // Render guide overlay canvas
  useEffect(() => {
    const canvas = guideCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, MANGA_NAME_CANVAS_WIDTH, MANGA_NAME_CANVAS_HEIGHT);
    if (!showGuide) return;
    drawMangaNameGuideOverlay(
      ctx,
      MANGA_NAME_CANVAS_WIDTH,
      MANGA_NAME_CANVAS_HEIGHT,
      currentGuideId,
      binding
    );
  }, [showGuide, currentGuideId, binding, studioMode]);

  // Load current page's drawing onto main canvas when switching pages/scene/returning to draw mode
  useEffect(() => {
    if (studioMode !== 'draw') return;
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const targetUrl = currentNameAsset?.dataUrl ?? '';
    const loadKey = `${scene.sceneId}:${activePageIndex}:${targetUrl.length}:${targetUrl.slice(-24)}`;
    if (lastLoadedDataUrlRef.current === loadKey) return;
    lastLoadedDataUrlRef.current = loadKey;

    activeStrokeRef.current = null;
    clearCanvas2D(previewCanvasRef.current);
    undoStackRef.current = [];
    setUndoCount(0);
    setConfirmClear(false);
    setSelectedBubbleId(null);

    ctx.clearRect(0, 0, MANGA_NAME_CANVAS_WIDTH, MANGA_NAME_CANVAS_HEIGHT);
    if (!targetUrl) return;

    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      ctx.clearRect(0, 0, MANGA_NAME_CANVAS_WIDTH, MANGA_NAME_CANVAS_HEIGHT);
      const scale = Math.min(
        MANGA_NAME_CANVAS_WIDTH / img.naturalWidth,
        MANGA_NAME_CANVAS_HEIGHT / img.naturalHeight
      );
      const drawW = img.naturalWidth * scale;
      const drawH = img.naturalHeight * scale;
      ctx.drawImage(
        img,
        (MANGA_NAME_CANVAS_WIDTH - drawW) / 2,
        (MANGA_NAME_CANVAS_HEIGHT - drawH) / 2,
        drawW,
        drawH
      );
    };
    img.src = targetUrl;
    return () => {
      cancelled = true;
    };
  }, [scene.sceneId, activePageIndex, currentNameAsset?.dataUrl, studioMode]);

  // Save current drawing canvas to scene.mangaNamePages
  const persistCanvasToScene = useCallback(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/webp', 0.86);
    const loadKey = `${scene.sceneId}:${activePageIndex}:${dataUrl.length}:${dataUrl.slice(-24)}`;
    lastLoadedDataUrlRef.current = loadKey;
    commitNameAssetPatch({
      dataUrl,
      width: MANGA_NAME_CANVAS_WIDTH,
      height: MANGA_NAME_CANVAS_HEIGHT,
    });
  }, [scene.sceneId, activePageIndex, commitNameAssetPatch]);

  const pushUndoSnapshot = useCallback(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const snap = ctx.getImageData(0, 0, MANGA_NAME_CANVAS_WIDTH, MANGA_NAME_CANVAS_HEIGHT);
    undoStackRef.current.push(snap);
    if (undoStackRef.current.length > MAX_UNDO_STEPS) {
      undoStackRef.current.shift();
    }
    setUndoCount(undoStackRef.current.length);
  }, []);

  const handleUndo = useCallback(() => {
    activeStrokeRef.current = null;
    clearCanvas2D(previewCanvasRef.current);
    const canvas = drawCanvasRef.current;
    if (!canvas || undoStackRef.current.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const prevSnap = undoStackRef.current.pop();
    if (!prevSnap) return;
    ctx.putImageData(prevSnap, 0, 0);
    setUndoCount(undoStackRef.current.length);
    persistCanvasToScene();
  }, [persistCanvasToScene]);

  const handleClearCanvas = () => {
    activeStrokeRef.current = null;
    clearCanvas2D(previewCanvasRef.current);
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    pushUndoSnapshot();
    ctx.clearRect(0, 0, MANGA_NAME_CANVAS_WIDTH, MANGA_NAME_CANVAS_HEIGHT);
    setConfirmClear(false);
    const loadKey = `${scene.sceneId}:${activePageIndex}:0:`;
    lastLoadedDataUrlRef.current = loadKey;
    commitNameAssetPatch({ dataUrl: '' });
  };

  // Stamp panel guide template directly onto drawing canvas as ink lines
  const handleStampGuideToCanvas = () => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const tpl = MANGA_NAME_GUIDE_TEMPLATES.find((t) => t.id === currentGuideId);
    if (!tpl || tpl.panels.length === 0) {
      showToast('無地以外のコマ割りテンプレートを選択すると枠線を転写できます。');
      return;
    }
    pushUndoSnapshot();
    ctx.save();
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 2.6;
    ctx.setLineDash([]);
    tpl.panels.forEach((rect) => {
      const rx = binding === 'ltr' ? 1 - rect.x - rect.w : rect.x;
      ctx.strokeRect(
        Math.round(rx * MANGA_NAME_CANVAS_WIDTH),
        Math.round(rect.y * MANGA_NAME_CANVAS_HEIGHT),
        Math.round(rect.w * MANGA_NAME_CANVAS_WIDTH),
        Math.round(rect.h * MANGA_NAME_CANVAS_HEIGHT)
      );
    });
    ctx.restore();
    persistCanvasToScene();
    showToast(`「${tpl.shortLabel}」のコマ枠をキャンバスへ転写しました。`);
  };

  // Draw an external image (upload / drop / paste / underlay bake) onto the drawing canvas
  const drawDataUrlOntoCanvas = useCallback(
    (dataUrl: string, notice?: string) => {
      const canvas = drawCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const img = new Image();
      img.onload = () => {
        pushUndoSnapshot();
        const scale = Math.min(
          MANGA_NAME_CANVAS_WIDTH / img.naturalWidth,
          MANGA_NAME_CANVAS_HEIGHT / img.naturalHeight
        );
        const drawW = img.naturalWidth * scale;
        const drawH = img.naturalHeight * scale;
        ctx.drawImage(
          img,
          (MANGA_NAME_CANVAS_WIDTH - drawW) / 2,
          (MANGA_NAME_CANVAS_HEIGHT - drawH) / 2,
          drawW,
          drawH
        );
        persistCanvasToScene();
        if (notice) showToast(notice);
      };
      img.src = dataUrl;
    },
    [pushUndoSnapshot, persistCanvasToScene, showToast]
  );

  const handleImportImageFile = useCallback(
    async (file: File) => {
      try {
        const compressed = await compressImageFileToDataUrl(file);
        drawDataUrlOntoCanvas(
          compressed.dataUrl,
          `P${currentPageNumber} のネームに画像を取り込みました。`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : '画像の読み込みに失敗しました。');
      }
    },
    [currentPageNumber, drawDataUrlOntoCanvas, showToast]
  );

  // Keyboard shortcuts: Ctrl/Cmd+Z undo, Arrow keys in spread mode, Ctrl+V paste image
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditingText =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;
      if (isEditingText) return;

      if (studioMode === 'draw' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (undoStackRef.current.length > 0) {
          e.preventDefault();
          handleUndo();
        }
        return;
      }

      // Option 2: Hold Space for temporary hand-pan mode (ignore while actively drawing)
      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (activeStrokeRef.current) return;
        e.preventDefault();
        if (!e.repeat) {
          setIsSpacePanning(true);
        }
        return;
      }

      // Option 3: Zoom shortcuts (Ctrl/Cmd + 0 / 1 / + / -)
      if (e.ctrlKey || e.metaKey) {
        if (e.key === '0') {
          e.preventDefault();
          if (studioMode === 'draw') setDrawZoomMode('fit');
          else setSpreadZoomMode('fit');
          return;
        }
        if (e.key === '1') {
          e.preventDefault();
          if (studioMode === 'draw') applyDrawCustomZoom(1.0);
          else applySpreadCustomZoom(1.0);
          return;
        }
        if (e.key === '+' || e.key === '=' || e.key === ';') {
          e.preventDefault();
          if (studioMode === 'draw') handleStepDrawZoom(1);
          else handleStepSpreadZoom(1);
          return;
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          if (studioMode === 'draw') handleStepDrawZoom(-1);
          else handleStepSpreadZoom(-1);
          return;
        }
      }

      if (studioMode === 'spread') {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          // RTL: Left arrow advances to next spread; LTR: Left arrow goes back
          setSpreadCursor((prev) =>
            binding === 'rtl'
              ? Math.min(spreads.length - 1, prev + 1)
              : Math.max(0, prev - 1)
          );
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          setSpreadCursor((prev) =>
            binding === 'rtl'
              ? Math.max(0, prev - 1)
              : Math.min(spreads.length - 1, prev + 1)
          );
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setIsSpacePanning(false);
      }
    };

    const handleWindowBlur = () => {
      setIsSpacePanning(false);
      panStateRef.current = null;
      setIsPanningDrag(false);
      if (activeStrokeRef.current) {
        finalizeActiveCanvasStroke();
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      if (studioMode !== 'draw') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
      const file = imgItem?.getAsFile();
      if (!file) return;
      e.preventDefault();
      void handleImportImageFile(file);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('paste', handlePaste);
    };
  }, [
    studioMode,
    binding,
    spreads.length,
    handleUndo,
    handleImportImageFile,
    applyDrawCustomZoom,
    applySpreadCustomZoom,
    handleStepDrawZoom,
    handleStepSpreadZoom,
  ]);

  // Pointer drawing handlers (shared smooth Bézier engine + isolated temporary marker layer)
  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): StrokePoint => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * MANGA_NAME_CANVAS_WIDTH,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * MANGA_NAME_CANVAS_HEIGHT,
    };
  };

  const finalizeActiveCanvasStroke = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    if (e && e.pointerId !== stroke.pointerId) return;

    activeStrokeRef.current = null;
    if (e) {
      try {
        if (drawCanvasRef.current?.hasPointerCapture?.(e.pointerId)) {
          drawCanvasRef.current.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore if pointer capture already released
      }
    }

    if (stroke.tool === 'line' && stroke.lineStart) {
      const target = e
        ? resolveSnappedLineEnd(stroke.lineStart, getCanvasPoint(e), e.shiftKey)
        : (stroke.lastLineEnd ?? stroke.lineStart);
      clearCanvas2D(previewCanvasRef.current);

      const ctx = drawCanvasRef.current?.getContext('2d');
      if (ctx) {
        ctx.save();
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.lineWidth;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(stroke.lineStart.x, stroke.lineStart.y);
        ctx.lineTo(target.x, target.y);
        ctx.stroke();
        ctx.restore();
      }
    } else if (stroke.tool === 'marker') {
      commitOverlayStrokeToMain(
        drawCanvasRef.current,
        previewCanvasRef.current,
        stroke.opacity,
        true
      );
    } else {
      const ctx = drawCanvasRef.current?.getContext('2d');
      if (ctx) {
        finalizeIncrementalSmoothStroke(ctx, stroke.points, {
          color: stroke.color,
          lineWidth: stroke.lineWidth,
          compositeOperation: stroke.tool === 'eraser' ? 'destination-out' : 'source-over',
          alpha: 1,
        });
      }
    }

    persistCanvasToScene();
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (bubbleMoveMode || isHandPanActive || tool === 'hand') return;
    if (e.button !== 0 || activeStrokeRef.current) return;
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture error on synthetic events
    }

    const pt = getCanvasPoint(e);
    pushUndoSnapshot();

    const lineWidth =
      tool === 'eraser'
        ? brushSize * ERASER_WIDTH_MULTIPLIER
        : tool === 'marker'
          ? brushSize * MARKER_WIDTH_MULTIPLIER
          : brushSize;
    const strokeColor = tool === 'eraser' ? '#000000' : penColor;
    const opacity = clampMarkerOpacity(markerOpacity);

    activeStrokeRef.current = {
      pointerId: e.pointerId,
      tool,
      color: strokeColor,
      lineWidth,
      opacity,
      points: [pt],
      lineStart: tool === 'line' ? pt : null,
      lastLineEnd: tool === 'line' ? pt : null,
    };

    if (tool === 'line') {
      return;
    }

    if (tool === 'marker') {
      renderOverlayMarkerStroke(previewCanvasRef.current, [pt], {
        color: strokeColor,
        lineWidth,
      });
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawIncrementalSmoothSegment(ctx, [pt], {
      color: strokeColor,
      lineWidth,
      compositeOperation: tool === 'eraser' ? 'destination-out' : 'source-over',
      alpha: 1,
    });
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = activeStrokeRef.current;
    if (!stroke || stroke.pointerId !== e.pointerId || bubbleMoveMode) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      finalizeActiveCanvasStroke(e);
      return;
    }

    const pt = getCanvasPoint(e);

    if (stroke.tool === 'line' && stroke.lineStart) {
      const pCanvas = previewCanvasRef.current;
      const pCtx = pCanvas?.getContext('2d');
      if (pCtx) {
        pCtx.clearRect(0, 0, MANGA_NAME_CANVAS_WIDTH, MANGA_NAME_CANVAS_HEIGHT);
        const target = resolveSnappedLineEnd(stroke.lineStart, pt, e.shiftKey);
        stroke.lastLineEnd = target;
        pCtx.save();
        pCtx.strokeStyle = stroke.color;
        pCtx.lineWidth = stroke.lineWidth;
        pCtx.lineCap = 'round';
        pCtx.beginPath();
        pCtx.moveTo(stroke.lineStart.x, stroke.lineStart.y);
        pCtx.lineTo(target.x, target.y);
        pCtx.stroke();
        pCtx.restore();
      }
      return;
    }

    if (!shouldAppendStrokePoint(stroke.points, pt)) return;
    stroke.points.push(pt);

    if (stroke.tool === 'marker') {
      renderOverlayMarkerStroke(previewCanvasRef.current, stroke.points, {
        color: stroke.color,
        lineWidth: stroke.lineWidth,
      });
      return;
    }

    const ctx = drawCanvasRef.current?.getContext('2d');
    if (!ctx) return;
    drawIncrementalSmoothSegment(ctx, stroke.points, {
      color: stroke.color,
      lineWidth: stroke.lineWidth,
      compositeOperation: stroke.tool === 'eraser' ? 'destination-out' : 'source-over',
      alpha: 1,
    });
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    finalizeActiveCanvasStroke(e);
  };

  // Option 3: Draggable speech bubble handlers
  const handleBubblePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    bubble: MangaNameBubblePlacement
  ) => {
    if (!bubbleMoveMode) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedBubbleId(bubble.id);
    draggingBubbleRef.current = {
      id: bubble.id,
      panelIndex: bubble.panelIndex,
      speechIndex: bubble.speechIndex,
      pointerId: e.pointerId,
    };
  };

  const handleBubblePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = draggingBubbleRef.current;
    if (!active || !bubbleMoveMode) return;
    const stage = canvasStageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const nx = Math.max(0.06, Math.min(0.94, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.06, Math.min(0.94, (e.clientY - rect.top) / rect.height));

    const nextBubbles = activeBubbles.map((b) =>
      b.id === active.id ? { ...b, x: nx, y: ny } : b
    );
    commitNameAssetPatch({ bubbles: nextBubbles });
  };

  const handleBubblePointerUp = () => {
    draggingBubbleRef.current = null;
  };

  const handleResetBubblePositions = () => {
    if (!currentPage) return;
    const auto = buildAutoBubblePlacements(currentPage, binding, currentGuideId);
    commitNameAssetPatch({ bubbles: auto });
    showToast('フキダシをコマ割り目安に沿って自動整列しました。');
  };

  const handleAdjustSelectedBubbleFont = (delta: number) => {
    if (!selectedBubbleId) return;
    const nextBubbles = activeBubbles.map((b) =>
      b.id === selectedBubbleId
        ? { ...b, fontSize: Math.max(12, Math.min(28, (b.fontSize ?? 16) + delta)) }
        : b
    );
    commitNameAssetPatch({ bubbles: nextBubbles });
  };

  // 保存案A: Register current page or all drawn pages to illustrations/
  const handleRegisterCurrentPage = async () => {
    if (!currentPage) return;
    setShowRegisterMenu(false);
    setIsExporting(true);
    try {
      const composed = await composeMangaNamePageDataUrl(
        {
          page: currentPage,
          pageNumber: currentPageNumber,
          nameAsset: currentNameAsset,
          binding,
          characters,
          worldSettings,
          activeMode,
          includeGuide: bakeGuideOnOutput,
          includeBubbles: bakeBubblesOnOutput,
          includePageNumber: false,
        },
        'image/webp'
      );
      const res = onRegisterNameToIllustrations(scene, [
        {
          pageIndex: activePageIndex,
          pageNumber: currentPageNumber,
          dataUrl: composed,
          summary: buildMangaPageSummaryForIllustration(currentPage, currentPageNumber),
          existingIllustrationId: currentNameAsset?.linkedIllustrationId,
        },
      ]);
      showToast(
        res.updatedCount > 0
          ? `P${currentPageNumber} のネーム原稿をイラスト管理へ更新しました。`
          : `P${currentPageNumber} をイラスト管理（原稿）へ登録しました。`
      );
    } catch {
      showToast('原稿の登録中にエラーが発生しました。');
    } finally {
      setIsExporting(false);
    }
  };

  const handleRegisterAllDrawnPages = async () => {
    setShowRegisterMenu(false);
    const targets = pages
      .map((page, pageIndex) => ({
        page,
        pageIndex,
        pageNumber: startPage + pageIndex,
        nameAsset: getMangaNameForPage(scene, pageIndex),
      }))
      .filter((t) => Boolean(t.nameAsset?.dataUrl));

    if (targets.length === 0) {
      showToast('作画済みのネームページがありません。');
      return;
    }

    setIsExporting(true);
    try {
      const payloads: MangaNameRegisterPagePayload[] = [];
      for (const item of targets) {
        const composed = await composeMangaNamePageDataUrl(
          {
            page: item.page,
            pageNumber: item.pageNumber,
            nameAsset: item.nameAsset,
            binding,
            characters,
            worldSettings,
            activeMode,
            includeGuide: bakeGuideOnOutput,
            includeBubbles: bakeBubblesOnOutput,
            includePageNumber: false,
          },
          'image/webp'
        );
        payloads.push({
          pageIndex: item.pageIndex,
          pageNumber: item.pageNumber,
          dataUrl: composed,
          summary: buildMangaPageSummaryForIllustration(item.page, item.pageNumber),
          existingIllustrationId: item.nameAsset?.linkedIllustrationId,
        });
      }
      const res = onRegisterNameToIllustrations(scene, payloads);
      showToast(
        `全${targets.length}ページをイラスト管理へ反映しました（新規 ${res.createdCount}件 / 更新 ${res.updatedCount}件）。`
      );
    } catch {
      showToast('一括登録中にエラーが発生しました。');
    } finally {
      setIsExporting(false);
    }
  };

  // Option 5: Export PNG / Contact Sheet PNG / Print Sheet
  const handleDownloadCurrentPng = async () => {
    if (!currentPage) return;
    setShowExportMenu(false);
    setIsExporting(true);
    try {
      await downloadMangaNamePagePng(scene.title, {
        page: currentPage,
        pageNumber: currentPageNumber,
        nameAsset: currentNameAsset,
        binding,
        characters,
        worldSettings,
        activeMode,
        includeGuide: bakeGuideOnOutput,
        includeBubbles: bakeBubblesOnOutput,
        includePageNumber: true,
      });
      showToast(`P${currentPageNumber} のネームをPNG保存しました。`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadContactSheet = async () => {
    setShowExportMenu(false);
    setIsExporting(true);
    try {
      await downloadMangaNameContactSheetPng({
        scene,
        pages,
        characters,
        worldSettings,
        activeMode,
        includeBubbles: bakeBubblesOnOutput,
        includeGuide: bakeGuideOnOutput,
      });
      showToast('見開き一覧シート（PNG）を保存しました。');
    } finally {
      setIsExporting(false);
    }
  };

  // Helper to render vertical Japanese speech bubble overlays on any B5 page container (Option 5 proportional scaling)
  const renderSpeechBubbleLayer = (
    page: MangaPage,
    bubbles: MangaNameBubblePlacement[],
    interactive: boolean,
    effectiveScale: number
  ) => {
    return (
      <div
        className={`absolute inset-0 overflow-hidden ${
          interactive ? 'pointer-events-auto' : 'pointer-events-none'
        }`}
      >
        {bubbles.map((bubble) => {
          const panel = page.panels[bubble.panelIndex];
          const speech = panel?.speeches[bubble.speechIndex];
          if (!speech || !speech.text.trim()) return null;
          const compiled = compileMangaSpeechText(
            speech.text,
            characters,
            worldSettings,
            activeMode
          ).trim();
          if (!compiled) return null;

          const isSelected = interactive && selectedBubbleId === bubble.id;
          const scaled = computeScaledBubbleStyle(bubble.fontSize, effectiveScale);
          const bubbleStyleClass =
            speech.type === 'narration'
              ? 'rounded-xs border border-slate-700 bg-white/95'
              : speech.type === 'monologue'
                ? 'rounded-2xl border border-dashed border-slate-500 bg-white/92'
                : speech.type === 'shout'
                  ? 'rounded-[45%] border-2 border-slate-900 bg-white/96 font-bold'
                  : speech.type === 'whisper'
                    ? 'bg-white/70 text-slate-700'
                    : 'rounded-[48%] border border-slate-700 bg-white/95';

          return (
            <div
              key={bubble.id}
              onPointerDown={(e) => handleBubblePointerDown(e, bubble)}
              onPointerMove={handleBubblePointerMove}
              onPointerUp={handleBubblePointerUp}
              style={{
                left: `${bubble.x * 100}%`,
                top: `${bubble.y * 100}%`,
                transform: 'translate(-50%, -50%)',
                fontSize: `${scaled.fontPx}px`,
                paddingLeft: `${scaled.padX}px`,
                paddingRight: `${scaled.padX}px`,
                paddingTop: `${scaled.padY}px`,
                paddingBottom: `${scaled.padY}px`,
                writingMode: 'vertical-rl',
                textOrientation: 'upright',
              }}
              title={
                interactive
                  ? 'ドラッグでフキダシ位置を移動'
                  : `${speech.speaker ? `${speech.speaker}: ` : ''}${compiled}`
              }
              className={`absolute max-h-[44%] select-none leading-tight text-slate-900 shadow-2xs transition-shadow ${bubbleStyleClass} ${
                interactive ? 'cursor-grab active:cursor-grabbing' : ''
              } ${
                isSelected
                  ? isAdult
                    ? 'ring-2 ring-rose-500 z-20'
                    : 'ring-2 ring-sky-500 z-20'
                  : 'z-10'
              }`}
            >
              <span className="whitespace-pre-wrap break-words">{compiled}</span>
            </div>
          );
        })}
      </div>
    );
  };

  const activeSpread = spreads[spreadCursor] ?? spreads[0];

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-100/70">
      {/* Studio Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Mode Toggle: Draw / Spread Flip-Through (Option 1) */}
          <div className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setStudioMode('draw')}
              className={`flex items-center gap-1 rounded px-2.5 py-1 font-medium transition-colors whitespace-nowrap ${
                studioMode === 'draw'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <PenTool className="h-3 w-3" />
              <span>作画・編集</span>
            </button>
            <button
              type="button"
              onClick={openSpreadMode}
              className={`flex items-center gap-1 rounded px-2.5 py-1 font-medium transition-colors whitespace-nowrap ${
                studioMode === 'spread'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <BookOpen className="h-3 w-3" />
              <span>見開き通し読み</span>
            </button>
          </div>

          <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
            作画済み {drawnPageCount}/{pages.length}P
          </span>

          {studioMode === 'draw' && linkedIllustration && (
            <button
              type="button"
              onClick={() => onOpenIllustration(linkedIllustration.id)}
              title="このページに紐付くイラスト管理アセットを開く"
              className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
            >
              <Check className="h-3 w-3" />
              <span>原稿連携済</span>
              <ExternalLink className="h-3 w-3 opacity-70" />
            </button>
          )}
        </div>

        {/* Right Actions: Register to Illustrations (保存案A) + Export/Print (Option 5) */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Save to Illustrations Dropdown */}
          <div ref={registerMenuRef} className="relative">
            <button
              type="button"
              disabled={isExporting}
              onClick={() => {
                setShowRegisterMenu((v) => !v);
                setShowExportMenu(false);
              }}
              className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
                isAdult
                  ? 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100'
                  : 'border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <Send className="h-3 w-3" />
              <span>原稿管理へ登録</span>
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>
            {showRegisterMenu && (
              <div className="absolute right-0 z-30 mt-1 w-68 rounded-lg border border-slate-200 bg-white p-2 shadow-lg space-y-1.5">
                <div className="px-1.5 text-[10px] font-semibold text-slate-500">
                  illustrations/ へ清書・進行管理用として登録
                </div>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={bakeBubblesOnOutput}
                    onChange={(e) => setBakeBubblesOnOutput(e.target.checked)}
                  />
                  <span>フキダシ（セリフ）を画像に合成する</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={bakeGuideOnOutput}
                    onChange={(e) => setBakeGuideOnOutput(e.target.checked)}
                  />
                  <span>コマ割りガイドを含める</span>
                </label>
                <div className="border-t border-slate-100 pt-1.5 space-y-1">
                  <button
                    type="button"
                    onClick={() => void handleRegisterCurrentPage()}
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-slate-800 hover:bg-slate-100"
                  >
                    <span>
                      P{currentPageNumber} を{linkedIllustration ? '上書き更新' : '新規登録'}
                    </span>
                    <span className="font-code text-[10px] text-slate-400">1P</span>
                  </button>
                  <button
                    type="button"
                    disabled={drawnPageCount === 0}
                    onClick={() => void handleRegisterAllDrawnPages()}
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-45"
                  >
                    <span>作画済みの全ページを一括登録</span>
                    <span className="font-code text-[10px] text-slate-400">{drawnPageCount}P</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Option 5: Export / Print Dropdown */}
          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              disabled={isExporting}
              onClick={() => {
                setShowExportMenu((v) => !v);
                setShowRegisterMenu(false);
              }}
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-50"
            >
              <Download className="h-3 w-3" />
              <span>ネーム書き出し</span>
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>
            {showExportMenu && (
              <div className="absolute right-0 z-30 mt-1 w-64 rounded-lg border border-slate-200 bg-white p-2 shadow-lg space-y-1">
                <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={bakeBubblesOnOutput}
                    onChange={(e) => setBakeBubblesOnOutput(e.target.checked)}
                  />
                  <span>フキダシを含めて書き出す</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={bakeGuideOnOutput}
                    onChange={(e) => setBakeGuideOnOutput(e.target.checked)}
                  />
                  <span>コマ割りガイドを含める</span>
                </label>
                <div className="border-t border-slate-100 pt-1 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => void handleDownloadCurrentPng()}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-slate-800 hover:bg-slate-100"
                  >
                    <FileImage className="h-3.5 w-3.5 text-slate-500" />
                    <span>P{currentPageNumber} をPNG保存</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadContactSheet()}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-slate-800 hover:bg-slate-100"
                  >
                    <Grid className="h-3.5 w-3.5 text-slate-500" />
                    <span>見開き一覧シート（PNG）を保存</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowExportMenu(false);
                      setPrintSheetOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-slate-800 hover:bg-slate-100"
                  >
                    <Printer className="h-3.5 w-3.5 text-slate-500" />
                    <span>印刷・PDF用ネームシートを開く</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Transient Toast Banner */}
      {toastMessage && (
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-800 px-4 py-1.5 text-[11px] text-white">
          <span>{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="rounded p-0.5 text-slate-300 hover:text-white"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE 1: DRAW & EDIT WORKSPACE                                     */}
      {/* ================================================================= */}
      {studioMode === 'draw' && currentPage && (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Rail: Page Thumbnails */}
          <aside className="hidden @xl:flex w-36 shrink-0 flex-col border-r border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-2.5 py-2">
              <span className="text-[11px] font-semibold text-slate-700">ページ ({pages.length})</span>
              <button
                type="button"
                onClick={() => onAddPage(1)}
                title="ページを追加"
                className="rounded border border-slate-200 p-0.5 text-slate-600 hover:bg-slate-100"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto p-2">
              {pages.map((p, idx) => {
                const pNum = startPage + idx;
                const side = getMangaPageSideInfo(pNum, binding);
                const asset = getMangaNameForPage(scene, idx);
                const isActive = idx === activePageIndex;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setActivePageIndex(idx)}
                    className={`group w-full rounded-lg border p-1.5 text-left transition-all ${
                      isActive
                        ? isAdult
                          ? 'border-rose-500 bg-rose-50/40 ring-1 ring-rose-300'
                          : 'border-slate-800 bg-slate-50 ring-1 ring-slate-300'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="relative aspect-[708/1000] w-full overflow-hidden rounded border border-slate-200/80 bg-white">
                      {asset?.dataUrl ? (
                        <img
                          src={asset.dataUrl}
                          alt={`P${pNum} ネーム`}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[10px] text-slate-300">
                          未作画
                        </div>
                      )}
                      {asset?.linkedIllustrationId && (
                        <span
                          title="イラスト管理へ登録済み"
                          className="absolute right-1 top-1 h-2 w-2 rounded-full bg-emerald-500"
                        />
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px]">
                      <span className="font-code font-bold text-slate-800">P{pNum}</span>
                      <span
                        className={`truncate ${
                          side.isTurnPage ? 'font-medium text-amber-700' : 'text-slate-400'
                        }`}
                      >
                        {side.isTurnPage ? 'めくり' : side.side === 'right' ? '右' : '左'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Center Column: Drawing Toolbar + B5 Canvas Stage */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* Drawing Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {/* Mobile / Compact Page Switcher */}
                <div className="flex @xl:hidden items-center gap-1">
                  <select
                    value={activePageIndex}
                    aria-label="編集ページ選択"
                    onChange={(e) => setActivePageIndex(Number(e.target.value))}
                    className="rounded border border-slate-200 bg-slate-50 px-1.5 py-1 font-code text-[11px] font-semibold text-slate-800"
                  >
                    {pages.map((p, idx) => (
                      <option key={p.id} value={idx}>
                        P{startPage + idx}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Drawing Tools + Option 2 Hand Pan Tool */}
                <div className="inline-flex items-center rounded border border-slate-200 bg-slate-50 p-0.5">
                  {(
                    [
                      { id: 'pen', label: 'ペン', icon: PenTool },
                      { id: 'marker', label: 'トーン', icon: Highlighter },
                      { id: 'line', label: '枠線', icon: Minus },
                      { id: 'eraser', label: '消ゴム', icon: Eraser },
                      { id: 'hand', label: '移動', icon: Hand },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const active =
                      item.id === 'hand'
                        ? isHandPanActive && !bubbleMoveMode
                        : !bubbleMoveMode && !isSpacePanning && tool === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setBubbleMoveMode(false);
                          setTool(item.id);
                        }}
                        title={
                          item.id === 'line'
                            ? '直線（コマ枠線・Shiftで水平/垂直スナップ）'
                            : item.id === 'hand'
                              ? '手のひら（ドラッグで表示位置を移動・Space長押しでも一時切替）'
                              : item.label
                        }
                        className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-slate-800 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Icon className="h-3 w-3" />
                        <span className="hidden sm:inline">{item.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Colors */}
                <div className="flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-1">
                  {PEN_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      title={c.label}
                      onClick={() => {
                        setBubbleMoveMode(false);
                        if (tool === 'eraser' || tool === 'hand') setTool('pen');
                        setPenColor(c.value);
                      }}
                      className={`h-4 w-4 rounded-full border transition-transform ${
                        penColor === c.value && tool !== 'eraser' && tool !== 'hand' && !bubbleMoveMode
                          ? 'scale-110 ring-2 ring-slate-400 ring-offset-1 border-white'
                          : 'border-slate-300 hover:scale-105'
                      }`}
                      style={{ backgroundColor: c.value }}
                    />
                  ))}
                </div>

                {/* Brush Size */}
                <div className="inline-flex items-center rounded border border-slate-200 bg-slate-50 p-0.5 text-[10px]">
                  {BRUSH_SIZES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setBrushSize(s.px)}
                      className={`rounded px-1.5 py-0.5 font-medium ${
                        brushSize === s.px
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>

                {/* Option 2: Tone Opacity Control */}
                {tool === 'marker' && (
                  <label
                    title="トーンの濃さ（不透明度 10%〜60%）"
                    className="inline-flex items-center gap-1.5 rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] text-slate-600 whitespace-nowrap"
                  >
                    <span>濃さ</span>
                    <input
                      type="range"
                      min={Math.round(MARKER_OPACITY_MIN * 100)}
                      max={Math.round(MARKER_OPACITY_MAX * 100)}
                      step={1}
                      value={Math.round(markerOpacity * 100)}
                      onChange={(e) =>
                        setMarkerOpacity(clampMarkerOpacity(Number(e.target.value) / 100))
                      }
                      aria-label="トーンの濃さ"
                      className="w-16 accent-slate-800"
                    />
                    <span className="font-code w-7 text-right font-medium text-slate-800 tabular-nums">
                      {Math.round(markerOpacity * 100)}%
                    </span>
                  </label>
                )}

                {/* Undo & Clear */}
                <button
                  type="button"
                  disabled={undoCount === 0}
                  onClick={handleUndo}
                  title="1つ戻す (Ctrl/⌘+Z)"
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                >
                  <Undo2 className="h-3 w-3" />
                  <span className="hidden md:inline">戻す</span>
                </button>

                {confirmClear ? (
                  <div className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px]">
                    <span className="text-rose-700">消去？</span>
                    <button
                      type="button"
                      onClick={handleClearCanvas}
                      className="rounded bg-rose-600 px-1.5 py-0.5 font-semibold text-white hover:bg-rose-700"
                    >
                      はい
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="rounded px-1 py-0.5 text-slate-600 hover:bg-white"
                    >
                      中止
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    title="このページの描画をクリア"
                    className="rounded border border-slate-200 bg-white p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Right Controls: Guide Template, Underlay (Opt 2), Bubbles (Opt 3), External Image */}
              <div className="flex flex-wrap items-center gap-1.5">
                {/* Panel Guide Selector */}
                <div className="flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5">
                  <button
                    type="button"
                    onClick={() => setShowGuide((v) => !v)}
                    title="コマ割り・内枠ガイドの表示切替"
                    className={`rounded p-0.5 ${
                      showGuide ? 'text-sky-600 bg-sky-50' : 'text-slate-400'
                    }`}
                  >
                    <Grid className="h-3.5 w-3.5" />
                  </button>
                  <select
                    value={currentGuideId}
                    aria-label="コマ割りガイドテンプレート"
                    onChange={(e) => {
                      const nextGuide = e.target.value as MangaNameGuideId;
                      commitNameAssetPatch({ guideTemplate: nextGuide });
                    }}
                    className="bg-transparent text-[11px] text-slate-700 focus:outline-none"
                  >
                    {MANGA_NAME_GUIDE_TEMPLATES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.shortLabel}
                      </option>
                    ))}
                  </select>
                  {currentGuideId !== 'none' && (
                    <button
                      type="button"
                      onClick={handleStampGuideToCanvas}
                      title="現在のコマ割りガイドを線画としてキャンバスに転写"
                      className="rounded px-1 py-0.5 text-[10px] font-medium text-sky-700 hover:bg-sky-50 whitespace-nowrap"
                    >
                      枠転写
                    </button>
                  )}
                </div>

                {/* Option 2: Underlay (ideas / illustrations / characters) */}
                <div ref={underlayMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setShowUnderlayPicker((v) => !v)}
                    title="ideas/・イラスト管理・キャラ設定画を半透明の下敷き（トレスガイド）として表示"
                    className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      underlay
                        ? 'border-violet-300 bg-violet-50 text-violet-800'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Layers className="h-3 w-3" />
                    <span>下敷き</span>
                  </button>

                  {showUnderlayPicker && (
                    <div className="absolute right-0 z-30 mt-1 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-200 bg-white p-2.5 shadow-xl">
                      <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <span className="text-xs font-semibold text-slate-800">
                          下敷き（トレス参照画像）を選択
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowUnderlayPicker(false)}
                          className="rounded p-0.5 text-slate-400 hover:text-slate-700"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="mt-2 flex items-center gap-1 text-[10px]">
                        {(
                          [
                            { id: 'all', label: 'すべて' },
                            { id: 'idea', label: 'ideas/' },
                            { id: 'illustration', label: 'イラスト管理' },
                            { id: 'character', label: 'キャラ' },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setUnderlayGroupFilter(tab.id)}
                            className={`rounded px-2 py-0.5 font-medium ${
                              underlayGroupFilter === tab.id
                                ? 'bg-slate-800 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>

                      <div className="mt-2 max-h-60 overflow-y-auto">
                        {filteredUnderlayItems.length === 0 ? (
                          <div className="py-6 text-center text-[11px] text-slate-400">
                            参照できる画像がありません。ideas/（イラスト案）やイラスト管理に画像を追加すると下敷きに使えます。
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 gap-2">
                            {filteredUnderlayItems.map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => {
                                  setUnderlay(item);
                                  setShowUnderlayPicker(false);
                                }}
                                className={`overflow-hidden rounded-md border text-left transition-colors ${
                                  underlay?.id === item.id
                                    ? 'border-violet-500 ring-1 ring-violet-300'
                                    : 'border-slate-200 hover:border-slate-400'
                                }`}
                              >
                                <div className="aspect-[4/3] w-full bg-slate-50">
                                  <img
                                    src={item.dataUrl}
                                    alt={item.label}
                                    className="h-full w-full object-contain"
                                  />
                                </div>
                                <div className="p-1.5">
                                  <div className="truncate text-[10px] font-semibold text-slate-800">
                                    {item.sourceTitle}
                                  </div>
                                  <div className="truncate text-[9px] text-slate-400">
                                    {item.label}
                                  </div>
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Option 3: Speech Bubble Controls */}
                <div className="inline-flex items-center rounded border border-slate-200 bg-white p-0.5">
                  <button
                    type="button"
                    onClick={() => setShowBubbles((v) => !v)}
                    title="脚本セリフの縦書きフキダシ表示"
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                      showBubbles
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <MessageCircle className="h-3 w-3" />
                    <span>フキダシ</span>
                  </button>
                  {showBubbles && (
                    <>
                      <button
                        type="button"
                        onClick={() => setBubbleMoveMode((v) => !v)}
                        title="フキダシをドラッグして配置調整"
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                          bubbleMoveMode
                            ? isAdult
                              ? 'bg-rose-600 text-white'
                              : 'bg-sky-600 text-white'
                            : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        <Move className="h-3 w-3" />
                        <span>配置移動</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleResetBubblePositions}
                        title="フキダシをコマ割り目安に自動整列"
                        className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-slate-100 hover:text-slate-800 whitespace-nowrap"
                      >
                        自動整列
                      </button>
                    </>
                  )}
                </div>

                {/* External Image Picker */}
                <input
                  ref={imageUploadInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImportImageFile(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => imageUploadInputRef.current?.click()}
                  title="PCからラフ画像を取り込み（キャンバスへのドラッグ＆ドロップや Ctrl+V 貼付にも対応）"
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
                >
                  <ImagePlus className="h-3 w-3" />
                  <span className="hidden sm:inline">画像読込</span>
                </button>
              </div>
            </div>

            {/* Active Mode / Underlay Helper Bar */}
            {(underlay || bubbleMoveMode) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1 text-[11px]">
                {bubbleMoveMode ? (
                  <div className="flex flex-wrap items-center gap-2 text-sky-800">
                    <span className="font-semibold">フキダシ配置モード:</span>
                    <span className="text-slate-600">
                      フキダシをドラッグして位置を調整（描画に戻るには「配置移動」をOFF）
                    </span>
                    {selectedBubbleId && (
                      <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-700">
                        <span>文字サイズ</span>
                        <button
                          type="button"
                          onClick={() => handleAdjustSelectedBubbleFont(-2)}
                          className="rounded px-1 hover:bg-slate-100"
                        >
                          小
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAdjustSelectedBubbleFont(2)}
                          className="rounded px-1 hover:bg-slate-100"
                        >
                          大
                        </button>
                      </span>
                    )}
                  </div>
                ) : (
                  <div />
                )}

                {underlay && (
                  <div className="flex flex-wrap items-center gap-2 text-violet-800">
                    <span className="truncate max-w-[180px] font-medium">
                      下敷き: {underlay.sourceTitle}
                    </span>
                    <label className="flex items-center gap-1 text-[10px] text-slate-600">
                      <span>濃さ {underlayOpacity}%</span>
                      <input
                        type="range"
                        min={10}
                        max={80}
                        value={underlayOpacity}
                        onChange={(e) => setUnderlayOpacity(Number(e.target.value))}
                        className="w-20 accent-violet-600"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        drawDataUrlOntoCanvas(
                          underlay.dataUrl,
                          '下敷き画像をキャンバスに転写しました。'
                        )
                      }
                      className="rounded border border-violet-200 bg-white px-2 py-0.5 text-[10px] font-medium text-violet-700 hover:bg-violet-50"
                    >
                      そのまま転写
                    </button>
                    <button
                      type="button"
                      onClick={() => setUnderlay(null)}
                      className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-slate-200/70"
                    >
                      解除
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 配置案A（固定サブバー配置）: Page Caption + Zoom Controls (方式案① + Options 2-4) */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/90 bg-slate-50/95 px-3 py-1.5 text-[11px] text-slate-600">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-code font-bold text-slate-900 whitespace-nowrap">
                  P{currentPageNumber}
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span
                  className={`whitespace-nowrap ${
                    currentSideInfo.isTurnPage ? 'font-semibold text-amber-700' : 'text-slate-500'
                  }`}
                >
                  {currentSideInfo.shortLabel}
                </span>
                <div className="inline-flex items-center gap-1 ml-1">
                  <button
                    type="button"
                    disabled={activePageIndex === 0}
                    onClick={() => setActivePageIndex((i) => Math.max(0, i - 1))}
                    className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-35 whitespace-nowrap"
                  >
                    前P
                  </button>
                  <button
                    type="button"
                    disabled={activePageIndex >= pages.length - 1}
                    onClick={() => setActivePageIndex((i) => Math.min(pages.length - 1, i + 1))}
                    className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-35 whitespace-nowrap"
                  >
                    次P
                  </button>
                </div>
              </div>

              {/* Zoom Controls */}
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="inline-flex items-center rounded border border-slate-200 bg-white">
                  <button
                    type="button"
                    disabled={drawEffectiveScale <= MANGA_NAME_ZOOM_PRESETS[0] - 0.01 && drawZoomMode === 'custom'}
                    onClick={() => handleStepDrawZoom(-1)}
                    title="縮小 (Ctrl/⌘ + -)"
                    aria-label="縮小"
                    className="rounded-l px-1.5 py-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>

                  <div ref={drawZoomMenuRef} className="relative border-x border-slate-200">
                    <button
                      type="button"
                      onClick={() => setShowDrawZoomMenu((v) => !v)}
                      title="表示倍率を選択（Ctrl/⌘+ホイールでも拡大縮小可）"
                      className="inline-flex items-center gap-1 px-2 py-1 font-code text-[11px] font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap tabular-nums"
                    >
                      <span>
                        {drawZoomMode === 'fit'
                          ? `全体 ${drawZoomPercent}%`
                          : drawZoomMode === 'fit-width'
                            ? `幅合わせ ${drawZoomPercent}%`
                            : `${drawZoomPercent}%`}
                      </span>
                      <ChevronDown className="h-3 w-3 text-slate-400" />
                    </button>

                    {showDrawZoomMenu && (
                      <div className="absolute right-0 z-40 mt-1 w-48 rounded-lg border border-slate-200 bg-white p-1 shadow-xl">
                        <button
                          type="button"
                          onClick={() => {
                            setDrawZoomMode('fit');
                            setShowDrawZoomMenu(false);
                          }}
                          className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs ${
                            drawZoomMode === 'fit'
                              ? 'bg-slate-100 font-semibold text-slate-900'
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Maximize2 className="h-3 w-3 text-slate-500" />
                            <span>原稿全体を表示</span>
                          </span>
                          <span className="font-code text-[10px] text-slate-400">⌘0</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDrawZoomMode('fit-width');
                            setShowDrawZoomMenu(false);
                          }}
                          className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs ${
                            drawZoomMode === 'fit-width'
                              ? 'bg-slate-100 font-semibold text-slate-900'
                              : 'text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span>幅に合わせる</span>
                          {drawZoomMode === 'fit-width' && <Check className="h-3 w-3 text-slate-700" />}
                        </button>
                        <div className="my-1 border-t border-slate-100" />
                        {MANGA_NAME_ZOOM_PRESETS.map((preset) => {
                          const pct = Math.round(preset * 100);
                          const isSelected =
                            drawZoomMode === 'custom' && Math.abs(drawCustomZoom - preset) < 0.01;
                          return (
                            <button
                              key={pct}
                              type="button"
                              onClick={() => {
                                applyDrawCustomZoom(preset);
                                setShowDrawZoomMenu(false);
                              }}
                              className={`flex w-full items-center justify-between rounded px-2.5 py-1 text-left text-xs tabular-nums ${
                                isSelected
                                  ? 'bg-slate-100 font-semibold text-slate-900'
                                  : 'text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <span>
                                {pct}%{pct === 100 ? '（原寸）' : ''}
                              </span>
                              <span className="font-code text-[10px] text-slate-400">
                                {pct === 100 ? '⌘1' : isSelected ? '●' : ''}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={drawEffectiveScale >= MANGA_NAME_ZOOM_MAX - 0.01}
                    onClick={() => handleStepDrawZoom(1)}
                    title="拡大 (Ctrl/⌘ + +)"
                    aria-label="拡大"
                    className="rounded-r px-1.5 py-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                </div>

                {drawZoomMode !== 'fit' && (
                  <button
                    type="button"
                    onClick={() => setDrawZoomMode('fit')}
                    title="原稿全体を表示 (Ctrl/⌘ + 0)"
                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[10px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                  >
                    <Maximize2 className="h-3 w-3 text-slate-500" />
                    <span>全体表示</span>
                  </button>
                )}
              </div>
            </div>

            {/* Drafting Board Stage (方式案① m-auto scroll-safe centering + Option 2 Pan) */}
            <div
              ref={drawViewportRef}
              onPointerDown={(e) => handleViewportPointerDown(e, isHandPanActive)}
              onPointerMove={handleViewportPointerMove}
              onPointerUp={handleViewportPointerUp}
              onPointerCancel={handleViewportPointerUp}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('Files')) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                if (!isDraggingExternalImage) setIsDraggingExternalImage(true);
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                setIsDraggingExternalImage(false);
              }}
              onDrop={(e) => {
                const files = Array.from(e.dataTransfer.files ?? []).filter((f) =>
                  f.type.startsWith('image/')
                );
                if (files.length === 0) return;
                e.preventDefault();
                setIsDraggingExternalImage(false);
                void handleImportImageFile(files[0]);
              }}
              className={`relative flex-1 overflow-auto p-4 sm:p-5 transition-colors ${
                isDraggingExternalImage ? 'bg-sky-50/80 ring-2 ring-inset ring-sky-400' : 'bg-[#eef2f6]'
              } ${
                isPanningDrag
                  ? 'cursor-grabbing select-none'
                  : isHandPanActive
                    ? 'cursor-grab select-none'
                    : ''
              }`}
            >
              <div className="flex min-h-full min-w-full">
                <div className="m-auto flex shrink-0 flex-col items-center gap-2">
                  {/* B5 Paper Stack (Exact Scaled Dimensions) */}
                  <div
                    ref={canvasStageRef}
                    style={{
                      width: `${paperWidthPx}px`,
                      height: `${paperHeightPx}px`,
                    }}
                    className="relative shrink-0 select-none overflow-hidden rounded-sm border border-slate-300 bg-white shadow-md"
                  >
                    {/* Layer 1: Option 2 Tracing Underlay */}
                    {underlay && (
                      <img
                        src={underlay.dataUrl}
                        alt={underlay.label}
                        style={{ opacity: underlayOpacity / 100 }}
                        className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                      />
                    )}

                    {/* Layer 2: Guide Overlay (Non-destructive) */}
                    <canvas
                      ref={guideCanvasRef}
                      width={MANGA_NAME_CANVAS_WIDTH}
                      height={MANGA_NAME_CANVAS_HEIGHT}
                      className="pointer-events-none absolute inset-0 h-full w-full"
                    />

                    {/* Layer 3: Main Drawing Canvas */}
                    <canvas
                      ref={drawCanvasRef}
                      width={MANGA_NAME_CANVAS_WIDTH}
                      height={MANGA_NAME_CANVAS_HEIGHT}
                      onPointerDown={handleCanvasPointerDown}
                      onPointerMove={handleCanvasPointerMove}
                      onPointerUp={handleCanvasPointerUp}
                      onPointerCancel={handleCanvasPointerUp}
                      onLostPointerCapture={handleCanvasPointerUp}
                      className={`absolute inset-0 h-full w-full touch-none ${
                        bubbleMoveMode || isHandPanActive
                          ? 'pointer-events-none'
                          : tool === 'eraser'
                            ? 'cursor-cell'
                            : 'cursor-crosshair'
                      }`}
                    />

                    {/* Layer 4: Isolated Stroke Preview Layer (Tone / Line Tool) */}
                    <canvas
                      ref={previewCanvasRef}
                      width={MANGA_NAME_CANVAS_WIDTH}
                      height={MANGA_NAME_CANVAS_HEIGHT}
                      style={{ opacity: tool === 'marker' ? markerOpacity : 1 }}
                      className="pointer-events-none absolute inset-0 h-full w-full"
                    />

                    {/* Layer 5: Option 3 & Option 5 Proportional Vertical Speech Bubbles */}
                    {showBubbles &&
                      renderSpeechBubbleLayer(
                        currentPage,
                        activeBubbles,
                        bubbleMoveMode && !isHandPanActive,
                        drawEffectiveScale
                      )}
                  </div>

                  <div className="text-[10px] text-slate-400 whitespace-nowrap">
                    Ctrl/⌘+ホイールで拡大縮小 · Space+ドラッグで移動 · 画像ドロップ/Ctrl+V貼付対応
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Panel: Live Script & Quick Panel/Dialogue Editor */}
          <aside className="hidden @3xl:flex w-76 @5xl:w-84 shrink-0 flex-col border-l border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-800">
                  P{currentPageNumber} 脚本・セリフ連動
                </div>
                <div className="text-[10px] text-slate-400 tabular-nums">
                  {currentPage.panels.length}コマ · セリフ {countPageStats(currentPage).totalChars}字
                </div>
              </div>
              <button
                type="button"
                onClick={() => onAddPanel(activePageIndex)}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-medium text-slate-700 hover:bg-slate-100"
              >
                <Plus className="h-3 w-3" />
                <span>コマ追加</span>
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-3">
              {/* Page Note */}
              <label className="block space-y-1">
                <span className="text-[10px] font-medium text-slate-500">
                  ページの狙い・めくりメモ
                </span>
                <input
                  type="text"
                  value={currentPage.note}
                  onChange={(e) => onUpdatePageNote(activePageIndex, e.target.value)}
                  placeholder="例: 見開きで感情が爆発する引き..."
                  className="w-full rounded border border-slate-200 bg-slate-50/70 px-2 py-1 text-xs text-slate-800 focus:border-slate-400 focus:bg-white focus:outline-none"
                />
              </label>

              {/* Panels List */}
              {currentPage.panels.map((panel, pIdx) => (
                <div
                  key={panel.id}
                  className="rounded-lg border border-slate-200 bg-slate-50/40 p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-code text-[11px] font-bold text-slate-700">
                      コマ {pIdx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => onAddSpeech(activePageIndex, pIdx)}
                      className="text-[10px] font-medium text-slate-500 hover:text-slate-900"
                    >
                      + セリフ
                    </button>
                  </div>

                  <textarea
                    rows={2}
                    value={panel.visual}
                    onChange={(e) =>
                      onUpdatePanel(activePageIndex, pIdx, { visual: e.target.value })
                    }
                    placeholder="構図・表情・ト書き..."
                    className="w-full resize-none rounded border border-slate-200 bg-white px-2 py-1 text-[11px] leading-snug text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
                  />

                  {panel.speeches.length > 0 && (
                    <div className="space-y-1.5">
                      {panel.speeches.map((sp, sIdx) => (
                        <div
                          key={sp.id}
                          className="rounded border border-slate-200/80 bg-white p-1.5 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px]">
                            <span className="truncate font-semibold text-slate-700">
                              {sp.speaker || '話者未指定'}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-500">
                              {MANGA_SPEECH_TYPE_META[sp.type].label}
                            </span>
                          </div>
                          <textarea
                            rows={2}
                            value={sp.text}
                            onChange={(e) =>
                              onUpdateSpeech(activePageIndex, pIdx, sIdx, {
                                text: e.target.value,
                              })
                            }
                            placeholder="セリフ..."
                            className="w-full resize-none rounded border border-slate-100 bg-slate-50/50 px-1.5 py-1 text-[11px] leading-snug text-slate-900 focus:border-slate-300 focus:bg-white focus:outline-none"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {panel.sfx.trim() && (
                    <div className="text-[10px] text-slate-500">
                      <span className="font-semibold text-slate-600">擬音:</span> {panel.sfx}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </aside>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE 2: OPTION 1 — SPREAD FLIP-THROUGH READER                     */}
      {/* ================================================================= */}
      {studioMode === 'spread' && activeSpread && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-900/95 text-slate-100">
          {/* Reader Top Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700/80 bg-slate-900 px-4 py-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-white">見開き通し読み</span>
              <span className="text-slate-400">·</span>
              <span className="text-[11px] text-slate-300">
                {binding === 'rtl' ? '右綴じ（←キーで次へ進む）' : '左綴じ（→キーで次へ進む）'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={showBubbles}
                  onChange={(e) => setShowBubbles(e.target.checked)}
                />
                <span>フキダシ表示</span>
              </label>

              {/* Option 1: Spread Zoom Controls */}
              <div className="inline-flex items-center rounded border border-slate-700 bg-slate-800">
                <button
                  type="button"
                  disabled={
                    spreadEffectiveScale <= MANGA_SPREAD_ZOOM_PRESETS[0] - 0.01 &&
                    spreadZoomMode === 'custom'
                  }
                  onClick={() => handleStepSpreadZoom(-1)}
                  title="縮小 (Ctrl/⌘ + -)"
                  aria-label="見開きを縮小"
                  className="rounded-l px-1.5 py-1 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-35"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>

                <div ref={spreadZoomMenuRef} className="relative border-x border-slate-700">
                  <button
                    type="button"
                    onClick={() => setShowSpreadZoomMenu((v) => !v)}
                    title="見開き表示倍率を選択"
                    className="inline-flex items-center gap-1 px-2 py-1 font-code text-[11px] font-medium text-slate-100 hover:bg-slate-700 whitespace-nowrap tabular-nums"
                  >
                    <span>
                      {spreadZoomMode === 'fit'
                        ? `見開き全体 ${spreadZoomPercent}%`
                        : `${spreadZoomPercent}%`}
                    </span>
                    <ChevronDown className="h-3 w-3 text-slate-400" />
                  </button>

                  {showSpreadZoomMenu && (
                    <div className="absolute right-0 z-40 mt-1 w-44 rounded-lg border border-slate-700 bg-slate-800 p-1 text-slate-100 shadow-xl">
                      <button
                        type="button"
                        onClick={() => {
                          setSpreadZoomMode('fit');
                          setShowSpreadZoomMenu(false);
                        }}
                        className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs ${
                          spreadZoomMode === 'fit'
                            ? 'bg-slate-700 font-semibold text-white'
                            : 'text-slate-200 hover:bg-slate-700/70'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Maximize2 className="h-3 w-3 text-slate-300" />
                          <span>見開き全体を表示</span>
                        </span>
                        <span className="font-code text-[10px] text-slate-400">⌘0</span>
                      </button>
                      <div className="my-1 border-t border-slate-700" />
                      {MANGA_SPREAD_ZOOM_PRESETS.map((preset) => {
                        const pct = Math.round(preset * 100);
                        const isSelected =
                          spreadZoomMode === 'custom' &&
                          Math.abs(spreadCustomZoom - preset) < 0.01;
                        return (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => {
                              applySpreadCustomZoom(preset);
                              setShowSpreadZoomMenu(false);
                            }}
                            className={`flex w-full items-center justify-between rounded px-2.5 py-1 text-left text-xs tabular-nums ${
                              isSelected
                                ? 'bg-slate-700 font-semibold text-white'
                                : 'text-slate-200 hover:bg-slate-700/70'
                            }`}
                          >
                            <span>
                              {pct}%{pct === 100 ? '（原寸）' : ''}
                            </span>
                            <span className="font-code text-[10px] text-slate-400">
                              {pct === 100 ? '⌘1' : isSelected ? '●' : ''}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={spreadEffectiveScale >= MANGA_SPREAD_ZOOM_MAX - 0.01}
                  onClick={() => handleStepSpreadZoom(1)}
                  title="拡大 (Ctrl/⌘ + +)"
                  aria-label="見開きを拡大"
                  className="rounded-r px-1.5 py-1 text-slate-300 hover:bg-slate-700 hover:text-white disabled:opacity-35"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
              </div>

              {spreadZoomMode !== 'fit' && (
                <button
                  type="button"
                  onClick={() => setSpreadZoomMode('fit')}
                  title="見開き全体を表示 (Ctrl/⌘ + 0)"
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-slate-700 whitespace-nowrap"
                >
                  <Maximize2 className="h-3 w-3 text-slate-300" />
                  <span>全体</span>
                </button>
              )}

              <select
                value={spreadCursor}
                aria-label="見開きジャンプ"
                onChange={(e) => setSpreadCursor(Number(e.target.value))}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 font-code text-[11px] text-slate-100"
              >
                {spreads.map((sp, idx) => {
                  const labels = [sp.right?.info.pageNumber, sp.left?.info.pageNumber]
                    .filter((n): n is number => typeof n === 'number')
                    .sort((a, b) => a - b)
                    .map((n) => `P${n}`)
                    .join('–');
                  return (
                    <option key={sp.spreadIndex} value={idx}>
                      見開き {idx + 1} ({labels})
                    </option>
                  );
                })}
              </select>

              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={binding === 'rtl' ? spreadCursor >= spreads.length - 1 : spreadCursor <= 0}
                  onClick={() =>
                    setSpreadCursor((prev) =>
                      binding === 'rtl'
                        ? Math.min(spreads.length - 1, prev + 1)
                        : Math.max(0, prev - 1)
                    )
                  }
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-35"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>{binding === 'rtl' ? '次の見開き' : '前の見開き'}</span>
                </button>
                <button
                  type="button"
                  disabled={binding === 'rtl' ? spreadCursor <= 0 : spreadCursor >= spreads.length - 1}
                  onClick={() =>
                    setSpreadCursor((prev) =>
                      binding === 'rtl'
                        ? Math.max(0, prev - 1)
                        : Math.min(spreads.length - 1, prev + 1)
                    )
                  }
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-35"
                >
                  <span>{binding === 'rtl' ? '前の見開き' : '次の見開き'}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Spread Book Viewport (Scroll-safe m-auto + Space pan) */}
          <div
            ref={spreadViewportRef}
            onPointerDown={(e) => handleViewportPointerDown(e, isSpacePanning)}
            onPointerMove={handleViewportPointerMove}
            onPointerUp={handleViewportPointerUp}
            onPointerCancel={handleViewportPointerUp}
            className={`flex-1 overflow-auto p-4 sm:p-6 ${
              isPanningDrag
                ? 'cursor-grabbing select-none'
                : isSpacePanning
                  ? 'cursor-grab select-none'
                  : ''
            }`}
          >
            <div className="flex min-h-full min-w-full">
              <div className="m-auto flex shrink-0 items-start gap-1.5 sm:gap-2">
                {[
                  { slot: activeSpread.left, sideLabel: '左ページ' },
                  { slot: activeSpread.right, sideLabel: '右ページ' },
                ].map(({ slot, sideLabel }, colIdx) => {
                  if (!slot) {
                    return (
                      <div
                        key={colIdx}
                        style={{
                          width: `${spreadPageWidthPx}px`,
                          height: `${spreadPageHeightPx}px`,
                        }}
                        className="flex shrink-0 flex-col items-center justify-center rounded-sm border border-dashed border-slate-700 bg-slate-800/40 text-xs text-slate-500"
                      >
                        <span>{sideLabel}（表紙裏／余白）</span>
                      </div>
                    );
                  }

                  const asset = getMangaNameForPage(scene, slot.pageIndex);
                  const bubbles = buildAutoBubblePlacements(
                    slot.page,
                    binding,
                    asset?.guideTemplate ?? 'grid_5',
                    asset?.bubbles
                  );
                  const stats = countPageStats(slot.page);

                  return (
                    <div
                      key={slot.page.id}
                      style={{ width: `${spreadPageWidthPx}px` }}
                      className="flex shrink-0 flex-col items-center gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (isSpacePanning) return;
                          setActivePageIndex(slot.pageIndex);
                          setStudioMode('draw');
                        }}
                        style={{
                          width: `${spreadPageWidthPx}px`,
                          height: `${spreadPageHeightPx}px`,
                        }}
                        title="クリックしてこのページのネームを作画・編集"
                        className={`group relative shrink-0 overflow-hidden rounded-sm bg-white shadow-2xl ring-1 ring-white/10 transition-shadow hover:ring-2 hover:ring-sky-400 ${
                          isSpacePanning ? 'pointer-events-none' : ''
                        }`}
                      >
                        {asset?.dataUrl ? (
                          <img
                            src={asset.dataUrl}
                            alt={`P${slot.info.pageNumber}`}
                            className="h-full w-full object-contain"
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-slate-400">
                            <ImageIcon className="h-8 w-8 opacity-30" />
                            <span className="text-xs">P{slot.info.pageNumber} ネーム未作画</span>
                            <span className="text-[10px] text-slate-400">
                              クリックして作画を開始
                            </span>
                          </div>
                        )}
                        {showBubbles &&
                          renderSpeechBubbleLayer(slot.page, bubbles, false, spreadEffectiveScale)}

                        {/* Subtle Hover Edit Prompt */}
                        <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">
                          クリックで編集
                        </span>
                      </button>

                      <div className="flex w-full items-center justify-between px-1 text-[11px] text-slate-300">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-code font-bold text-white">
                            P{slot.info.pageNumber}
                          </span>
                          {slot.info.isTurnPage && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              めくり
                            </span>
                          )}
                          {slot.page.note.trim() && (
                            <span className="truncate text-[10px] text-slate-400">
                              {slot.page.note.trim()}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-code text-[10px] text-slate-400 tabular-nums">
                          {stats.panelCount}コマ · {stats.totalChars}字
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* OPTION 5: IN-APP PRINT / PDF PREVIEW SHEET MODAL                  */}
      {/* ================================================================= */}
      {printSheetOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-900/75 backdrop-blur-xs">
          {/* Modal Toolbar (Hidden in Print) */}
          <div className="manga-name-no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 bg-slate-900 px-4 py-2.5 text-white">
            <div className="flex items-center gap-2">
              <Printer className="h-4 w-4 text-slate-300" />
              <span className="text-sm font-semibold">印刷・PDF用 ネームシート</span>
              <span className="text-xs text-slate-400">
                （{scene.title} · 全{pages.length}P）
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={showBubbles}
                  onChange={(e) => setShowBubbles(e.target.checked)}
                />
                <span>フキダシ表示</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={printIncludeNotes}
                  onChange={(e) => setPrintIncludeNotes(e.target.checked)}
                />
                <span>狙いメモを表示</span>
              </label>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-slate-100"
              >
                <Printer className="h-3.5 w-3.5" />
                <span>印刷 / PDFとして保存</span>
              </button>
              <button
                type="button"
                onClick={() => setPrintSheetOpen(false)}
                className="rounded border border-slate-600 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                閉じる
              </button>
            </div>
          </div>

          {/* Printable Sheet Body */}
          <div className="flex-1 overflow-y-auto p-6">
            <div className="manga-name-print-sheet mx-auto max-w-5xl rounded-lg bg-white p-6 shadow-xl space-y-6">
              <div className="flex items-baseline justify-between border-b border-slate-300 pb-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">
                    {scene.title || 'マンガ脚本'} — ネームシート
                  </h2>
                  <p className="text-xs text-slate-500">
                    全{pages.length}ページ · {binding === 'rtl' ? '右綴じ' : '左綴じ'} ·{' '}
                    {isAdult ? 'R18モード' : '一般用モード'}
                  </p>
                </div>
                <span className="font-code text-xs text-slate-400">
                  {new Date().toLocaleDateString('ja-JP')}
                </span>
              </div>

              <div className="space-y-6">
                {spreads.map((sp) => (
                  <div
                    key={sp.spreadIndex}
                    className="break-inside-avoid grid grid-cols-2 gap-3 border-b border-slate-200 pb-5 last:border-b-0"
                  >
                    {[sp.left, sp.right].map((slot, sIdx) => {
                      if (!slot) {
                        return (
                          <div
                            key={sIdx}
                            className="flex aspect-[708/1000] items-center justify-center rounded border border-dashed border-slate-200 bg-slate-50 text-xs text-slate-400"
                          >
                            余白
                          </div>
                        );
                      }
                      const asset = getMangaNameForPage(scene, slot.pageIndex);
                      const bubbles = buildAutoBubblePlacements(
                        slot.page,
                        binding,
                        asset?.guideTemplate ?? 'grid_5',
                        asset?.bubbles
                      );
                      return (
                        <div key={slot.page.id} className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-code font-bold text-slate-900">
                              P{slot.info.pageNumber}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {slot.info.shortLabel}
                            </span>
                          </div>
                          <div className="relative aspect-[708/1000] w-full overflow-hidden rounded border border-slate-300 bg-white">
                            {asset?.dataUrl ? (
                              <img
                                src={asset.dataUrl}
                                alt={`P${slot.info.pageNumber}`}
                                className="h-full w-full object-contain"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-xs text-slate-300">
                                （未作画）
                              </div>
                            )}
                            {showBubbles && renderSpeechBubbleLayer(slot.page, bubbles, false, 0.62)}
                          </div>
                          {printIncludeNotes && slot.page.note.trim() && (
                            <p className="text-[11px] text-slate-600">
                              狙い: {slot.page.note.trim()}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
