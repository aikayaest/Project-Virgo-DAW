import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { VisualizerFrame } from './visualizerTypes';

export interface SandboxedCustomCanvasHandle {
  renderLiveFrame: (frame: VisualizerFrame) => void;
  captureFrame: (frame: VisualizerFrame, width: number, height: number, quality?: number) => Promise<string>;
}

interface SandboxedCustomCanvasProps {
  code: string;
  width: number;
  height: number;
  className?: string;
  onError?: (err: string | null) => void;
}

/**
 * Strictly isolated sandboxed iframe document (`sandbox="allow-scripts"`, NO `allow-same-origin`).
 * Custom user/agent visualizer code runs here with zero access to Tauri IPC, parent DOM,
 * cookies, or localStorage, communicating solely via structured `postMessage` frames.
 */
const SANDBOX_SRCDOC = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #070b1a; }
  canvas { display: block; width: 100%; height: 100%; }
</style>
</head>
<body>
<canvas id="c"></canvas>
<script>
(function() {
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');
  let renderFn = null;
  let stateObj = {};

  function compile(code) {
    stateObj = {};
    try {
      renderFn = new Function('ctx', 'frame', '"use strict";\\n' + code);
      window.parent.postMessage({ type: 'virgo_vis_compiled', ok: true }, '*');
    } catch (err) {
      renderFn = null;
      window.parent.postMessage({ type: 'virgo_vis_error', error: String(err && err.message ? err.message : err) }, '*');
    }
  }

  function drawFrame(frame, w, h) {
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (!renderFn) return;
    frame.width = w;
    frame.height = h;
    frame.state = stateObj;
    try {
      ctx.save();
      renderFn(ctx, frame);
      ctx.restore();
    } catch (err) {
      ctx.restore();
      window.parent.postMessage({ type: 'virgo_vis_error', error: String(err && err.message ? err.message : err) }, '*');
    }
  }

  window.addEventListener('message', function(ev) {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'virgo_vis_compile') {
      compile(String(msg.code || ''));
    } else if (msg.type === 'virgo_vis_frame') {
      drawFrame(msg.frame, msg.width || 960, msg.height || 540);
    } else if (msg.type === 'virgo_vis_capture') {
      const w = msg.width || 1280;
      const h = msg.height || 720;
      if (msg.resetState) stateObj = {};
      drawFrame(msg.frame, w, h);
      let dataUrl = '';
      try {
        dataUrl = canvas.toDataURL('image/jpeg', typeof msg.quality === 'number' ? msg.quality : 0.9);
      } catch (err) {
        window.parent.postMessage({ type: 'virgo_vis_captured', reqId: msg.reqId, error: String(err) }, '*');
        return;
      }
      window.parent.postMessage({ type: 'virgo_vis_captured', reqId: msg.reqId, dataUrl }, '*');
    }
  });

  window.parent.postMessage({ type: 'virgo_vis_ready' }, '*');
})();
</script>
</body>
</html>`;

export const SandboxedCustomCanvas = forwardRef<SandboxedCustomCanvasHandle, SandboxedCustomCanvasProps>(
  ({ code, width, height, className, onError }, ref) => {
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const readyRef = useRef(false);
    const codeRef = useRef(code);
    codeRef.current = code;
    const onErrorRef = useRef(onError);
    onErrorRef.current = onError;

    const pendingCapturesRef = useRef<
      Map<number, { resolve: (url: string) => void; reject: (err: Error) => void }>
    >(new Map());
    const reqCounterRef = useRef(1);

    useEffect(() => {
      const onMessage = (ev: MessageEvent) => {
        if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
        const msg = ev.data;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'virgo_vis_ready') {
          readyRef.current = true;
          iframeRef.current.contentWindow?.postMessage(
            { type: 'virgo_vis_compile', code: codeRef.current },
            '*',
          );
        } else if (msg.type === 'virgo_vis_compiled') {
          onErrorRef.current?.(null);
        } else if (msg.type === 'virgo_vis_error') {
          onErrorRef.current?.(String(msg.error || 'Custom visualizer runtime error'));
        } else if (msg.type === 'virgo_vis_captured') {
          const pending = pendingCapturesRef.current.get(msg.reqId);
          if (pending) {
            pendingCapturesRef.current.delete(msg.reqId);
            if (msg.error) pending.reject(new Error(String(msg.error)));
            else pending.resolve(String(msg.dataUrl || ''));
          }
        }
      };

      window.addEventListener('message', onMessage);
      return () => {
        window.removeEventListener('message', onMessage);
        for (const pending of pendingCapturesRef.current.values()) {
          pending.reject(new Error('Sandboxed custom visualizer unmounted'));
        }
        pendingCapturesRef.current.clear();
      };
    }, []);

    useEffect(() => {
      if (readyRef.current && iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.postMessage({ type: 'virgo_vis_compile', code }, '*');
      }
    }, [code]);

    useImperativeHandle(
      ref,
      () => ({
        renderLiveFrame(frame: VisualizerFrame) {
          if (!readyRef.current || !iframeRef.current?.contentWindow) return;
          const { state: _ignored, ...serializable } = frame;
          iframeRef.current.contentWindow.postMessage(
            { type: 'virgo_vis_frame', frame: serializable, width, height },
            '*',
          );
        },
        captureFrame(frame: VisualizerFrame, capW: number, capH: number, quality = 0.9) {
          return new Promise<string>((resolve, reject) => {
            if (!readyRef.current || !iframeRef.current?.contentWindow) {
              reject(new Error('Sandboxed custom visualizer is not ready'));
              return;
            }
            const reqId = reqCounterRef.current++;
            pendingCapturesRef.current.set(reqId, { resolve, reject });
            const { state: _ignored, ...serializable } = frame;
            iframeRef.current.contentWindow.postMessage(
              {
                type: 'virgo_vis_capture',
                reqId,
                frame: serializable,
                width: capW,
                height: capH,
                quality,
              },
              '*',
            );
          });
        },
      }),
      [width, height],
    );

    return (
      <iframe
        ref={iframeRef}
        title="Virgo Sandboxed Custom Visualizer"
        sandbox="allow-scripts"
        srcDoc={SANDBOX_SRCDOC}
        className={className || 'w-full h-full border-0 block'}
      />
    );
  },
);

SandboxedCustomCanvas.displayName = 'SandboxedCustomCanvas';
