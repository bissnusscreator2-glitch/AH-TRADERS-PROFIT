import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Lock,
  Maximize2,
  Minimize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export interface LightboxPhotoItem {
  url: string;
  mediaId?: string;
  filename?: string;
  caption?: string;
}

interface TradersPhotoViewerModalProps {
  photos: LightboxPhotoItem[];
  initialIndex: number;
  downloadLocked?: boolean;
  downloadLockedReason?: string;
  onDownload?: (item: LightboxPhotoItem) => void;
  onClose: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 5;

function clampZoom(val: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(val.toFixed(2))));
}

function getTouchDistance(t1: React.Touch, t2: React.Touch): number {
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.hypot(dx, dy);
}

export default function TradersPhotoViewerModal({
  photos,
  initialIndex,
  downloadLocked = false,
  downloadLockedReason,
  onDownload,
  onClose,
}: TradersPhotoViewerModalProps) {
  const safeInitial = Math.max(0, Math.min(initialIndex, Math.max(0, photos.length - 1)));
  const [index, setIndex] = useState(safeInitial);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fitMode, setFitMode] = useState<'contain' | 'cover-width'>('contain');

  const draggingRef = useRef(false);
  const dragMovedRef = useRef(false);
  const dragStartRef = useRef({ clientX: 0, clientY: 0, panX: 0, panY: 0 });
  const pinchRef = useRef<{ active: boolean; startDist: number; startZoom: number }>({
    active: false,
    startDist: 0,
    startZoom: 1,
  });
  const lastTapRef = useRef<number>(0);

  const current = photos[index] || photos[0];
  const hasMultiple = photos.length > 1;

  // Lock body scrolling while open
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setFitMode('contain');
  }, []);

  const goPrev = useCallback(() => {
    if (!hasMultiple || zoom > 1.05) return;
    setIndex((i) => (i - 1 + photos.length) % photos.length);
    resetView();
  }, [hasMultiple, photos.length, resetView, zoom]);

  const goNext = useCallback(() => {
    if (!hasMultiple || zoom > 1.05) return;
    setIndex((i) => (i + 1) % photos.length);
    resetView();
  }, [hasMultiple, photos.length, resetView, zoom]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        goPrev();
      } else if (e.key === 'ArrowRight') {
        goNext();
      } else if (e.key === '+' || e.key === '=') {
        setZoom((z) => clampZoom(z + 0.35));
      } else if (e.key === '-') {
        setZoom((z) => {
          const next = clampZoom(z - 0.35);
          if (next <= 1.02) setPan({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === '0') {
        resetView();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNext, goPrev, onClose, resetView]);

  if (!current) return null;

  const handleZoomIn = () => setZoom((z) => clampZoom(z + 0.4));
  const handleZoomOut = () =>
    setZoom((z) => {
      const next = clampZoom(z - 0.4);
      if (next <= 1.02) setPan({ x: 0, y: 0 });
      return next;
    });

  const toggleDoubleZoom = () => {
    if (zoom > 1.1) {
      resetView();
    } else {
      setZoom(2.25);
      setPan({ x: 0, y: 0 });
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setZoom((prev) => {
      const next = clampZoom(prev + delta);
      if (next <= 1.02) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (zoom <= 1.02) return;
    e.preventDefault();
    draggingRef.current = true;
    dragMovedRef.current = false;
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!draggingRef.current || zoom <= 1.02) return;
    const dx = e.clientX - dragStartRef.current.clientX;
    const dy = e.clientY - dragStartRef.current.clientY;
    if (Math.hypot(dx, dy) > 4) dragMovedRef.current = true;
    setPan({
      x: dragStartRef.current.panX + dx,
      y: dragStartRef.current.panY + dy,
    });
  };

  const handleMouseUp = () => {
    draggingRef.current = false;
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      pinchRef.current = {
        active: true,
        startDist: getTouchDistance(e.touches[0], e.touches[1]),
        startZoom: zoom,
      };
      draggingRef.current = false;
      return;
    }
    if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTapRef.current < 280) {
        toggleDoubleZoom();
        lastTapRef.current = 0;
        return;
      }
      lastTapRef.current = now;
      if (zoom > 1.02) {
        draggingRef.current = true;
        dragStartRef.current = {
          clientX: e.touches[0].clientX,
          clientY: e.touches[0].clientY,
          panX: pan.x,
          panY: pan.y,
        };
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchRef.current.active) {
      const dist = getTouchDistance(e.touches[0], e.touches[1]);
      if (pinchRef.current.startDist > 0) {
        const ratio = dist / pinchRef.current.startDist;
        const next = clampZoom(pinchRef.current.startZoom * ratio);
        setZoom(next);
        if (next <= 1.02) setPan({ x: 0, y: 0 });
      }
      return;
    }
    if (e.touches.length === 1 && draggingRef.current && zoom > 1.02) {
      const dx = e.touches[0].clientX - dragStartRef.current.clientX;
      const dy = e.touches[0].clientY - dragStartRef.current.clientY;
      setPan({
        x: dragStartRef.current.panX + dx,
        y: dragStartRef.current.panY + dy,
      });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      pinchRef.current.active = false;
    }
    if (e.touches.length === 0) {
      draggingRef.current = false;
    }
  };

  return (
    <div
      className="ah-photo-lightbox fixed inset-0 z-[120] bg-[#050505]/95 backdrop-blur-sm flex flex-col select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Full screen photo viewer"
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      {/* Top Toolbar */}
      <div className="shrink-0 px-4 py-3 border-b border-[#302719] bg-[#0B0B0B]/95 flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[#F5F5F5]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-2 py-0.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E] font-bold">
            {index + 1} / {photos.length}
          </span>
          <span className="text-[#A6A6A6] truncate max-w-[240px]">
            {current.caption || current.filename || 'Full-Resolution Chart Image'}
          </span>
          <span className="px-2 py-0.5 rounded border border-[#302719] bg-[#141414] text-[#F5D76E]">
            {Math.round(zoom * 100)}%
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleZoomOut}
            disabled={zoom <= MIN_ZOOM}
            title="Zoom Out (-)"
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleZoomIn}
            disabled={zoom >= MAX_ZOOM}
            title="Zoom In (+)"
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              setFitMode((m) => (m === 'contain' ? 'cover-width' : 'contain'));
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            title="Fit to Screen"
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
          >
            {fitMode === 'contain' ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
            <span>Fit</span>
          </button>

          <button
            type="button"
            onClick={resetView}
            title="Reset Zoom (0)"
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          {onDownload && (
            <button
              type="button"
              disabled={downloadLocked}
              onClick={() => onDownload(current)}
              title={downloadLocked ? downloadLockedReason || 'Download locked' : 'Download full-resolution image'}
              className="h-8 px-2.5 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] text-[#F5D76E] hover:text-[#050505] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              {downloadLocked ? <Lock className="w-3.5 h-3.5 text-[#FF4D5A]" /> : <Download className="w-3.5 h-3.5" />}
              <span>{downloadLocked ? 'Locked' : 'Download'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            title="Close (Esc)"
            className="h-8 px-3 rounded border border-[#FF4D5A]/50 bg-[#1B0D10] hover:bg-[#FF4D5A] text-[#FF8A92] hover:text-[#050505] inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* Main Viewport Stage */}
      <div
        className="relative flex-1 min-h-0 flex items-center justify-center overflow-hidden p-3"
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onClick={(e) => {
          if (e.target === e.currentTarget && zoom <= 1.02 && !dragMovedRef.current) {
            onClose();
          }
        }}
        style={{ cursor: zoom > 1.02 ? 'grab' : 'zoom-in', touchAction: 'none' }}
      >
        {hasMultiple && zoom <= 1.05 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            aria-label="Previous photo"
            className="absolute left-3 z-10 w-10 h-10 rounded-full border border-[#D4AF37]/60 bg-[#0D0D0D]/90 hover:bg-[#D4AF37] text-[#F5D76E] hover:text-[#050505] flex items-center justify-center cursor-pointer transition-colors shadow-lg"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        <img
          src={current.url}
          alt={current.caption || 'Full resolution chart'}
          draggable={false}
          onDoubleClick={(e) => {
            e.stopPropagation();
            toggleDoubleZoom();
          }}
          className={`max-h-full ${
            fitMode === 'cover-width' ? 'w-full' : 'max-w-full'
          } object-contain rounded transition-transform duration-100 ease-out`}
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          }}
        />

        {hasMultiple && zoom <= 1.05 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            aria-label="Next photo"
            className="absolute right-3 z-10 w-10 h-10 rounded-full border border-[#D4AF37]/60 bg-[#0D0D0D]/90 hover:bg-[#D4AF37] text-[#F5D76E] hover:text-[#050505] flex items-center justify-center cursor-pointer transition-colors shadow-lg"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Bottom Helper Hint */}
      <div className="shrink-0 px-4 py-2 border-t border-[#302719] bg-[#0B0B0B]/95 text-center text-[10px] font-mono text-[#A6A6A6]">
        {zoom > 1.05
          ? 'Drag to pan · Double-click / Double-tap or press 0 to reset zoom · Esc to close'
          : hasMultiple
          ? 'Scroll / Pinch to zoom · Double-click to enlarge · Use ← → arrows to switch photos · Esc to close'
          : 'Scroll / Pinch to zoom · Double-click or double-tap to enlarge · Esc to close'}
      </div>
    </div>
  );
}
