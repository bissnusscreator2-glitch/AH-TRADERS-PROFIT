import React, { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, Smartphone, Wifi, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => {
          void install();
        }}
        title="Install AH TRADING App on Android / Desktop"
        className={`inline-flex items-center gap-1.5 rounded border border-[#D4AF37] bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
          compact ? 'h-7 px-2.5 text-[11px]' : 'h-8 px-3 text-xs'
        }`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className={compact ? 'hidden sm:inline' : ''}>Install App</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        title="Install as Mobile App (Android / iOS)"
        className={`inline-flex items-center gap-1.5 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[#F5D76E] font-medium transition-colors cursor-pointer whitespace-nowrap ${
          compact ? 'h-7 px-2 text-[11px]' : 'h-8 px-3 text-xs'
        }`}
      >
        <Smartphone className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
        <span className={compact ? 'hidden sm:inline' : ''}>Get App</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#302719] bg-[#0D0D0D] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#302719] pb-3">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-[#D4AF37]" />
                <h3 className="font-display text-sm font-bold text-[#F5D76E]">
                  Install AH TRADING Mobile App
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <div className="space-y-2 text-xs text-[#F5F5F5] leading-relaxed">
                <p className="text-[#F5D76E] font-semibold">iPhone / iPad (Safari):</p>
                <p>1. Open the live URL in Safari.</p>
                <p>2. Tap the <strong>Share</strong> icon in Safari toolbar.</p>
                <p>3. Scroll down and tap <strong>Add to Home Screen</strong>.</p>
              </div>
            ) : (
              <div className="space-y-3 text-xs text-[#F5F5F5] leading-relaxed">
                <div>
                  <p className="text-[#F5D76E] font-semibold">Option 1 — Instant Android App Install (No Play Store needed):</p>
                  <p className="text-[#A6A6A6] mt-0.5">
                    Open the live URL in Chrome on Android, open the <strong>⋮ Menu</strong> and tap <strong>Install app</strong> / <strong>Add to Home screen</strong>. It installs as a standalone full-screen app on your phone.
                  </p>
                </div>
                <div className="border-t border-[#302719] pt-2.5 space-y-2">
                  <p className="text-[#F5D76E] font-semibold">Option 2 — Android APK Project &amp; Build (.apk):</p>
                  <p className="text-[#A6A6A6]">
                    Cloud server par Java/Android SDK na hone ki wajah se pre-built <code className="text-[#F5D76E]">.apk</code> binary yahan compile nahi hoti. Poora Android APK project Code section ke <code className="text-[#F5D76E]">/android-apk/</code> folder mein hai (App: <strong>AH TRADING</strong>, Package: <code className="text-[#F5D76E]">com.ahtraders.ahtrading</code>).
                  </p>
                  <p className="text-[#A6A6A6]">
                    Niche se project ZIP download karke Android Studio (&rarr; Build APK) se <code className="text-[#F5D76E]">AH-TRADING-debug.apk</code> banayein, ya bina Android Studio ke <strong>pwabuilder.com</strong> par live URL daal kar direct <code className="text-[#F5D76E]">.apk</code> download karein.
                  </p>
                  <a
                    href="/api/apk/project.zip"
                    download="AH-TRADING-android-apk-project.zip"
                    className="w-full h-8 rounded border border-[#D4AF37]/70 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Android APK Project (.zip)</span>
                  </a>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full h-9 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function formatSyncTimestamp(iso?: string | null): string {
  if (!iso) return 'Not synced yet';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return 'Not synced yet';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function OfflineIndicator({
  lastSyncedAt,
  syncing = false,
}: {
  lastSyncedAt?: string | null;
  syncing?: boolean;
}) {
  const isOnline = useOnlineStatus();
  const prevOnlineRef = useRef(isOnline);
  const [justReconnected, setJustReconnected] = useState(false);

  useEffect(() => {
    if (!prevOnlineRef.current && isOnline) {
      setJustReconnected(true);
      const timer = setTimeout(() => setJustReconnected(false), 3600);
      prevOnlineRef.current = isOnline;
      return () => clearTimeout(timer);
    }
    prevOnlineRef.current = isOnline;
    return undefined;
  }, [isOnline]);

  if (isOnline && !syncing && !justReconnected) return null;

  if (isOnline) {
    return (
      <div className="fixed bottom-20 md:bottom-4 left-3 right-3 sm:right-auto z-50 flex items-center gap-2 rounded-lg border border-[#00D68F]/60 bg-[#0B1C16] px-3 py-2 text-xs font-mono text-[#00D68F] shadow-xl max-w-sm">
        {syncing ? (
          <>
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>Back online — Syncing account &amp; market data…</span>
          </>
        ) : (
          <>
            <Wifi className="w-3.5 h-3.5 shrink-0" />
            <span>Connection restored — Workspace synced</span>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 md:bottom-4 left-3 right-3 sm:right-auto z-50 flex items-center gap-2.5 rounded-lg border border-[#D4AF37]/70 bg-[#111111]/95 backdrop-blur px-3 py-2 text-xs font-mono text-[#F5D76E] shadow-2xl max-w-sm"
    >
      <WifiOff className="w-4 h-4 text-[#FF4D5A] shrink-0" />
      <div className="min-w-0 leading-tight">
        <div className="font-bold text-[#F5F5F5]">You are offline</div>
        <div className="text-[10px] text-[#A6A6A6] truncate">
          Last synced: {formatSyncTimestamp(lastSyncedAt)} · Trading paused
        </div>
      </div>
    </div>
  );
}
