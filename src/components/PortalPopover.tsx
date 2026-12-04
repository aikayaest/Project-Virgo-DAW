import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface PortalPopoverProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  align?: 'left' | 'right';
  offsetY?: number;
  width?: number;
  zIndexClass?: string;
  className?: string;
  children: React.ReactNode;
}

/**
 * Renders a floating popover directly into `document.body` so it can NEVER be clipped by
 * ancestor `overflow-hidden` / `overflow-auto` containers or painted behind sticky track headers.
 * Automatically clamps within the viewport and closes on outside clicks, Escape, or window resize.
 */
export const PortalPopover: React.FC<PortalPopoverProps> = ({
  open,
  anchorRef,
  onClose,
  align = 'left',
  offsetY = 6,
  width,
  zIndexClass = 'z-[9950]',
  className = '',
  children,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({
    left: 0,
    top: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    if (!open) {
      setPos((p) => (p.ready ? { ...p, ready: false } : p));
      return;
    }

    const updatePosition = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const menuRect = menuRef.current?.getBoundingClientRect();
      const menuW = menuRect?.width || width || 240;
      const menuH = menuRect?.height || 260;
      const pad = 8;

      let left = align === 'right' ? rect.right - menuW : rect.left;
      left = Math.max(pad, Math.min(window.innerWidth - menuW - pad, left));

      let top = rect.bottom + offsetY;
      if (top + menuH > window.innerHeight - pad && rect.top - offsetY - menuH >= pad) {
        top = rect.top - offsetY - menuH;
      } else {
        top = Math.max(pad, Math.min(window.innerHeight - menuH - pad, top));
      }

      setPos({ left: Math.round(left), top: Math.round(top), ready: true });
    };

    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && menuRef.current) {
      ro = new ResizeObserver(() => updatePosition());
      ro.observe(menuRef.current);
    }
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, anchorRef, align, offsetY, width]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, anchorRef, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: width ? `${width}px` : undefined,
        visibility: pos.ready ? 'visible' : 'hidden',
      }}
      className={`${zIndexClass} ${className}`}
    >
      {children}
    </div>,
    document.body
  );
};
