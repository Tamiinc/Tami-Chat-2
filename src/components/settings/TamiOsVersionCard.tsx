import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Globe,
  MapPin,
  Network,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { useLanguage } from '@/src/context/LanguageContext';
import { TamiGradientSpinner } from '@/src/components/ui/TamiGradientSpinner';
import { TAMI_ICON_STROKE } from '@/src/components/ui/TamiIcons';
import { detectPlatform } from '@/src/lib/platform/platformDetection';

type UpdateCheckStatus =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'update_available'
  | 'error';

interface VersionApiResponse {
  ok: boolean;
  osName?: string;
  version?: string;
  buildGeneration?: string;
  defaultCountry?: string;
  channel?: 'production' | 'preview' | 'development' | 'local';
  isProductionDeployment?: boolean;
  deploymentId?: string | null;
  commitSha?: string | null;
  serverTimeMs?: number;
}

interface IpLocationApiResponse {
  ok: boolean;
  ip: string;
  city: string | null;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  isp: string | null;
  timezone: string | null;
  source?: string;
  checkedAtMs?: number;
}

const CHECK_DURATION_MS = 10_000;
const COUNTRY_STORAGE_KEY = 'tami_os_country_code';
const COUNTRY_OPTIONS: Array<{ code: string; label: string }> = [
  { code: 'vn', label: 'VN · Việt Nam' },
  { code: 'us', label: 'US · United States' },
  { code: 'jp', label: 'JP · Japan' },
  { code: 'kr', label: 'KR · Korea' },
  { code: 'sg', label: 'SG · Singapore' },
  { code: 'fr', label: 'FR · France' },
  { code: 'de', label: 'DE · Germany' },
  { code: 'gb', label: 'GB · United Kingdom' },
  { code: 'th', label: 'TH · Thailand' },
];

const CLIENT_VERSION =
  typeof __TAMI_APP_VERSION__ !== 'undefined' ? __TAMI_APP_VERSION__ : '27.0';
const CLIENT_GEN =
  typeof __TAMI_BUILD_GENERATION__ !== 'undefined' ? __TAMI_BUILD_GENERATION__ : 'C26';
const DEFAULT_COUNTRY =
  typeof __TAMI_DEFAULT_COUNTRY__ !== 'undefined' ? __TAMI_DEFAULT_COUNTRY__ : 'vn';
const CLIENT_ENV =
  typeof __TAMI_CLIENT_ENV__ !== 'undefined' ? __TAMI_CLIENT_ENV__ : 'local';
const CLIENT_COMMIT =
  typeof __TAMI_CLIENT_COMMIT__ !== 'undefined' ? __TAMI_CLIENT_COMMIT__ : '';
const CLIENT_DEPLOYMENT_ID =
  typeof __TAMI_CLIENT_DEPLOYMENT_ID__ !== 'undefined' ? __TAMI_CLIENT_DEPLOYMENT_ID__ : '';

function sanitizeCountryCode(raw?: string | null): string {
  const cleaned = (raw || DEFAULT_COUNTRY || 'vn')
    .trim()
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .slice(0, 2);
  return cleaned.length === 2 ? cleaned : 'vn';
}

function compareSemverStrings(a: string, b: string): number {
  const partsA = a.split('.').map((n) => parseInt(n, 10) || 0);
  const partsB = b.split('.').map((n) => parseInt(n, 10) || 0);
  const maxLen = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < maxLen; i += 1) {
    const va = partsA[i] ?? 0;
    const vb = partsB[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function formatTamiBuildId(
  version: string,
  countryCode: string,
  generation = CLIENT_GEN
): string {
  const major = (version || '27.0').split('.')[0]?.replace(/[^0-9]/g, '') || '27';
  const safeCountry = sanitizeCountryCode(countryCode);
  return `${generation}-${major}T${version}-${safeCountry}`;
}

export function TamiOsVersionCard() {
  const { dict } = useLanguage();

  const [countryCode, setCountryCode] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(COUNTRY_STORAGE_KEY);
      return sanitizeCountryCode(saved || DEFAULT_COUNTRY);
    } catch {
      return sanitizeCountryCode(DEFAULT_COUNTRY);
    }
  });

  const [status, setStatus] = useState<UpdateCheckStatus>('idle');
  const [checkProgress, setCheckProgress] = useState(0);
  const [remainingSec, setRemainingSec] = useState(10);
  const [ipInfo, setIpInfo] = useState<IpLocationApiResponse | null>(null);
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [serverBuildId, setServerBuildId] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);

  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const autoStartedRef = useRef(false);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const buildId = useMemo(
    () => formatTamiBuildId(CLIENT_VERSION, countryCode, CLIENT_GEN),
    [countryCode]
  );

  const handleCountryChange = (nextCode: string) => {
    const clean = sanitizeCountryCode(nextCode);
    setCountryCode(clean);
    try {
      localStorage.setItem(COUNTRY_STORAGE_KEY, clean);
    } catch {
      // Ignore storage failure
    }
  };

  const handleCheckForUpdates = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setStatus('checking');
    setCheckProgress(0);
    setRemainingSec(10);
    setServerVersion(null);
    setServerBuildId(null);

    abortRef.current?.abort();
    if (timerRef.current) window.clearInterval(timerRef.current);

    const controller = new AbortController();
    abortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 9500);
    const startedAt = Date.now();

    timerRef.current = window.setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const pct = Math.min(99, Math.floor((elapsed / CHECK_DURATION_MS) * 100));
      setCheckProgress(pct);
      setRemainingSec(Math.max(1, Math.ceil((CHECK_DURATION_MS - elapsed) / 1000)));
    }, 60);

    const waitRemainingTenSeconds = async () => {
      const elapsed = Date.now() - startedAt;
      const left = Math.max(0, CHECK_DURATION_MS - elapsed);
      if (left > 0) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, left);
        });
      }
    };

    try {
      const [verResult, ipResult] = await Promise.allSettled([
        fetch(`/api/version?t=${Date.now()}`, {
          method: 'GET',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        }).then((r) => (r.ok ? (r.json() as Promise<VersionApiResponse>) : null)),
        fetch(`/api/ip-location?t=${Date.now()}`, {
          method: 'GET',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        }).then((r) => (r.ok ? (r.json() as Promise<IpLocationApiResponse>) : null)),
      ]);

      let hasWaitingSwUpdate = false;
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        try {
          const regs = await navigator.serviceWorker.getRegistrations();
          for (const reg of regs) {
            await reg.update();
            if (reg.waiting) hasWaitingSwUpdate = true;
          }
        } catch {
          // Non-fatal
        }
      }

      // Enforce full 10-second animated checking sequence before showing result
      await waitRemainingTenSeconds();

      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setCheckProgress(100);
      setRemainingSec(0);

      const resolvedIp =
        ipResult.status === 'fulfilled' && ipResult.value?.ok ? ipResult.value : null;
      if (resolvedIp) {
        setIpInfo(resolvedIp);
        if (resolvedIp.countryCode) {
          const detectedCode = sanitizeCountryCode(resolvedIp.countryCode);
          setCountryCode(detectedCode);
          try {
            localStorage.setItem(COUNTRY_STORAGE_KEY, detectedCode);
          } catch {}
        }
      }

      const data = verResult.status === 'fulfilled' ? verResult.value : null;
      if (!data || !data.ok || typeof data.version !== 'string') {
        setStatus('error');
        return;
      }

      if (!data.isProductionDeployment && CLIENT_ENV === 'production') {
        setStatus('up_to_date');
        return;
      }

      const remoteVersion = data.version.trim();
      const versionDiff = compareSemverStrings(remoteVersion, CLIENT_VERSION) > 0;
      const remoteBuildIdentity = data.deploymentId || data.commitSha || '';
      const clientBuildIdentity = CLIENT_DEPLOYMENT_ID || CLIENT_COMMIT || '';
      const productionBundleChanged = Boolean(
        data.isProductionDeployment &&
          remoteBuildIdentity &&
          clientBuildIdentity &&
          remoteBuildIdentity !== clientBuildIdentity
      );

      const effectiveCountry = resolvedIp?.countryCode
        ? sanitizeCountryCode(resolvedIp.countryCode)
        : countryCode;

      if (
        versionDiff ||
        productionBundleChanged ||
        (data.isProductionDeployment && hasWaitingSwUpdate)
      ) {
        const nextGen = data.buildGeneration || CLIENT_GEN;
        setServerVersion(remoteVersion);
        setServerBuildId(formatTamiBuildId(remoteVersion, effectiveCountry, nextGen));
        setStatus('update_available');
      } else {
        setStatus('up_to_date');
      }
    } catch {
      await waitRemainingTenSeconds();
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setCheckProgress(100);
      setRemainingSec(0);
      setStatus('error');
    } finally {
      window.clearTimeout(timeoutId);
      inFlightRef.current = false;
    }
  }, [countryCode]);

  // Run automatic 10s check once when opening Settings so IP location & build state appear smoothly
  useEffect(() => {
    if (autoStartedRef.current) return;
    autoStartedRef.current = true;
    void handleCheckForUpdates();
  }, [handleCheckForUpdates]);

  const handleReloadNow = useCallback(async () => {
    if (reloading) return;
    setReloading(true);
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const reg of regs) {
          if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          await reg.update().catch(() => {});
        }
      }
      if (typeof window !== 'undefined' && 'caches' in window) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((key) => window.caches.delete(key)));
      }
    } catch {
      // Proceed with reload
    } finally {
      window.location.reload();
    }
  }, [reloading]);

  const checkingStageText = useMemo(() => {
    if (checkProgress < 25) return dict.tamiOs.stageConnecting;
    if (checkProgress < 55) return dict.tamiOs.stageResolvingIp;
    if (checkProgress < 82) return dict.tamiOs.stageGeoLookup;
    return dict.tamiOs.stageVerifyingBuild;
  }, [checkProgress, dict.tamiOs]);

  const formattedLocation = useMemo(() => {
    if (!ipInfo) return null;
    const parts = [ipInfo.city, ipInfo.region, ipInfo.country].filter(
      (v): v is string => Boolean(v && v.trim())
    );
    return parts.join(', ') || ipInfo.countryCode || 'Unknown';
  }, [ipInfo]);

  return (
    <section
      aria-label="TamiOS version"
      className="relative overflow-hidden rounded-[30px] border border-white/25 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.68)] px-6 py-7 sm:px-8 sm:py-8 text-center"
    >
      {/* Crisp visible TamiOS artwork backdrop (no muddy dark veil) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-cover bg-center opacity-100 scale-[1.02]"
        style={{
          backgroundImage:
            "url('/assets/aistudio/file_000000002c70820694e13a6751c2720f_40b33671.png')",
        }}
      />
      {/* Gentle edge vignette solely for text contrast without obscuring artwork */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/15 via-black/22 to-black/55"
      />

      <div className="relative z-10 flex flex-col items-center space-y-4">
        {/* Top OS Pill */}
        <span className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-black/35 backdrop-blur-md border border-white/20 text-[11px] font-bold tracking-[0.18em] uppercase text-white shadow-sm">
          <ShieldCheck strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5 text-[#FFB300]" />
          <span>{detectPlatform().isDesktop ? 'TAMI PC · 27.0 DESKTOP' : dict.tamiOs.badgeLabel}</span>
        </span>

        {/* Hero Version Number */}
        <div className="py-1 select-none drop-shadow-[0_6px_22px_rgba(0,0,0,0.45)]">
          <span className="text-5xl sm:text-6xl font-extrabold tracking-tight bg-gradient-to-r from-[#FFF700] via-[#FF8A00] to-[#FF2E00] bg-clip-text text-transparent">
            {CLIENT_VERSION}
          </span>
        </div>

        {/* Build ID & Country Code Switcher */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="px-3.5 py-1.5 rounded-full bg-black/38 backdrop-blur-md border border-white/20 text-xs font-bold tracking-wide text-white tabular-nums">
            {buildId}
          </span>

          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/38 backdrop-blur-md border border-white/20 text-[11px] font-bold text-white hover:bg-black/50 transition-colors cursor-pointer">
            <Globe strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5 shrink-0 text-[#FFB300]" />
            <select
              aria-label="Region code"
              value={countryCode}
              onChange={(e) => handleCountryChange(e.target.value)}
              className="bg-transparent text-white focus:outline-none cursor-pointer uppercase"
            >
              {COUNTRY_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code} className="bg-[#1B1E28] text-white">
                  {opt.code.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* 10-Second Staged IP & Build Checking Animation */}
        {status === 'checking' && (
          <div className="w-full max-w-md rounded-3xl bg-black/48 backdrop-blur-xl border border-white/20 px-5 py-4 space-y-3 text-left shadow-xl">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <TamiGradientSpinner size={18} />
                <span className="text-xs font-bold text-white truncate">{checkingStageText}</span>
              </div>
              <span className="text-xs font-extrabold text-[#FFB300] tabular-nums shrink-0">
                {checkProgress}% · {remainingSec}s
              </span>
            </div>

            <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#FFF700] via-[#FF6500] to-[#FF1600] transition-all duration-100 ease-linear"
                style={{ width: `${Math.max(4, checkProgress)}%` }}
              />
            </div>

            <div className="flex items-center justify-between text-[11px] text-white/75">
              <span>TamiOS · /api/version</span>
              <span>GeoIP · /api/ip-location</span>
            </div>
          </div>
        )}

        {/* Revealed Real IP Geolocation Panel (shown only after 10s check finishes) */}
        {status !== 'checking' && ipInfo && (
          <div className="w-full max-w-md rounded-3xl bg-black/48 backdrop-blur-xl border border-white/22 px-4 py-3.5 text-left space-y-2.5 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 min-w-0">
                <span className="w-7 h-7 rounded-full bg-gradient-to-br from-[#FFB300] to-[#FF1600] flex items-center justify-center text-white shrink-0">
                  <MapPin strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-white/70">
                    {dict.tamiOs.detectedLocationLabel}
                  </p>
                  <p className="text-sm font-bold text-white truncate">
                    {formattedLocation}
                    {ipInfo.countryCode ? ` (${ipInfo.countryCode})` : ''}
                  </p>
                </div>
              </div>

              <span className="px-2.5 py-1 rounded-full bg-white/12 border border-white/15 text-[11px] font-mono font-bold text-[#FFB300] shrink-0">
                {ipInfo.ip}
              </span>
            </div>

            {(ipInfo.isp || ipInfo.timezone) && (
              <div className="pt-2 border-t border-white/12 flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/80">
                {ipInfo.isp && (
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <Network strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5 text-[#FFB300] shrink-0" />
                    <span className="truncate">{ipInfo.isp}</span>
                  </span>
                )}
                {ipInfo.timezone && (
                  <span className="px-2 py-0.5 rounded-full bg-white/10 text-[10px] font-semibold shrink-0">
                    {ipInfo.timezone}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Update Status Result (only after 10s check finishes) */}
        {status === 'update_available' && (
          <div className="w-full max-w-md rounded-3xl bg-black/50 backdrop-blur-xl border border-[#F97316]/50 px-4 py-3.5 text-left space-y-2.5">
            <div className="flex items-start gap-2.5">
              <Sparkles className="w-4 h-4 text-[#FFB300] shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-sm font-bold text-white">{dict.tamiOs.updateAvailable}</p>
                <p className="text-xs text-white/80 leading-relaxed">
                  {serverBuildId || serverVersion}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleReloadNow()}
              disabled={reloading}
              className="w-full min-h-[40px] px-4 rounded-full bg-gradient-to-r from-[#FFF700] via-[#FF6500] to-[#FF1600] text-white text-xs font-bold inline-flex items-center justify-center gap-2 hover:brightness-110 active:scale-[0.99] transition-all disabled:opacity-60"
            >
              {reloading ? (
                <TamiGradientSpinner size={14} />
              ) : (
                <RefreshCw strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
              )}
              <span>{dict.tamiOs.reloadNow}</span>
            </button>
          </div>
        )}

        {status === 'up_to_date' && (
          <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-emerald-500/25 backdrop-blur-md border border-emerald-300/40 text-xs font-bold text-white shadow-sm">
            <CheckCircle2 strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4 text-emerald-300 shrink-0" />
            <span>{dict.tamiOs.upToDate}</span>
          </div>
        )}

        {status === 'error' && (
          <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-red-500/28 backdrop-blur-md border border-red-300/40 text-xs font-bold text-white shadow-sm">
            <WifiOff strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4 text-red-200 shrink-0" />
            <span>{dict.tamiOs.unableToCheck}</span>
          </div>
        )}

        {/* Primary Action Pill */}
        <div className="pt-1 w-full max-w-xs">
          <button
            type="button"
            disabled={status === 'checking' || reloading}
            onClick={() => void handleCheckForUpdates()}
            className="w-full min-h-[44px] px-5 rounded-full bg-black/45 hover:bg-black/60 backdrop-blur-xl border border-white/25 text-sm font-bold text-white inline-flex items-center justify-center gap-2 transition-all active:scale-[0.98] disabled:opacity-60 cursor-pointer shadow-lg"
          >
            {status === 'checking' ? (
              <>
                <TamiGradientSpinner size={15} />
                <span>{dict.tamiOs.checkingBtn}</span>
              </>
            ) : (
              <>
                <RefreshCw strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4 text-[#FFB300]" />
                <span>{dict.tamiOs.checkUpdatesBtn}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
