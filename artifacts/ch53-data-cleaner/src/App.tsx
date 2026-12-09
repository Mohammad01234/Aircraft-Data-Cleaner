import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  Activity, AlertCircle, ArrowDownToLine, ArrowRight, AudioLines, Check,
  CheckCircle2, ChevronLeft, ChevronRight, CircleHelp, Clock3,
  FileJson2, FileUp, Filter, Gauge, HardDrive, History, Layers3, LoaderCircle,
  LockKeyhole, Plane, RefreshCw, Search, ShieldCheck, SlidersHorizontal,
  Sparkles, UploadCloud, X,
} from 'lucide-react';
import {
  getGetDataSessionQueryKey, getGetFftAuditQueryKey, getGetSessionAnalyticsQueryKey,
  getGetSessionFlightsQueryKey, useApplyCleanup, useCloseDataSession,
  useCreateDataSession, useExportCleanedData, useGetDataSession, useGetFftAudit,
  useGetSessionAnalytics, useGetSessionFlights, usePreviewCleanup,
  type CleanupOptions, type CleanupPreview, type DataSession,
} from '@workspace/api-client-react';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import {
  Menubar, MenubarContent, MenubarMenu, MenubarRadioGroup, MenubarRadioItem, MenubarTrigger,
} from '@/components/ui/menubar';
const queryClient = new QueryClient();
const countFields = [
  ['aircraft', 'Aircraft'], ['tests', 'Tests'], ['flights', 'Flights'],
  ['balanceReadings', 'Balance readings'], ['trackReadings', 'Track readings'],
  ['fftCaptures', 'FFT captures'], ['fftSamples', 'FFT samples'],
] as const;
type BooleanOptionKey = { [K in keyof CleanupOptions]: CleanupOptions[K] extends boolean ? K : never }[keyof CleanupOptions];
const cleanupChoices: { key: BooleanOptionKey; title: string; detail: string }[] = [
  { key: 'removeEmptyFlights', title: 'Remove empty flights', detail: 'Flights with no BalanceData and no TrackData' },
  { key: 'mergeByDays', title: 'Merge regarding chosen days', detail: 'Merge tests that are only a chosen days apart' },
  { key: 'splitByDays', title: 'split regarding chosen days', detail: 'split tests that are only a chosen days apart' },
  { key: 'keepTestswithMaininLIMITS', title: 'Keep tests with a Main flight within limits for all conditions', detail: 'Keeps a test only if at least one flight has Main balance and track in every condition, all within limits' },
  { key: 'keepTestswithTailinLIMITS', title: 'Keep tests with a Tail flight within limits for all conditions', detail: 'Keeps a test only if at least one flight has a Tail balance reading in every condition, each at or under its limit where one is defined' },
  { key: 'keepTestswithCabininLIMITS', title: 'Keep tests with a Cabin flight within limits for all conditions', detail: 'Keeps a test only if at least one flight has a Cabin balance reading in every condition, each at or under its limit where one is defined' },
  { key: 'removeSmallAmplitude', title: 'Remove near-zero balance measurements', detail: 'Drops balance readings at or below 0.0005 ips, and linked track/FFT/predicted data' },
  { key: 'removeWorseningQ', title: 'Remove tests with worsening quality (Qa)', detail: "Deletes a test if any rotor part's quality score gets worse between flights" },
  { key: 'mergeKnownTailVariants', title: 'Merge known tail variants', detail: 'Documented tail-number variants' },
  { key: 'removeJunkAircraft', title: 'Remove junk aircraft records', detail: 'Known non-aircraft entries' },
  { key: 'applyDateCorrections', title: 'Apply date corrections', detail: 'Documented date corrections' },
  { key: 'removeTargetedTests', title: 'Remove targeted tests', detail: 'Tests explicitly covered by cleanup rules' },
  { key: 'mergeEvidenceBasedChains', title: 'Merge evidence-based chains', detail: 'Chains supported by matching evidence' },
];
const initialOptions: CleanupOptions = {
  removeEmptyFlights: true,
  mergeByDays: false,
  mergeGapDays: 6,
  splitByDays: false,
  splitGapDays: 6,
  keepTestswithMaininLIMITS: false,
  keepTestswithTailinLIMITS: false,
  keepTestswithCabininLIMITS: false,
  removeSmallAmplitude: false,
  removeWorseningQ: false,
  mergeKnownTailVariants: false,
  removeJunkAircraft: false,
  applyDateCorrections: false,
  removeTargetedTests: false,
  mergeEvidenceBasedChains: false,
};

type LocalEvent = { label: string; time: string; tone?: 'success' | 'warning' };
// The seven flight-distribution histograms (same rules as the MATLAB script).
// Haupt = main rotor (Haupt or Main), Heck = tail rotor (Heck or Tail).
const HISTOGRAMS = [
  { key: 'allFlightsPerTest', title: '1 · All flights per test', xLabel: 'Number of flights per test' },
  { key: 'hauptFlightsPerTest', title: '2 · Haupt flights per test', xLabel: 'Number of Haupt flights per test' },
  { key: 'heckFlightsPerTest', title: '3 · Heck flights per test', xLabel: 'Number of Heck flights per test' },
  { key: 'hauptBodenlaufPerTest', title: '4 · Haupt · Bodenlauf/Ground/Parallel only', xLabel: 'Number of Haupt ground-only flights per test' },
  { key: 'hauptOtherConditionsPerTest', title: '5 · Haupt · Other conditions', xLabel: 'Number of Haupt other-condition flights per test' },
  { key: 'heckBodenlaufPerTest', title: '6 · Heck · Bodenlauf/Ground/Parallel only', xLabel: 'Number of Heck ground-only flights per test' },
  { key: 'heckOtherConditionsPerTest', title: '7 · Heck · Other conditions', xLabel: 'Number of Heck other-condition flights per test' },
] as const;
const nowLabel = () => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date());
const prettyBytes = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const friendlyError = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed. Try again.';

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Workbench />
    </QueryClientProvider>
  );
}

const mergeDayChoices = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 21, 30];

function MergeDaysRow({ title, checked, days, onToggle, onPick }: {
  title: string; checked: boolean; days: number;
  onToggle: (checked: boolean) => void; onPick: (days: number) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <label className="flex cursor-pointer items-center justify-between gap-4 py-3.5" data-testid="option-mergeByDays">
          <span>
            <span className="block text-[11px] font-semibold text-[#36484b]">{title}</span>
            <span className="mt-1 block text-[9px] text-[#858c88]">
              {checked
                ? <>Tests up to {days} day{days === 1 ? '' : 's'} apart are merged · <button type="button" onClick={(event) => { event.preventDefault(); setOpen(true); }} className="font-semibold text-[#28665f] underline">change</button></>
                : 'Merge tests that are only a few days apart'}
            </span>
          </span>
          <input type="checkbox" checked={checked} onChange={(event) => { onToggle(event.target.checked); setOpen(event.target.checked); }} className="h-4 w-4 shrink-0 accent-[#28665f]" aria-label={title} />
        </label>
      </PopoverAnchor>
      <PopoverContent align="end" className="w-64 border-[#d8d2c5] bg-[#fbfaf5] p-3" data-testid="popover-merge-days">
        <div className="text-[10px] font-semibold text-[#36484b]">Maximum days between tests</div>
        <div className="mt-2 grid grid-cols-4 gap-1.5">
          {mergeDayChoices.map((value) => (
            <button key={value} type="button" onClick={() => { onPick(value); setOpen(false); }}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-semibold ${value === days ? 'border-[#234e52] bg-[#234e52] text-[#f7f5ed]' : 'border-[#d8d2c5] bg-white text-[#36484b] hover:bg-[#efece1]'}`}>
              {value}
            </button>
          ))}
        </div>
        <p className="mt-2 text-[9px] leading-4 text-[#7d8582]">Days between the last flight of one test and the first flight of the next test.</p>
      </PopoverContent>
    </Popover>
  );
}

function SplitDaysRow({
  title,
  checked,
  days,
  onToggle,
  onPick,
}: {
  title: string;
  checked: boolean;
  days: number;
  onToggle: (checked: boolean) => void;
  onPick: (days: number) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <label
          className="flex cursor-pointer items-center justify-between gap-4 py-3.5"
          data-testid="option-splitByDays"
        >
          <span>
            <span className="block text-[11px] font-semibold text-[#36484b]">
              {title}
            </span>

            <span className="mt-1 block text-[9px] text-[#858c88]">
              {checked ? (
                <>
                  Split when flights are {days} or more days apart ·{' '}
                  <button
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      setOpen(true);
                    }}
                    className="font-semibold text-[#28665f] underline"
                  >
                    change
                  </button>
                </>
              ) : (
                'Split tests when there is a long gap between flights'
              )}
            </span>
          </span>

          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => {
              const enabled = event.target.checked;
              onToggle(enabled);
              setOpen(enabled);
            }}
            className="h-4 w-4 shrink-0 accent-[#28665f]"
            aria-label={title}
          />
        </label>
      </PopoverAnchor>

      <PopoverContent
        align="end"
        className="w-64 border-[#d8d2c5] bg-[#fbfaf5] p-3"
        data-testid="popover-split-days"
      >
        <div className="text-[10px] font-semibold text-[#36484b]">
          Minimum gap between flights
        </div>

        <div className="mt-2 grid grid-cols-4 gap-1.5">
          {mergeDayChoices.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                onPick(value);
                setOpen(false);
              }}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-semibold ${
                value === days
                  ? 'border-[#234e52] bg-[#234e52] text-[#f7f5ed]'
                  : 'border-[#d8d2c5] bg-white text-[#36484b] hover:bg-[#efece1]'
              }`}
            >
              {value}
            </button>
          ))}
        </div>

        <p className="mt-2 text-[9px] leading-4 text-[#7d8582]">
          A gap at least this long starts a new test at the later flight.
          The selected value is saved when you choose it.
        </p>
      </PopoverContent>
    </Popover>
  );
}

function Workbench() {
  const qc = useQueryClient();
  const [sessionId, setSessionId] = useState(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('sessionId');
    return fromUrl || window.localStorage.getItem('ch53-session-id') || '';
  });
  const [file, setFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [options, setOptions] = useState<CleanupOptions>(initialOptions);
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [search, setSearch] = useState('');
  const [tailFilter, setTailFilter] = useState('');
  const [conditionFilter, setConditionFilter] = useState('');
  const [flightPage, setFlightPage] = useState(1);
  const [expandedFlight, setExpandedFlight] = useState('');
  const [activity, setActivity] = useState<LocalEvent[]>([]);
  const [exportRequested, setExportRequested] = useState(false);
  const [showHistos, setShowHistos] = useState(false);
  // Histograms hide the 0 bin (tests with no such flight) unless this is on.
  const [showZeros, setShowZeros] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const sessionQuery = useGetDataSession({ sessionId: sessionId || '' }, {
    query: { enabled: !!sessionId, queryKey: getGetDataSessionQueryKey({ sessionId: sessionId || '' }) },
  });
  const session = sessionQuery.data;
  const flightsParams = useMemo(() => ({
    sessionId: sessionId || '', page: flightPage, limit: 6,
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(tailFilter.trim() ? { tailNumber: tailFilter.trim() } : {}),
    ...(conditionFilter ? { condition: conditionFilter } : {}),
  }), [sessionId, flightPage, search, tailFilter, conditionFilter]);
  const flightsQuery = useGetSessionFlights(flightsParams, {
    query: { enabled: !!sessionId, queryKey: getGetSessionFlightsQueryKey(flightsParams) },
  });
  const analyticsQuery = useGetSessionAnalytics(sessionId || '', {
    query: { enabled: !!sessionId, queryKey: getGetSessionAnalyticsQueryKey(sessionId || '') },
  });
  const fftQuery = useGetFftAudit(sessionId || '', {
    query: { enabled: !!sessionId, queryKey: getGetFftAuditQueryKey(sessionId || '') },
  });
  const exportQuery = useExportCleanedData(sessionId || '', {
    query: { enabled: !!sessionId && exportRequested && !!session?.cleaned, queryKey: ['export-cleaned-data', sessionId] },
  });
  const createSession = useCreateDataSession();
  const previewCleanup = usePreviewCleanup();
  const applyCleanup = useApplyCleanup();
  const closeSession = useCloseDataSession();

  const addActivity = (label: string, tone?: LocalEvent['tone']) =>
    setActivity((events) => [{ label, time: nowLabel(), tone }, ...events].slice(0, 6));

  useEffect(() => {
    if (!sessionId) return;
    const closeTemporarySession = () => {
      closeSession.mutate({ sessionId });
      window.localStorage.removeItem('ch53-session-id');
    };
    window.addEventListener('pagehide', closeTemporarySession);
    return () => window.removeEventListener('pagehide', closeTemporarySession);
  }, [sessionId]);

  const acceptFile = (picked: File | undefined) => {
  if (!picked) return;

  const name = picked.name.toLowerCase();
  const supportedExtension =
    name.endsWith(".json") ||
    name.endsWith(".json.txt") ||
    name.endsWith(".txt");

  const supportedMime =
    picked.type === "application/json" ||
    picked.type === "text/plain" ||
    picked.type === "";

  if (!supportedExtension || !supportedMime) {
    setFile(null);
    addActivity(
      "Import rejected · select a JSON file or a text file containing JSON",
      "warning",
    );
    return;
  }

  setFile(picked);
};
  const startUpload = () => {
    if (!file || createSession.isPending) return;
    createSession.mutate({ data: file }, {
      onSuccess: (created: DataSession) => {
        if (sessionId && sessionId !== created.sessionId) closeSession.mutate({ sessionId });
        setSessionId(created.sessionId);
        window.localStorage.setItem('ch53-session-id', created.sessionId);
        window.history.replaceState({}, '', `/?sessionId=${encodeURIComponent(created.sessionId)}`);
        setPreview(null);
        setExportRequested(false);
        setFlightPage(1);
        addActivity(`Imported ${created.filename}`, 'success');
        qc.setQueryData(getGetDataSessionQueryKey({ sessionId: created.sessionId }), created);
      },
      onError: () => addActivity('Import failed · original file remains unchanged', 'warning'),
    });
  };
  const runPreview = () => {
    if (!sessionId) return;
    setPreview(null);
    previewCleanup.mutate({ sessionId, data: options }, {
      onSuccess: (result) => {
        setPreview(result);
        addActivity('Cleanup proposal generated · no changes applied');
      },
      onError: () => addActivity('Cleanup preview failed', 'warning'),
    });
  };
  const applyProposal = () => {
    if (!sessionId || !preview) return;
    const fftRemoved = preview.fftSamplesChanged;
    const fftNote = fftRemoved > 0
      ? ` ${fftRemoved.toLocaleString()} FFT samples will be removed together with the data they belong to.`
      : ' No FFT samples will be removed.';
    if (!window.confirm(`Apply this reviewed cleanup proposal to the temporary session?${fftNote}`)) return;
    applyCleanup.mutate({ sessionId }, {
      onSuccess: (updated) => {
        qc.setQueryData(getGetDataSessionQueryKey({ sessionId }), updated);
        void qc.invalidateQueries({ queryKey: getGetSessionAnalyticsQueryKey(sessionId) });
        void qc.invalidateQueries({ queryKey: getGetFftAuditQueryKey(sessionId) });
        void qc.invalidateQueries({ queryKey: getGetSessionFlightsQueryKey(flightsParams) });
        addActivity(
          fftRemoved > 0
            ? `Approved cleanup applied · ${fftRemoved.toLocaleString()} FFT samples removed`
            : 'Approved cleanup applied · no FFT samples removed',
          'success',
        );
        setExportRequested(false);
      },
      onError: () => addActivity('Apply failed · session remains available', 'warning'),
    });
  };
  const clearSession = () => {
    if (!sessionId) return;
    if (!window.confirm('Close this temporary session? Its imported data will be removed.')) return;
    closeSession.mutate({ sessionId }, {
      onSuccess: () => {
        window.localStorage.removeItem('ch53-session-id');
        window.history.replaceState({}, '', '/');
        setSessionId('');
        setFile(null);
        setPreview(null);
        setExportRequested(false);
        addActivity('Temporary session closed', 'success');
      },
      onError: () => addActivity('Session could not be closed', 'warning'),
    });
  };
  const beginExport = () => {
    if (!session?.cleaned) return;
    setExportRequested(true);
    void exportQuery.refetch();
    addActivity('Original-schema export requested');
  };

  const counts = session?.counts;
  const analytics = analyticsQuery.data;
  const flights = flightsQuery.data;
  const fft = fftQuery.data;
  const shownEvents = [...activity, ...(session?.log ?? []).map((label) => ({ label, time: 'API' }))].slice(0, 7);

  return (
    <div className="min-h-[100dvh] bg-[#f1eee5] text-[#202c35]">
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-[246px] flex-col bg-[#172832] text-[#e9e8df] lg:flex">
        <div className="flex h-[76px] items-center gap-3 border-b border-white/10 px-6">
          <div className="relative flex h-10 w-10 items-center justify-center rounded-lg bg-[#d5a348] text-[#172832]">
            <Plane size={20} strokeWidth={2.2} />
            <span className="absolute -bottom-1 -right-1 h-2.5 w-2.5 rounded-full border-2 border-[#172832] bg-[#89b09b]" />
          </div>
          <div>
            <div className="text-[12px] font-extrabold tracking-[.14em] text-[#f5f2e9]">ROTOR / RECORDS</div>
            <div className="mt-0.5 font-mono text-[9px] tracking-[.16em] text-[#9eb0b2]">CH-53G MAINTENANCE</div>
          </div>
        </div>
        <div className="px-4 pt-7">
          <div className="mb-3 px-3 font-mono text-[9px] uppercase tracking-[.2em] text-[#809398]">Workbench</div>
          <div className="flex items-center gap-3 rounded-md bg-white/[.08] px-3 py-3 text-[12px] font-semibold text-[#f5f2e9]">
            <Layers3 size={15} className="text-[#e0b458]" /> Session cleaner
            <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#e0b458]" />
          </div>
          <a href="/data-app/" className="mt-1 flex items-center gap-3 rounded-md px-3 py-3 text-[12px] font-medium text-[#adbdbe] transition hover:bg-white/[.06] hover:text-white" data-testid="link-analytics">
            <Gauge size={15} /> Analytics workspace <ArrowRight className="ml-auto" size={13} />
          </a>
        </div>
        <div className="mx-6 mt-auto mb-5 rounded-lg border border-white/10 bg-white/[.035] p-4">
          <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[.15em] text-[#b9c9c5]"><LockKeyhole size={12} /> Temporary by design</div>
          <p className="mt-2 text-[11px] leading-[1.65] text-[#91a3a5]">Session data is held only for the review window. Export before closing.</p>
          <div className="mt-4 flex items-center gap-2 border-t border-white/10 pt-3 font-mono text-[9px] text-[#d3b166]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#d3b166]" /> FFT values never edited
          </div>
        </div>
        <div className="border-t border-white/10 px-6 py-4 font-mono text-[9px] tracking-[.12em] text-[#819398]">DATA QUALITY CELL · 01</div>
      </aside>

      <main className="min-h-[100dvh] lg:ml-[246px]">
        <header className="flex min-h-[76px] items-center justify-between border-b border-[#dcd7ca] bg-[#f7f5ed] px-5 sm:px-8">
          <div className="flex items-center gap-3">
            <div className="lg:hidden flex h-9 w-9 items-center justify-center rounded-md bg-[#172832] text-[#e0b458]"><Plane size={17} /></div>
            <div>
              <div className="font-mono text-[9px] uppercase tracking-[.16em] text-[#758087]">Data integrity / rotor systems</div>
              <div className="mt-1 text-[13px] font-bold tracking-[-.02em]">Record cleaning station</div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-2 rounded-full border border-[#d8d4c9] bg-[#fbfaf5] px-3 py-1.5 sm:flex">
              <span className={`h-1.5 w-1.5 rounded-full ${session ? 'bg-[#56846c]' : 'bg-[#aaa99f]'}`} />
              <span className="font-mono text-[9px] uppercase tracking-[.1em] text-[#626d70]">{session ? 'Session active' : 'No active session'}</span>
            </div>
            <a href="/data-app/" className="flex items-center gap-2 rounded-md bg-[#e5e1d6] px-3 py-2 text-[11px] font-bold text-[#34464c] hover:bg-[#dcd7ca] sm:hidden" data-testid="link-analytics-mobile">Analytics <ArrowRight size={13} /></a>
            {session && <button onClick={clearSession} disabled={closeSession.isPending} className="flex items-center gap-2 rounded-md border border-[#d8d4c9] px-3 py-2 text-[11px] font-semibold text-[#687176] hover:border-[#b2a99a] hover:text-[#263940] disabled:opacity-50" data-testid="button-close-session"><X size={13} /> Close session</button>}
          </div>
        </header>

        <div className="mx-auto max-w-[1390px] px-4 pb-12 pt-7 sm:px-8 lg:px-10">
          <div className="mb-7 flex flex-col justify-between gap-5 md:flex-row md:items-end">
            <div className="animate-enter">
              <div className="mb-2 flex items-center gap-2 font-mono text-[9px] uppercase tracking-[.2em] text-[#758087]"><span className="h-px w-6 bg-[#c0933f]" /> Rotor-track &amp; balance data</div>
              <h1 className="text-[29px] font-extrabold leading-[1.1] tracking-[-.055em] text-[#1d2e37] sm:text-[38px]">Clean the record.<br className="sm:hidden" /> Keep the evidence.</h1>
              <p className="mt-2 max-w-[620px] text-[12px] leading-6 text-[#6d7778]">Review documented cleanup proposals against the source dataset. Every change is previewed before it is applied.</p>
            </div>
            <div className="flex items-center gap-2 self-start rounded-md border border-[#d9d4c7] bg-[#f9f7f0] px-3 py-2 font-mono text-[9px] uppercase tracking-[.1em] text-[#677579] md:self-auto">
              <ShieldCheck size={14} className="text-[#3e7969]" /> Review-first workflow
            </div>
          </div>

          {!sessionId ? (
            <section className="animate-enter delay-1 grid gap-5 xl:grid-cols-[minmax(0,1.48fr)_minmax(270px,.72fr)]">
              <div className="overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#fbfaf5] shadow-[0_12px_34px_rgba(39,47,47,.045)]">
                <div className="flex items-center justify-between border-b border-[#e3ded2] px-5 py-4 sm:px-7">
                  <div className="flex items-center gap-3"><span className="flex h-8 w-8 items-center justify-center rounded-md bg-[#dce9e5] text-[#2f6c63]"><FileUp size={16} /></span><div><div className="text-[12px] font-bold">Start a temporary session</div><div className="mt-0.5 font-mono text-[9px] text-[#818887]">SOURCE FILE · JSON</div></div></div>
                  <span className="font-mono text-[9px] tracking-[.1em] text-[#9a9b91]">01 / IMPORT</span>
                </div>
                <div className="p-5 sm:p-7">
                  <input ref={fileInput} type="file" accept=".json,.txt,.json.txt,application/json,text/plain" className="sr-only" onChange={(event) => acceptFile(event.target.files?.[0])} data-testid="input-data-file" />
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    onDragOver={(event) => { event.preventDefault(); setDragActive(true); }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={(event) => { event.preventDefault(); setDragActive(false); acceptFile(event.dataTransfer.files?.[0]); }}
                    className={`group w-full rounded-lg border border-dashed px-5 py-10 text-left transition sm:px-9 ${dragActive ? 'border-[#2f756b] bg-[#e9f0eb]' : 'border-[#bfbcae] bg-[#f6f4ec] hover:border-[#56847c] hover:bg-[#f0f1e9]'}`}
                    data-testid="dropzone-data-file"
                  >
                    <div className="mx-auto flex max-w-[500px] flex-col items-center text-center">
                      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#e2e8e1] text-[#386c62] group-hover:bg-[#d5e3dc]"><UploadCloud size={22} /></div>
                      <div className="text-[14px] font-bold text-[#283b42]">{file ? file.name : 'Drop a dataset here'}</div>
                      <div className="mt-1.5 text-[11px] text-[#7b8583]">{file ? `${prettyBytes(file.size)} · ready to transfer` : 'or choose a file from this workstation'}</div>
                      <span className="mt-5 rounded border border-[#d4d2c6] bg-[#fbfaf5] px-3 py-1.5 font-mono text-[9px] uppercase tracking-[.12em] text-[#586967]">JSON · large files accepted</span>
                    </div>
                  </button>
                  {createSession.isPending && <div className="mt-4 rounded-md border border-[#d7dfd7] bg-[#eff3ed] p-3" role="status" data-testid="status-uploading"><div className="flex items-center justify-between font-mono text-[9px] uppercase tracking-[.1em] text-[#527269]"><span className="flex items-center gap-2"><LoaderCircle size={13} className="animate-spin" /> Transferring binary file</span><span>in progress</span></div><div className="mt-2 h-1 overflow-hidden rounded-full bg-[#d7dfd7]"><div className="upload-indicator h-full w-1/3 rounded-full bg-[#3b786b]" /></div></div>}
                  {createSession.isError && <InlineError text={friendlyError(createSession.error)} onRetry={startUpload} />}
                  {!file && !createSession.isPending && <div className="mt-4 flex items-start gap-2 text-[10px] leading-5 text-[#858b86]"><CircleHelp size={13} className="mt-0.5 shrink-0" /> The file is sent as a binary stream; it is not read into a large browser-side string.</div>}
                  <div className="mt-5 flex flex-col gap-3 border-t border-[#e4dfd3] pt-5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-[10px] text-[#777f7d]"><LockKeyhole size={13} className="text-[#567b6e]" /> Temporary working copy · original schema retained</div>
                    <button onClick={startUpload} disabled={!file || createSession.isPending} className="inline-flex items-center justify-center gap-2 rounded-md bg-[#1f5960] px-4 py-2.5 text-[11px] font-bold text-[#f4f2e7] transition hover:bg-[#17484f] disabled:cursor-not-allowed disabled:opacity-40" data-testid="button-import">
                      {createSession.isPending ? <LoaderCircle size={14} className="animate-spin" /> : <ArrowRight size={14} />} {createSession.isPending ? 'Importing…' : 'Import dataset'}
                    </button>
                  </div>
                </div>
              </div>
              <div className="flex flex-col gap-4">
                <div className="technical-grid relative overflow-hidden rounded-xl bg-[#1b303a] p-6 text-[#e9e8df] sm:p-7">
                  <div className="absolute -right-12 -top-14 h-48 w-48 rounded-full border border-[#d6aa5b]/20" /><div className="absolute -right-4 -top-6 h-32 w-32 rounded-full border border-[#d6aa5b]/15" />
                  <div className="relative">
                    <div className="font-mono text-[9px] uppercase tracking-[.18em] text-[#cfa854]">Control protocol / 03 steps</div>
                    <div className="mt-6 space-y-5">
                      {[
                        ['01', 'Import', 'Open an isolated review session'],
                        ['02', 'Inspect', 'Preview rules and what they remove'],
                        ['03', 'Release', 'Apply only after review, then export'],
                      ].map(([number, title, detail]) => <div key={number} className="flex gap-4"><span className="font-mono text-[10px] text-[#d0a951]">{number}</span><div><div className="text-[12px] font-bold">{title}</div><div className="mt-1 text-[10px] leading-4 text-[#a6b5b3]">{detail}</div></div></div>)}
                    </div>
                    <div className="mt-7 border-t border-white/10 pt-4 font-mono text-[9px] leading-5 text-[#a5b2b0]">PROCESSING NOTE<br /><span className="text-[#d8c08c]">FFT values are never edited. FFT captures are removed together with the flights, tests or readings that cleanup removes.</span></div>
                  </div>
                </div>
                <ActivityPanel events={shownEvents} />
              </div>
            </section>
          ) : sessionQuery.isLoading ? (
            <div className="grid gap-4 xl:grid-cols-[1.4fr_.8fr]">
              <div className="skeleton h-56 rounded-xl" /><div className="skeleton h-56 rounded-xl" /><div className="skeleton h-72 rounded-xl xl:col-span-2" />
            </div>
          ) : sessionQuery.isError || !session ? (
            <div className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf5] p-8 text-center" data-testid="status-session-error">
              <AlertCircle className="mx-auto text-[#a3574d]" size={28} /><h2 className="mt-3 text-[15px] font-bold">Session unavailable</h2>
              <p className="mt-2 text-[11px] text-[#77807e]">{friendlyError(sessionQuery.error)}</p>
              <button onClick={() => void sessionQuery.refetch()} className="mt-5 inline-flex items-center gap-2 rounded bg-[#1f5960] px-4 py-2 text-[11px] font-bold text-white" data-testid="button-retry-session"><RefreshCw size={13} /> Retry session</button>
            </div>
          ) : (
            <>
              <section className="animate-enter delay-1 grid gap-4 xl:grid-cols-[minmax(0,1.34fr)_minmax(330px,.86fr)]">
                <div className="rounded-xl border border-[#d8d2c5] bg-[#fbfaf5] shadow-[0_12px_34px_rgba(39,47,47,.035)]">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2ddd1] px-5 py-4 sm:px-6">
                    <div className="flex items-center gap-3">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#dce9e5] text-[#2f6c63]"><FileJson2 size={17} /></span>
                      <div><div className="max-w-[260px] truncate text-[12px] font-bold" data-testid="text-session-filename">{session.filename}</div><div className="mt-1 flex gap-2 font-mono text-[9px] text-[#828986]"><span>{prettyBytes(session.bytes)}</span><span>·</span><span>Imported {new Date(session.importedAt).toLocaleString()}</span></div></div>
                    </div>
                    <div className={`rounded-full px-2.5 py-1 font-mono text-[9px] uppercase tracking-[.08em] ${session.cleaned ? 'bg-[#e2ece2] text-[#477354]' : 'bg-[#f1ead5] text-[#8c6d2e]'}`} data-testid="status-cleanup">{session.cleaned ? 'Cleaned copy ready' : 'Source snapshot'}</div>
                  </div>
                  <div className="grid grid-cols-2 gap-px bg-[#e5e0d5] sm:grid-cols-4">
                    {countFields.slice(0, 4).map(([key, label]) => <CountCell key={key} label={label} value={counts?.[key] ?? 0} />)}
                  </div>
                  <div className="grid grid-cols-2 gap-px border-t border-[#e5e0d5] bg-[#e5e0d5] sm:grid-cols-4" data-testid="metrics-tests-per-rotor">
                    <CountCell label="Avg flights / test" value={counts?.averageFlightsPerTest ?? 0} decimals={2} />
                    {(counts?.testsPerRotor ?? []).map(({ rotor, tests }) => <CountCell key={rotor} label={`Tests · ${rotor}`} value={tests} />)}
                    {(counts?.flightsPerRotor ?? []).map(({ rotor, flights }) => <CountCell key={`flights-${rotor}`} label={`Flights · ${rotor}`} value={flights} />)}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 sm:px-6">
                    <div className="flex items-center gap-2 text-[10px] text-[#697775]"><Clock3 size={13} className="text-[#a77a31]" /> Session <strong className="font-mono text-[#344b4d]">active until closed</strong></div>
                    <a href={`/data-app/?sessionId=${encodeURIComponent(session.sessionId)}`} className="inline-flex items-center gap-2 text-[10px] font-bold text-[#24646a] hover:text-[#17484f]" data-testid="link-session-analytics">Open session analytics <ArrowRight size={13} /></a>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#e1dbce]">
                  {countFields.slice(4).map(([key, label]) => <CountCell key={key} label={label} value={counts?.[key] ?? 0} compact />)}
                  <div className="col-span-3 flex items-center justify-between bg-[#f8f6ee] px-4 py-3">
                    <div className="flex items-center gap-2 text-[10px] font-semibold text-[#4c625c]"><ShieldCheck size={14} /> FFT values</div>
                    <span className="font-mono text-[9px] uppercase tracking-[.08em] text-[#54806d]">Never edited</span>
                  </div>
                </div>
              </section>

              <RotorStatsPanel stats={counts?.rotorStats ?? []} totals={counts?.otherConditionTotals} />

              <section className="mt-5 overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#fbfaf5]">
                <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-6">
                  <div>
                    <div className="text-[12px] font-bold text-[#344649]">
                      Flight distribution
                    </div>
                    <div className="mt-1 text-[12px] text-[#858b85]">
                      Average flights per test across the uploaded dataset
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="rounded-md bg-[#e8ece5] px-4 py-2.5">
                      <div className="font-mono text-[8px] uppercase tracking-[.1em] text-[#718079]">
                        AVG flights / test
                      </div>
                      <div className="mt-1 text-[22px] font-extrabold tracking-[-.04em] text-[#2d4145]">
                        {analytics?.averageFlightsPerTest != null
                          ? analytics.averageFlightsPerTest.toFixed(2)
                          : '—'}
                      </div>
                    </div>

                    <div className="flex flex-col items-stretch gap-2">
                    <button
                      type="button"
                      onClick={() => setShowHistos((current) => !current)}
                      className="inline-flex items-center gap-2 rounded-md bg-[#1f5960] px-4 py-3 text-[10px] font-bold text-white transition hover:bg-[#17484f]"
                      aria-expanded={showHistos}
                      data-testid="button-see-histos"
                    >
                      <Activity size={14} />
                      {showHistos ? 'Hide Histos' : 'See Histos'}
                    </button>
                    {showHistos && (
                      <button
                        type="button"
                        onClick={() => setShowZeros((current) => !current)}
                        className={`inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-[10px] font-bold transition ${
                          showZeros ? 'bg-[#1f5960] text-white hover:bg-[#17484f]' : 'bg-[#e8ece5] text-[#1f5960] hover:bg-[#dde3da]'
                        }`}
                        aria-pressed={showZeros}
                        data-testid="button-show-zeros"
                      >
                        {showZeros ? 'Hide Zeros' : 'Show Zeros'}
                      </button>
                    )}
                    </div>
                  </div>
                </div>

                {showHistos && (
                  <>
                  <div className="grid gap-4 border-t border-[#e5e0d5] bg-[#f7f5ed] p-4 sm:grid-cols-2 xl:grid-cols-3">
                    {analytics?.histograms ? (
                      HISTOGRAMS.map(({ key, title, xLabel }) => (
                        <HistogramCard key={key} title={title} xLabel={xLabel} values={analytics.histograms?.[key] ?? []} showZeros={showZeros} />
                      ))
                    ) : (
                      <p className="text-[10px] text-[#858b85]">
                        {analyticsQuery.isLoading
                          ? 'Loading histogram data…'
                          : 'Histogram data is not calculated yet. Rebuild and restart the backend, then reload this page (a saved session is recounted once in the background).'}
                      </p>
                    )}
                  </div>
                  <FirstLastCharts stats={counts?.rotorStats ?? []} totals={counts?.otherConditionTotals} />
                  </>
                )}
              </section>
              <section className="animate-enter delay-2 mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(340px,.85fr)]">
                <div className="overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#fbfaf5]">
                  <PanelHeading number="02" icon={<SlidersHorizontal size={15} />} title="Cleanup proposal" tag="Preview before apply" />
                  <div className="divide-y divide-[#e7e2d7] px-5 sm:px-6">

              {cleanupChoices.map((choice) => {
                if (choice.key === 'mergeByDays') {
                  return (
                    <MergeDaysRow
                      key={choice.key}
                      title={choice.title}
                      checked={options.mergeByDays}
                      days={options.mergeGapDays}
                      onToggle={(checked) => {
                        setOptions((current) => ({
                          ...current,
                          mergeByDays: checked,
                        }));
                        setPreview(null);
                      }}
                      onPick={(value) => {
                        setOptions((current) => ({
                          ...current,
                          mergeGapDays: value,
                        }));
                        setPreview(null);
                      }}
                    />
                  );
                }

                if (choice.key === 'splitByDays') {
                  return (
                    <SplitDaysRow
                      key={choice.key}
                      title={choice.title}
                      checked={options.splitByDays}
                      days={options.splitGapDays}
                      onToggle={(checked) => {
                        setOptions((current) => ({
                          ...current,
                          splitByDays: checked,
                        }));
                        setPreview(null);
                      }}
                      onPick={(value) => {
                        setOptions((current) => ({
                          ...current,
                          splitGapDays: value,
                        }));
                        setPreview(null);
                      }}
                    />
                  );
                }

                return (
                  <label
                    key={choice.key}
                    className="flex w-full cursor-pointer items-center justify-between gap-4 py-3.5"
                    data-testid={`option-${choice.key}`}
                  >
                    <span className="min-w-0">
                      <span className="block text-[11px] font-semibold text-[#36484b]">
                        {choice.title}
                      </span>
                      <span className="mt-1 block text-[12px] leading-4 text-[#858c88]">
                        {choice.detail}
                      </span>
                    </span>

                    <input
                      type="checkbox"
                      checked={options[choice.key]}
                      onChange={(event) => {
                        setOptions((current) => ({
                          ...current,
                          [choice.key]: event.target.checked,
                        }));
                        setPreview(null);
                      }}
                      className="h-4 w-4 shrink-0 accent-[#28665f]"
                      aria-label={choice.title}
                    />
                  </label>
               );
             })}

                  </div>
                  <div className="flex flex-col gap-3 border-t border-[#e3ded3] bg-[#f7f5ed] px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                    <p className="max-w-[230px] text-[9px] leading-4 text-[#7d8582]">Preview runs documented rules only. No records change until you apply the reviewed plan.</p>
                    <button onClick={runPreview} disabled={previewCleanup.isPending} className="inline-flex items-center justify-center gap-2 rounded-md bg-[#234e52] px-4 py-2.5 text-[10px] font-bold text-[#f7f5ed] hover:bg-[#173f43] disabled:opacity-50" data-testid="button-preview">
                      {previewCleanup.isPending ? <LoaderCircle size={13} className="animate-spin" /> : <Sparkles size={13} />} {previewCleanup.isPending ? 'Calculating preview…' : 'Generate preview'}
                    </button>
                  </div>
                  {previewCleanup.isError && <div className="px-5 pb-4"><InlineError text={friendlyError(previewCleanup.error)} onRetry={runPreview} /></div>}
                  {preview && <div className="border-t border-[#ded8ca] px-5 py-5 sm:px-6" data-testid="panel-cleanup-preview">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div><div className="font-mono text-[12px] uppercase tracking-[.13em] text-[#77817e]">Proposal review</div><div className="mt-1 text-[15px] font-bold">Before <ArrowRight className="mx-1 inline" size={12} /> After</div></div>
                      <div className={`flex items-center gap-1.5 rounded px-2.5 py-1 font-mono text-[12px] ${preview.fftSamplesChanged === 0 ? 'bg-[#e4ede4] text-[#467256]' : 'bg-[#f3ecd9] text-[#936c2d]'}`} title="FFT samples in the original file minus FFT samples after this cleanup"><AudioLines size={12} /> FFT samples removed: {preview.fftSamplesChanged.toLocaleString()}</div>
                    </div>
                    <div className="mt-3 overflow-x-auto rounded-md border border-[#e4dfd3]">
                      <table className="w-full min-w-[480px] text-left text-[12px]"><thead className="bg-[#f0eee6] font-mono uppercase text-[#78817d]"><tr><th className="px-3 py-2">Record type</th><th className="px-3 py-2 text-right">Before</th><th className="px-3 py-2 text-right">After</th><th className="px-3 py-2 text-right">Δ</th></tr></thead><tbody className="divide-y divide-[#ece7db]">{countFields.map(([key, label]) => {
                        const before = preview.before[key]; const after = preview.after[key];
                        return <tr key={key}><td className="px-3 py-2 text-[#52605e]">{label}</td><td className="px-3 py-2 text-right font-mono">{before.toLocaleString()}</td><td className="px-3 py-2 text-right font-mono">{after.toLocaleString()}</td><td className={`px-3 py-2 text-right font-mono ${after < before ? 'text-[#a35b48]' : after > before ? 'text-[#3c7967]' : 'text-[#818885]'}`}>{after - before > 0 ? '+' : ''}{(after - before).toLocaleString()}</td></tr>;
                      })}</tbody></table>
                    </div>
                    <div className="mt-4 grid gap-4 md:grid-cols-2">
                      <div><div className="mb-2 font-mono text-[12px] uppercase tracking-[.12em] text-[#74807d]">Proposed operations</div>{preview.operations.length ? <ul className="space-y-1.5">{preview.operations.map((line, i) => <li key={`${line}-${i}`} className="flex gap-2 text-[13px] leading-4 text-[#53615e]"><Check size={12} className="mt-0.5 shrink-0 text-[#54816c]" />{line}</li>)}</ul> : <p className="text-[13px] text-[#858d88]">No operations proposed for these options.</p>}</div>
                      <div><div className="mb-2 font-mono text-[12px] uppercase tracking-[.12em] text-[#74807d]">Review notes</div>{preview.warnings.length ? <ul className="space-y-1.5">{preview.warnings.map((warning, i) => <li key={`${warning}-${i}`} className="flex gap-2 text-[13px] leading-4 text-[#8d6337]"><AlertCircle size={12} className="mt-0.5 shrink-0" />{warning}</li>)}</ul> : <p className="text-[13px] text-[#54806c]">No warnings returned.</p>}</div>
                    </div>
                    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#e8e2d5] pt-4">
                      <p className="flex items-center gap-2 text-[12px] text-[#66716d]"><ShieldCheck size={14} className="text-[#4f8069]" /> Apply only after review · FFT values are never edited</p>
                      <button onClick={applyProposal} disabled={applyCleanup.isPending || session.cleaned} className="inline-flex items-center justify-center gap-2 rounded-md bg-[#a56d31] px-4 py-2.5 text-[13px] font-bold text-[#fff9ed] hover:bg-[#8f5a26] disabled:cursor-not-allowed disabled:opacity-40" data-testid="button-apply-cleanup">
                        {applyCleanup.isPending ? <LoaderCircle size={13} className="animate-spin" /> : <CheckCircle2 size={13} />} {session.cleaned ? 'Cleanup already applied' : applyCleanup.isPending ? 'Applying…' : 'Apply reviewed changes'}
                      </button>
                    </div>
                    {applyCleanup.isError && <InlineError text={friendlyError(applyCleanup.error)} onRetry={applyProposal} />}
                  </div>}
                </div>

                <div className="flex flex-col gap-5">
                  <div className="overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#fbfaf5]">
                    <PanelHeading number="FFT" icon={<AudioLines size={15} />} title="Sample audit" tag={fft?.preserved ? 'Values not edited' : 'Integrity check'} />
                    {fftQuery.isLoading ? <div className="space-y-3 p-5"><div className="skeleton h-5 w-2/3" /><div className="skeleton h-14" /></div> : fftQuery.isError ? <div className="px-5 py-4"><InlineError text={friendlyError(fftQuery.error)} onRetry={() => void fftQuery.refetch()} /></div> : fft ? <div className="p-5">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="rounded-md bg-[#f1efe7] p-3"><div className="font-mono text-[9px] uppercase tracking-[.1em] text-[#858b85]">Captures</div><div className="mt-1.5 text-[20px] font-extrabold tracking-[-.05em]">{fft.captures.toLocaleString()}</div></div>
                        <div className="rounded-md bg-[#f1efe7] p-3"><div className="font-mono text-[9px] uppercase tracking-[.1em] text-[#858b85]">Samples</div><div className="mt-1.5 text-[20px] font-extrabold tracking-[-.05em]">{fft.samples.toLocaleString()}</div></div>
                      </div>
                      <div className={`mt-3 flex items-center gap-2 rounded-md px-3 py-2.5 text-[10px] font-semibold ${fft.preserved ? 'bg-[#e4eee5] text-[#467057]' : 'bg-[#f5e5df] text-[#9d5144]'}`} data-testid="status-fft-preserved"><ShieldCheck size={14} /> {fft.preserved ? 'FFT values are never edited by cleanup' : 'Not confirmed'}</div>
                      {fft.findings.length > 0 ? <div className="mt-4 space-y-2">{fft.findings.map((finding) => <div key={finding.code} className="flex items-center justify-between gap-2 border-b border-[#ebe6dc] pb-2 last:border-0"><div className="min-w-0"><div className="truncate text-[10px] font-semibold text-[#586561]">{finding.label}</div><div className="mt-0.5 font-mono text-[8px] text-[#92958d]">{finding.code}</div></div><span className={`shrink-0 rounded px-2 py-1 font-mono text-[8px] uppercase ${finding.severity === 'critical' ? 'bg-[#f5e2de] text-[#9d4a41]' : finding.severity === 'warning' ? 'bg-[#f3ecd9] text-[#936c2d]' : 'bg-[#e7ece8] text-[#667c6d]'}`}>{finding.severity} · {finding.count}</span></div>)}</div> : <div className="mt-4 text-[10px] text-[#7b8580]">No findings reported for these samples.</div>}
                    </div> : null}
                  </div>
                  <ActivityPanel events={shownEvents} />
                </div>
              </section>

              <section className="animate-enter delay-3 mt-5 overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#fbfaf5]">
                <PanelHeading number="03" icon={<Activity size={15} />} title="Flight readings" tag={flightsQuery.isLoading ? 'Loading records' : `${(flights?.total ?? 0).toLocaleString()} matching records`} />
                <div className="flex flex-col gap-3 border-b border-[#e5e0d5] bg-[#f7f5ed] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <label className="relative"><Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#828b86]" /><input value={search} onChange={(event) => { setSearch(event.target.value); setFlightPage(1); }} placeholder="Search readings…" className="h-9 w-full rounded border border-[#dad5c9] bg-[#fcfbf6] pl-9 pr-3 text-[13px] outline-none placeholder:text-[#a1a39a] focus:border-[#5e8980] sm:w-[220px]" data-testid="input-flight-search" /></label>
                    <label className="relative"><Filter size={12} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#828b86]" /><input value={tailFilter} onChange={(event) => { setTailFilter(event.target.value); setFlightPage(1); }} placeholder="Tail number" className="h-9 w-full rounded border border-[#dad5c9] bg-[#fcfbf6] pl-9 pr-3 text-[13px] outline-none placeholder:text-[#a1a39a] focus:border-[#5e8980] sm:w-[150px]" data-testid="input-tail-filter" /></label>
                    <label className="relative"><select value={conditionFilter} onChange={(event) => { setConditionFilter(event.target.value); setFlightPage(1); }} className="h-9 w-full appearance-none rounded border border-[#dad5c9] bg-[#fcfbf6] pl-3 pr-8 text-[13px] text-[#56625f] outline-none focus:border-[#5e8980] sm:w-[155px]" data-testid="select-flight-condition"><option value="">All conditions</option>{analytics?.byCondition.map((condition) => <option key={condition.name} value={condition.name}>{condition.name}</option>)}</select><ChevronRight size={12} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rotate-90 text-[#828b86]" /></label>
                  </div>
                  <div className="font-mono text-[12px] text-[#838983]">FLIGHT READING INDEX</div>
                </div>
                {flightsQuery.isLoading ? <div className="space-y-2 p-5"><div className="skeleton h-8" /><div className="skeleton h-8" /><div className="skeleton h-8" /></div> : flightsQuery.isError ? <div className="p-5"><InlineError text={friendlyError(flightsQuery.error)} onRetry={() => void flightsQuery.refetch()} /></div> : flights?.items.length ? <>
                  <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left"><thead className="border-b border-[#e7e2d8] bg-[#f9f7f0] font-mono text-[11px] uppercase tracking-[.12em] text-[#7f8782]"><tr><th className="px-5 py-3">Tail / test</th><th className="px-4 py-3">Flight</th><th className="px-4 py-3">Date range</th><th className="px-4 py-3">Balance readings</th><th className="px-4 py-3">Track records</th><th className="px-4 py-3">Inspect</th></tr></thead>
                    {flights.items.map((flight, index) => {
                      const rowKey = `${flight.tailNumber}-${flight.testNumber}-${flight.flightNumber}-${index}`;
                      const expanded = expandedFlight === rowKey;
                      return <tbody key={rowKey} className="divide-y divide-[#eee9df]">
                        <tr className="hover:bg-[#f8f6ef]" data-testid={`row-flight-${index}`}>
                          <td className="px-5 py-3"><div className="font-mono text-[13px] font-medium text-[#33484a]">{flight.tailNumber || '—'}</div><div className="mt-1 font-mono text-[11px] text-[#92958e]">TEST {flight.testNumber || '—'}</div></td>
                          <td className="px-4 py-3 font-mono text-[13px] text-[#515f5c]">{flight.flightNumber || '—'}</td>
                          <td className="px-4 py-3 text-[12px] text-[#707b76]">{formatDate(flight.started)} <span className="text-[#a3a59a]">→</span> {formatDate(flight.ended)}</td>
                          <td className="px-4 py-3"><div className="font-mono text-[13px] text-[#455b57]">{flight.balanceData.length}</div><div className="mt-1 max-w-[280px] truncate text-[11px] text-[#92978f]">{flight.balanceData.slice(0, 2).map((item) => `${item.part} · ${item.axis}`).join(' / ') || 'No balance data'}</div></td>
                          <td className="px-4 py-3 font-mono text-[13px] text-[#455b57]">{flight.trackData.length}</td>
                          <td className="px-4 py-3"><button onClick={() => setExpandedFlight(expanded ? '' : rowKey)} className="inline-flex items-center gap-1 rounded px-2 py-1 text-[12px] font-semibold text-[#367169] hover:bg-[#e8eee8]" aria-expanded={expanded} data-testid={`button-inspect-flight-${index}`}>{expanded ? 'Hide' : 'Details'} <ChevronRight size={11} className={expanded ? 'rotate-90' : ''} /></button></td>
                        </tr>
                        {expanded && <tr><td colSpan={6} className="bg-[#f5f4ec] px-5 py-4 sm:px-7">
                          <div className="grid gap-4 md:grid-cols-2">
                            <div><div className="mb-2 font-mono text-[11px] uppercase tracking-[.12em] text-[#78827c]">Balance observations</div>{flight.balanceData.length ? <div className="space-y-1.5">{flight.balanceData.map((reading, readingIndex) => <div key={`${reading.part}-${reading.axis}-${readingIndex}`} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#e4e0d4] bg-[#fbfaf5] px-3 py-2 text-[12px]"><span className="font-semibold text-[#4c5c58]">{reading.testCondition} · {reading.part} · {reading.axis}</span><span className="font-mono text-[#5f706b]">Amp {reading.amplitude ?? '—'} / Phase {reading.phase ?? '—'}</span></div>)}</div> : <div className="text-[12px] text-[#8b918a]">No balance observations.</div>}</div>
                            <div><div className="mb-2 font-mono text-[11px] uppercase tracking-[.12em] text-[#78827c]">Track record samples</div>{flight.trackData.length ? <pre className="max-h-48 overflow-auto rounded border border-[#e4e0d4] bg-[#fbfaf5] p-3 font-mono text-[11px] leading-4 text-[#596760]">{JSON.stringify(flight.trackData, null, 2)}</pre> : <div className="text-[12px] text-[#8b918a]">No track records.</div>}</div>
                          </div>
                        </td></tr>}
                      </tbody>;
                    })}
                  </table></div>
                  <div className="flex items-center justify-between border-t border-[#e5e0d5] px-5 py-3 sm:px-6"><span className="font-mono text-[12px] text-[#828983]">PAGE {flights.page} · {flights.total.toLocaleString()} TOTAL</span><div className="flex gap-1"><button onClick={() => setFlightPage((page) => Math.max(1, page - 1))} disabled={flightPage <= 1} className="rounded border border-[#dcd7cb] p-1.5 text-[#65716e] hover:bg-[#f0eee6] disabled:opacity-35" aria-label="Previous page" data-testid="button-flights-previous"><ChevronLeft size={14} /></button><button onClick={() => setFlightPage((page) => page + 1)} disabled={flightPage * (flights.limit || 6) >= flights.total} className="rounded border border-[#dcd7cb] p-1.5 text-[#65716e] hover:bg-[#f0eee6] disabled:opacity-35" aria-label="Next page" data-testid="button-flights-next"><ChevronRight size={14} /></button></div></div>
                </> : <div className="px-6 py-12 text-center" data-testid="empty-flight-results"><div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[#efede4] text-[#71807b]"><Search size={17} /></div><div className="mt-3 text-[14px] font-bold text-[#53625e]">No readings match this view</div><p className="mt-1 text-[12px] text-[#8a918b]">Adjust the search or tail filter to inspect another flight.</p></div>}
              </section>

              <section className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(310px,.72fr)]">
                <div className="overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#fbfaf5]">
                  <PanelHeading number="04" icon={<ArrowDownToLine size={15} />} title="Export cleaned dataset" tag={session.cleaned ? 'Ready to stream' : 'Available after apply'} />
                  <div className="flex flex-col gap-4 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                    <div className="flex items-start gap-3"><div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#e8e6dc] text-[#526d68]"><HardDrive size={17} /></div><div><div className="text-[11px] font-bold text-[#3f514f]">Original schema, cleaned copy</div><p className="mt-1 max-w-[400px] text-[9px] leading-4 text-[#858b85]">The export link streams the server-prepared file directly to your browser. No client-side reconstruction.</p></div></div>
                    {exportQuery.data?.downloadUrl ? <a href={exportQuery.data.downloadUrl} download={exportQuery.data.filename} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-[#1f5960] px-4 py-2.5 text-[10px] font-bold text-white hover:bg-[#17484f]" data-testid="link-download-export"><ArrowDownToLine size={14} /> Download {exportQuery.data.filename}</a> : <button onClick={beginExport} disabled={!session.cleaned || exportQuery.isFetching} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-[#1f5960] px-4 py-2.5 text-[10px] font-bold text-white hover:bg-[#17484f] disabled:cursor-not-allowed disabled:opacity-40" data-testid="button-prepare-export">{exportQuery.isFetching ? <LoaderCircle size={13} className="animate-spin" /> : <ArrowDownToLine size={14} />}{exportQuery.isFetching ? 'Preparing link…' : session.cleaned ? 'Prepare download' : 'Apply cleanup first'}</button>}
                  </div>
                  {exportQuery.isError && <div className="px-5 pb-4"><InlineError text={friendlyError(exportQuery.error)} onRetry={beginExport} /></div>}
                  {exportQuery.data && <div className="flex flex-wrap items-center gap-2 border-t border-[#e7e2d7] bg-[#f7f5ed] px-5 py-2.5 font-mono text-[9px] text-[#71807b]" data-testid="status-export-ready"><CheckCircle2 size={12} className="text-[#4d8068]" /> {exportQuery.data.filename} · {prettyBytes(exportQuery.data.bytes)} · browser download</div>}
                </div>
                <ActivityPanel events={shownEvents} />
              </section>
              <div className="mt-5 flex items-center justify-center gap-2 font-mono text-[8px] uppercase tracking-[.1em] text-[#9a9b90]"><History size={12} /> Source snapshot retained until the session is closed</div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

function HistogramCard({
  title,
  xLabel,
  values,
  showZeros,
}: {
  title: string;
  xLabel: string;
  values: number[];
  showZeros: boolean;
}) {
  const max = values.length ? Math.max(...values) : 0;
  const counts = new Array<number>(max + 1).fill(0);
  for (const value of values) counts[value] += 1;
  // The 0 bin (tests without such a flight) is hidden unless "Show Zeros" is on.
  // Max in the header always includes every test.
  const bins = counts
    .map((frequency, flightCount) => ({ flightCount, frequency }))
    .filter((bin) => showZeros || bin.flightCount > 0);
  const maxFrequency = Math.max(1, ...bins.map((bin) => bin.frequency));
  // Keep labels readable when there are many bins.
  const labelStep = bins.length > 24 ? Math.ceil(bins.length / 12) : 1;

  return (
    <div className="min-w-0 rounded-lg border border-[#e0dbcf] bg-[#fbfaf5] p-4" data-testid={`histogram-${title}`}>
      <div className="text-[12px] font-bold text-[#344649]">{title}</div>
      <div className="mt-1 font-mono text-[12px] text-[#858b85]">
        {values.length.toLocaleString()} tests · max {max}
        {!showZeros && counts[0] > 0 && ` · ${counts[0].toLocaleString()} with 0 hidden`}
      </div>

      {values.length === 0 ? (
        <div className="py-8 text-center text-[9px] text-[#858b85]">No data available</div>
      ) : bins.length === 0 ? (
        <div className="py-8 text-center text-[11px] text-[#858b85]">All tests are 0. Click Show Zeros to see them.</div>
      ) : (
        <>
          <div className="mt-5 flex h-32 items-end gap-px border-b border-l border-[#dcd7ca] px-1">
            {bins.map(({ frequency, flightCount }) => (
              <div
                key={flightCount}
                className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1"
                title={`${flightCount} flights: ${frequency} test(s)`}
              >
                {frequency > 0 && bins.length <= 24 && (
                  <span className="font-mono text-[7px] text-[#687773]">{frequency}</span>
                )}
                <div
                  className="w-full max-w-8 rounded-t-sm bg-[#528477]"
                  style={{ height: frequency > 0 ? `${Math.max(3, (frequency / maxFrequency) * 96)}px` : '0px' }}
                />
              </div>
            ))}
          </div>

          <div className="mt-1.5 flex gap-px px-1">
            {bins.map(({ flightCount }) => (
              <div key={flightCount} className="min-w-0 flex-1 text-center font-mono text-[7px] text-[#858b85]">
                {flightCount % labelStep === 0 ? flightCount : ''}
              </div>
            ))}
          </div>

          <div className="mt-3 text-[11px] text-[#858b85]">X: {xLabel} · Y: number of tests</div>
        </>
      )}
    </div>
  );
}

type RotorStats = NonNullable<DataSession['counts']['rotorStats']>[number];

// First vs last other-condition flight charts (one per rotor and measurement):
// bars = mean, whiskers = ±1 SD, n under each bar, red line = current Qa limit.
const FIRST_COLOR = '#c27a2c';
const LAST_COLOR = '#2a6fb8';
const LIMIT_COLOR = '#c0392b';

function niceStep(range: number, ticks: number) {
  const raw = range / ticks;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power;
}

function FirstLastCharts({ stats, totals }: { stats: RotorStats[]; totals?: OtherConditionTotals }) {
  const rotors = stats.filter((rotor) => (rotor.otherFirstLast ?? []).length > 0);
  const [selected, setSelected] = useState<string | null>(null);
  const [showLimit, setShowLimit] = useState(true);
  const rotor = rotors.find((item) => item.rotor === selected) ?? rotors[0];
  const measurements = rotor ? [...new Set(rotor.otherFirstLast.map((row) => row.measurement))] : [];

  return (
    <div className="border-t border-[#e5e0d5] bg-[#f7f5ed] p-4" data-testid="first-last-charts">
      <div className="rounded-lg border border-[#e0dbcf] bg-[#fbfaf5] p-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <div className="text-[11px] font-bold text-[#344649]">8 · Other conditions · first vs last flight</div>
            <div className="mt-1 text-[12px] leading-re laxed text-[#858b85]">
              Tests with at least 2 flights that have data in a condition other than Bodenlauf/Ground/Parallel.
              For each condition (including the Bodenlauf/Ground values of those flights), bars show the mean
              of the first and the last such flight, whiskers ±1 SD, the number under a bar is n (tests), and
              the red line is the current Qa limit.
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="rounded-md bg-[#e8ece5] px-4 py-2.5">
              <div className="font-mono text-[12px] uppercase tracking-[.1em] text-[#718079]">Tests ≥ 2 other-condition flights</div>
              <div className="mt-1 text-[20px] font-extrabold tracking-[-.04em] text-[#2d4145]">
                {totals ? totals.testsWithTwoOtherConditionFlights.toLocaleString() : '—'}
              </div>
            </div>
            <div className="rounded-md bg-[#e8ece5] px-4 py-2.5">
              <div className="font-mono text-[12px] uppercase tracking-[.1em] text-[#718079]">Other-condition flights in those tests</div>
              <div className="mt-1 text-[20px] font-extrabold tracking-[-.04em] text-[#2d4145]">
                {totals ? totals.otherConditionFlightsInThoseTests.toLocaleString() : '—'}
              </div>
            </div>
          </div>
        </div>

        {!rotor ? (
          <p className="mt-4 text-[10px] text-[#858b85]">
            No rotor has a test with at least 2 other-condition flights (or the backend has not calculated it yet).
          </p>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {rotors.map((item) => (
                <button
                  key={item.rotor}
                  type="button"
                  onClick={() => setSelected(item.rotor)}
                  className={`rounded-md px-3 py-1.5 text-[10px] font-bold transition ${
                    item.rotor === rotor.rotor ? 'bg-[#1f5960] text-white' : 'bg-[#e8ece5] text-[#344649] hover:bg-[#dde3da]'
                  }`}
                  aria-pressed={item.rotor === rotor.rotor}
                >
                  {item.rotor}
                </button>
              ))}
              <span className="ml-1 text-[12px] text-[#858b85]">
                {rotor.testsWithTwoOtherConditionFlights.toLocaleString()} tests with ≥ 2 {rotor.rotor} other-condition flights
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-3 text-[9px] text-[#4c5a56]">
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: FIRST_COLOR }} />First flight (test start)</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: LAST_COLOR }} />Last flight (test end)</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: LIMIT_COLOR }} />Qa limit</span>
                <button 
                  type="button"
                  onClick={() => setShowLimit((current) => !current)}
                  className={`rounded-md px-3 py-1.5 text-[12px] font-bold transition ${
                    showLimit ? 'bg-[#1f5960] text-white hover:bg-[#17484f]' : 'bg-[#e8ece5] text-[#1f5960] hover:bg-[#dde3da]'
                  }`}
                  aria-pressed={showLimit}
                >
                  {showLimit ? 'Hide limit' : 'Show limit'}
                </button>
              </div>
            </div>

            <div className="mt-4 grid gap-4 xl:grid-cols-2">
              {measurements.map((measurement) => (
                <FirstLastChart
                  key={`${rotor.rotor}-${measurement}`}
                  title={`${rotor.rotor} · ${measurement}`}
                  rows={rotor.otherFirstLast.filter((row) => row.measurement === measurement)}
                  showLimit={showLimit}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function FirstLastChart({ title, rows, showLimit }: { title: string; rows: RotorStats['otherFirstLast']; showLimit: boolean }) {
  const width = 640;
  const height = 300;
  const margin = { top: 14, right: 10, bottom: 52, left: 46 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const top = (stat: { mean: number | null; sd: number | null }) => (stat.mean ?? 0) + (stat.sd ?? 0);
  const rawMax = Math.max(0.0001, ...rows.flatMap((row) => [top(row.first), top(row.last), showLimit ?(row.limit ?? 0) : 0]));
  const step = niceStep(rawMax, 5);
  const yMax = Math.ceil((rawMax * 1.05) / step) * step;
  const ticks = Array.from({ length: Math.round(yMax / step) + 1 }, (_, index) => index * step);
  const y = (value: number) => margin.top + plotH - (Math.max(0, value) / yMax) * plotH;
  const groupW = plotW / Math.max(1, rows.length);
  const barW = Math.min(44, groupW * 0.32);
  const tickDigits = step < 0.1 ? 2 : step < 1 ? 1 : 0;

  // Bar with a 4px rounded top, square at the baseline.
  const barPath = (x: number, value: number) => {
    const y0 = y(0);
    const y1 = y(value);
    const r = Math.max(0, Math.min(4, barW / 2, y0 - y1));
    return `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + barW - r} Q${x + barW},${y1} ${x + barW},${y1 + r} V${y0} Z`;
  };

  return (
    <div className="min-w-0 rounded-lg border border-[#e0dbcf] bg-white p-3">
      <div className="text-[10px] font-bold text-[#344649]">{title}</div>
      <svg viewBox={`0 0 ${width} ${height}`} className="mt-2 block h-auto w-full" role="img" aria-label={`${title}: mean ± SD of first and last flight per condition`}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={margin.left} x2={width - margin.right} y1={y(tick)} y2={y(tick)} stroke="#ece8de" strokeWidth={1} />
            <text x={margin.left - 6} y={y(tick)} dy="0.32em" textAnchor="end" fontSize={10} fill="#858b85" fontFamily="ui-monospace, monospace">
              {tick.toFixed(tickDigits)}
            </text>
          </g>
        ))}
        <line x1={margin.left} x2={width - margin.right} y1={y(0)} y2={y(0)} stroke="#b9b3a5" strokeWidth={1} />

        {rows.map((row, index) => {
          const center = margin.left + groupW * index + groupW / 2;
          const bars = [
            { stat: row.first, x: center - barW - 1, color: FIRST_COLOR, label: 'First flight' },
            { stat: row.last, x: center + 1, color: LAST_COLOR, label: 'Last flight' },
          ];
          return (
            <g key={row.condition}>
              {bars.map(({ stat, x, color, label }) => (
                <g key={label}>
                  <title>{`${row.condition} · ${label}: mean ${formatStat(stat.mean)}, SD ${formatStat(stat.sd)}, n ${stat.n}`}</title>
                  {/* Full-height transparent hit target for the tooltip. */}
                  <rect x={x} y={margin.top} width={barW} height={plotH} fill="transparent" />
                  {stat.mean != null && <path d={barPath(x, stat.mean)} fill={color} />}
                  {stat.mean != null && stat.sd != null && (
                    <g stroke="#2d3b3e" strokeWidth={1.25}>
                      <line x1={x + barW / 2} x2={x + barW / 2} y1={y(stat.mean - stat.sd)} y2={y(stat.mean + stat.sd)} />
                      <line x1={x + barW / 2 - 5} x2={x + barW / 2 + 5} y1={y(stat.mean + stat.sd)} y2={y(stat.mean + stat.sd)} />
                      <line x1={x + barW / 2 - 5} x2={x + barW / 2 + 5} y1={y(stat.mean - stat.sd)} y2={y(stat.mean - stat.sd)} />
                    </g>
                  )}
                  <text x={x + barW / 2} y={y(0) + 13} textAnchor="middle" fontSize={9} fill="#858b85" fontFamily="ui-monospace, monospace">
                    {stat.n}
                  </text>
                </g>
              ))}
              {showLimit && row.limit != null && (
                <line
                  x1={center - groupW * 0.42}
                  x2={center + groupW * 0.42}
                  y1={y(row.limit)}
                  y2={y(row.limit)}
                  stroke={LIMIT_COLOR}
                  strokeWidth={2}
                >
                  <title>{`${row.condition} · Qa limit ${row.limit}`}</title>
                </line>
              )}
              <text x={center} y={y(0) + 32} textAnchor="middle" fontSize={11} fill="#344649">
                {row.condition}
              </text>
            </g>
          );
        })}
      </svg>
      <details className="mt-1 text-[12px] text-[#4c5a56]">
        <summary className="cursor-pointer text-[#858b85]">Show values</summary>
        <table className="mt-2 w-full border-collapse font-mono text-[12px]">
          <thead>
            <tr className="text-left text-[#858b85]">
              <th className="py-1 pr-2 font-normal">Condition</th>
              <th className="py-1 pr-2 font-normal">First mean ± SD (n)</th>
              <th className="py-1 pr-2 font-normal">Last mean ± SD (n)</th>
              <th className="py-1 font-normal">Limit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.condition} className="border-t border-[#ece8de]">
                <td className="py-1 pr-2 font-sans">{row.condition}</td>
                <td className="py-1 pr-2">{formatStat(row.first.mean)} ± {formatStat(row.first.sd)} ({row.first.n})</td>
                <td className="py-1 pr-2">{formatStat(row.last.mean)} ± {formatStat(row.last.sd)} ({row.last.n})</td>
                <td className="py-1">{row.limit ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

type OtherConditionTotals = NonNullable<DataSession['counts']['otherConditionTotals']>;
type RotorStatKey = keyof Pick<RotorStats,
  'avgFlightsPerTest' | 'groundOnlyTests' | 'groundOnlyFlights' | 'avgGroundOnlyFlightsPerTest' |
  'otherConditionTests' | 'otherConditionFlights' | 'avgOtherConditionFlightsPerTest' |
  'lastFlightWithinLimitsTests' | 'anyFlightWithinLimitsTests' | 'testsWithTwoGroundOnlyFlights' |
  'testsWithTwoOtherConditionFlights'>;
type TotalStatKey = keyof OtherConditionTotals;
type RotorStatOption = {
  id: RotorStatKey | TotalStatKey | 'groundFirstLast' | 'otherFirstLast';
  // rotor: one tile per rotor · total: one tile for all rotors · table: first vs last table
  kind: 'rotor' | 'total' | 'table';
  label: string;
  description: string;
  // For averages: numerator field, denominator field, and their unit words.
  ratio?: [RotorStatKey | 'flights' | 'tests', RotorStatKey | 'flights' | 'tests', string, string];
  needsLimits?: boolean;
};

const ROTOR_STAT_MENUS: Array<{ title: string; options: RotorStatOption[] }> = [
  {
    title: 'Overview',
    options: [
      { id: 'avgFlightsPerTest', kind: 'rotor', label: 'AVG flights per test', description: 'Flights with balance or track data for the rotor divided by tests with balance or track data for the rotor.', ratio: ['flights', 'tests', 'flights', 'tests'] },
    ],
  },
  {
    title: 'Bodenlauf / Ground',
    options: [
      { id: 'groundOnlyTests', kind: 'rotor', label: 'Tests with Bodenlauf/Ground-only flights', description: 'Tests with at least one flight whose track and balance data for the rotor is Bodenlauf/Ground only (Parallel counts as Bodenlauf/Ground).' },
      { id: 'groundOnlyFlights', kind: 'rotor', label: 'Bodenlauf/Ground-only flights', description: 'Flights whose track and balance data for the rotor is Bodenlauf/Ground only (Parallel counts as Bodenlauf/Ground).' },
      { id: 'avgGroundOnlyFlightsPerTest', kind: 'rotor', label: 'AVG Bodenlauf/Ground-only flights per test', description: 'Bodenlauf/Ground-only flights divided by tests with Bodenlauf/Ground-only flights.', ratio: ['groundOnlyFlights', 'groundOnlyTests', 'flights', 'tests'] },
    ],
  },
  {
    title: 'Other conditions',
    options: [
      { id: 'otherConditionTests', kind: 'rotor', label: 'Tests with other conditions', description: 'Tests with at least one flight that has a condition other than Bodenlauf/Ground/Parallel (track or balance) for the rotor.' },
      { id: 'otherConditionFlights', kind: 'rotor', label: 'Flights with other conditions', description: 'Flights with at least one condition other than Bodenlauf/Ground/Parallel (track or balance) for the rotor.' },
      { id: 'avgOtherConditionFlightsPerTest', kind: 'rotor', label: 'AVG other-condition flights per test', description: 'Flights with other conditions divided by tests with other conditions.', ratio: ['otherConditionFlights', 'otherConditionTests', 'flights', 'tests'] },
    ],
  },
  {
    title: 'Limits',
    options: [
      { id: 'lastFlightWithinLimitsTests', kind: 'rotor', label: 'Tests: last flight within limits', description: 'Tests where the last flight with data for the rotor has every test condition and all its track and balance values are within the Qa limits.', needsLimits: true },
      { id: 'anyFlightWithinLimitsTests', kind: 'rotor', label: 'Tests: any flight within limits', description: 'Tests where at least one flight has every test condition for the rotor and all its track and balance values are within the Qa limits.', needsLimits: true },
    ],
  },
  {
    title: 'Ground first vs last',
    options: [
      { id: 'testsWithTwoGroundOnlyFlights', kind: 'rotor', label: 'Tests with ≥ 2 Bodenlauf/Ground-only flights', description: 'Tests with at least two Bodenlauf/Ground-only flights for the rotor.' },
      { id: 'groundFirstLast', kind: 'table', label: 'AVG & SD: first vs last Bodenlauf/Ground-only flight', description: 'Mean and standard deviation of the Bodenlauf/Ground balance amplitudes and track split (absolute values) of the first and last Bodenlauf/Ground-only flight in each test with at least two such flights.' },
    ],
  },
  {
    title: 'Other first vs last',
    options: [
      { id: 'otherFirstLast', kind: 'table', label: 'AVG & SD per condition: first vs last other-condition flight', description: 'For each rotor and each condition (Bodenlauf/Ground values of those flights first, then every other condition): mean and standard deviation of the balance amplitudes and track split (absolute values) of the first and last flight with at least one other condition for the rotor, in tests with at least two such flights. Tests (n) is how many tests had that value.' },
      { id: 'testsWithTwoOtherConditionFlights', kind: 'rotor', label: 'Tests with ≥ 2 other-condition flights (per rotor)', description: 'Per rotor: tests with at least two flights that have a condition other than Bodenlauf/Ground/Parallel for that rotor. These are the tests used in the first vs last table.' },
      { id: 'testsWithTwoOtherConditionFlights', kind: 'total', label: 'Tests with ≥ 2 other-condition flights (all rotors)', description: 'All rotors together: tests with at least two flights that have balance or track data in a condition other than Bodenlauf/Ground/Parallel.' },
      { id: 'otherConditionFlightsInThoseTests', kind: 'total', label: 'Other-condition flights in those tests (all rotors)', description: 'All rotors together: flights with at least one condition other than Bodenlauf/Ground/Parallel, inside the tests with at least two such flights.' },
    ],
  },
];

const optionValue = (option: RotorStatOption) => `${option.kind}:${option.id}`;
const ALL_OPTIONS = ROTOR_STAT_MENUS.flatMap((menu) => menu.options);

function RotorStatsPanel({ stats, totals }: { stats: RotorStats[]; totals?: OtherConditionTotals }) {
  const [selected, setSelected] = useState(optionValue(ALL_OPTIONS[0]));
  const option = ALL_OPTIONS.find((item) => optionValue(item) === selected) ?? ALL_OPTIONS[0];
  return (
    <section className="mt-5 overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#fbfaf5]" data-testid="panel-rotor-stats">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e5e0d5] px-5 py-4 sm:px-6">
        <div>
          <div className="text-[12px] font-bold text-[#344649]">Rotor statistics</div>
          <div className="mt-1 text-[9px] text-[#858b85]">Pick a statistic from the menu bar · Parallel counts as Bodenlauf/Ground</div>
        </div>
        <Menubar className="h-auto flex-wrap border-[#d8d2c5] bg-[#f4f1e8] p-1" data-testid="menubar-rotor-stats">
          {ROTOR_STAT_MENUS.map((menu) => {
            const active = menu.options.some((item) => optionValue(item) === selected);
            return (
              <MenubarMenu key={menu.title}>
                <MenubarTrigger
                  className={`cursor-pointer px-2.5 py-1.5 text-[10px] font-bold ${active ? 'bg-[#1f5960] text-white focus:bg-[#1f5960] focus:text-white data-[state=open]:bg-[#1f5960] data-[state=open]:text-white' : 'text-[#344649]'}`}
                  data-testid={`menu-rotor-${menu.title.toLowerCase().replace(/[^a-z]+/g, '-')}`}
                >
                  {menu.title}
                </MenubarTrigger>
                <MenubarContent className="min-w-[260px]">
                  <MenubarRadioGroup value={selected} onValueChange={setSelected}>
                    {menu.options.map((item) => (
                      <MenubarRadioItem key={optionValue(item)} value={optionValue(item)} className="cursor-pointer text-[11px]" data-testid={`option-rotor-${item.kind}-${item.id}`}>
                        {item.label}
                      </MenubarRadioItem>
                    ))}
                  </MenubarRadioGroup>
                </MenubarContent>
              </MenubarMenu>
            );
          })}
        </Menubar>
      </div>
      <div className="px-5 py-4 sm:px-6">
        <div className="text-[11px] font-bold text-[#2d4145]" data-testid="text-rotor-stat-title">{option.label}</div>
        <div className="mt-1 max-w-3xl text-[12px] leading-relaxed text-[#77807e]">{option.description}</div>
      </div>
      {(option.kind === 'total' ? totals == null || totals[option.id as TotalStatKey] == null : stats.length > 0 && stats.some((rotor) => (rotor as unknown as Record<string, unknown>)[option.id] == null)) ? (
        // The server sent counts from an older version that does not have this statistic yet.
        <div className="border-t border-[#e5e0d5] px-5 py-8 text-center text-[10px] text-[#8c6d2e] sm:px-6" data-testid="text-rotor-stat-missing">
          This statistic is not calculated yet. Rebuild and restart the backend, then reload this page
          (a saved session is recounted once in the background after the restart).
        </div>
      ) : option.kind === 'total' ? (
        <div className="grid grid-cols-2 gap-px border-t border-[#e5e0d5] bg-[#e5e0d5] sm:grid-cols-4">
          <div className="bg-[#f9f7f0] px-4 py-4 sm:px-5" data-testid={`total-stat-${option.id}`}>
            <div className="font-mono text-[8px] uppercase tracking-[.09em] text-[#858b83]">All rotors</div>
            <div className="mt-1.5 text-[20px] font-extrabold tracking-[-.05em] text-[#2d4145]">
              {totals ? totals[option.id as TotalStatKey].toLocaleString() : '—'}
            </div>
          </div>
        </div>
      ) : stats.length === 0 ? (
        <div className="border-t border-[#e5e0d5] px-5 py-8 text-center text-[10px] text-[#858b85] sm:px-6">No rotor with balance or track data in this dataset.</div>
      ) : option.kind === 'table' ? (
        <FirstLastTable stats={stats} other={option.id === 'otherFirstLast'} />
      ) : (
        <div className="grid grid-cols-2 gap-px border-t border-[#e5e0d5] bg-[#e5e0d5] sm:grid-cols-4">
          {stats.map((rotor) => {
            const value = rotor[option.id as RotorStatKey];
            const unknownLimits = option.needsLimits && !rotor.limitsKnown;
            return (
              <div key={rotor.rotor} className="bg-[#f9f7f0] px-4 py-4 sm:px-5" data-testid={`rotor-stat-${rotor.rotor}`}>
                <div className="font-mono text-[8px] uppercase tracking-[.09em] text-[#858b83]">{rotor.rotor}</div>
                <div className="mt-1.5 text-[20px] font-extrabold tracking-[-.05em] text-[#2d4145]">
                  {unknownLimits ? '—' : option.ratio ? value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : value.toLocaleString()}
                </div>
                {option.ratio && (
                  <div className="mt-1 font-mono text-[8px] text-[#858b83]">
                    {rotor[option.ratio[0]].toLocaleString()} {option.ratio[2]} / {rotor[option.ratio[1]].toLocaleString()} {option.ratio[3]}
                  </div>
                )}
                {option.needsLimits && (
                  <div className="mt-1 font-mono text-[8px] text-[#858b83]">{unknownLimits ? 'No limits defined for this rotor' : `of ${rotor.tests.toLocaleString()} tests`}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function FirstLastTable({ stats, other }: { stats: RotorStats[]; other: boolean }) {
  const columns = other ? 8 : 7;
  return (
    <div className="overflow-x-auto border-t border-[#e5e0d5]">
      <table className="w-full min-w-[620px] text-left text-[10px]">
        <thead className="bg-[#f4f1e8] font-mono text-[8px] uppercase tracking-[.09em] text-[#858b83]">
          <tr>
            <th className="px-5 py-2.5 sm:px-6">Rotor</th>
            {other && <th className="px-3 py-2.5">Condition</th>}
            <th className="px-3 py-2.5">Measurement</th>
            <th className="px-3 py-2.5 text-right">First · AVG</th>
            <th className="px-3 py-2.5 text-right">First · SD</th>
            <th className="px-3 py-2.5 text-right">Last · AVG</th>
            <th className="px-3 py-2.5 text-right">Last · SD</th>
            <th className="px-5 py-2.5 text-right sm:px-6">Tests (n)</th>
          </tr>
        </thead>
        <tbody>
          {stats.flatMap((rotor) => {
            const rows: Array<{ condition?: string; measurement: string; first: { n: number; mean: number | null; sd: number | null }; last: { n: number; mean: number | null; sd: number | null } }> =
              (other ? rotor.otherFirstLast : rotor.groundFirstLast) ?? [];
            const qualifyingTests = (other ? rotor.testsWithTwoOtherConditionFlights : rotor.testsWithTwoGroundOnlyFlights) ?? 0;
            if (rows.length === 0) {
              return [
                <tr key={rotor.rotor} className="border-t border-[#ece8de]">
                  <td className="px-5 py-2.5 font-bold text-[#2d4145] sm:px-6">{rotor.rotor}</td>
                  <td colSpan={columns - 1} className="px-3 py-2.5 text-[#858b85]">
                    {other ? 'No test with at least 2 other-condition flights' : 'No test with at least 2 Bodenlauf/Ground-only flights'}
                  </td>
                </tr>,
              ];
            }
            return rows.map((row, index) => {
              const newCondition = other && (index === 0 || rows[index - 1].condition !== row.condition);
              return (
                <tr key={`${rotor.rotor}-${row.condition ?? ''}-${row.measurement}`} className={`border-t ${index === 0 ? 'border-[#d8d2c5]' : 'border-[#ece8de]'}`}>
                  <td className="px-5 py-2.5 align-top text-[#2d4145] sm:px-6">
                    {index === 0 && <><div className="font-bold">{rotor.rotor}</div><div className="mt-0.5 font-mono text-[8px] text-[#858b83]">{qualifyingTests.toLocaleString()} tests</div></>}
                  </td>
                  {other && <td className="px-3 py-2.5 font-semibold text-[#344649]">{newCondition ? row.condition : ''}</td>}
                  <td className="px-3 py-2.5 text-[#344649]">{row.measurement}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{formatStat(row.first.mean)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{formatStat(row.first.sd)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{formatStat(row.last.mean)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{formatStat(row.last.sd)}</td>
                  <td className="px-5 py-2.5 text-right font-mono sm:px-6">{row.first.n === row.last.n ? row.first.n : `${row.first.n} / ${row.last.n}`}</td>
                </tr>
              );
            });
          })}
        </tbody>
      </table>
    </div>
  );
}

function formatStat(value: number | null) {
  return value == null ? '—' : value.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

function CountCell({ label, value, compact = false, decimals }: { label: string; value: number; compact?: boolean; decimals?: number }) {
  return <div className={`bg-[#f9f7f0] ${compact ? 'px-3 py-4' : 'px-4 py-4 sm:px-5'}`} data-testid={`metric-${label.toLowerCase().replaceAll(' ', '-')}`}>
    <div className="font-mono text-[8px] uppercase tracking-[.09em] text-[#858b83]">{label}</div>
    <div className={`mt-1.5 font-extrabold tracking-[-.05em] text-[#2d4145] ${compact ? 'text-[17px]' : 'text-[20px]'}`}>{decimals != null ? value.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : value.toLocaleString()}</div>
  </div>;
}

function PanelHeading({ number, icon, title, tag }: { number: string; icon: ReactNode; title: string; tag?: string }) {
  return <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e3ded3] px-5 py-4 sm:px-6">
    <div className="flex items-center gap-3"><span className="flex h-8 w-8 items-center justify-center rounded-md bg-[#e8ece5] text-[#44746a]">{icon}</span><div><div className="text-[15px] font-bold text-[#344649]">{title}</div><div className="mt-0.5 font-mono text-[13px] uppercase tracking-[.12em] text-[#91958c]">Section {number}</div></div></div>
    {tag && <span className="rounded bg-[#f0eee6] px-2 py-1 font-mono text-[13px] uppercase tracking-[.08em] text-[#79827c]">{tag}</span>}
  </div>;
}

function ActivityPanel({ events }: { events: LocalEvent[] }) {
  return <div className="overflow-hidden rounded-xl border border-[#d8d2c5] bg-[#fbfaf5]">
    <PanelHeading number="LOG" icon={<History size={15} />} title="Session activity" tag="Audit trail" />
    <div className="px-5 py-3.5 sm:px-6">
      {events.length ? <div className="space-y-3">{events.map((event, index) => <div key={`${event.label}-${event.time}-${index}`} className="flex items-start gap-2.5" data-testid={`activity-event-${index}`}>
        <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${event.tone === 'warning' ? 'bg-[#b16b4e]' : event.tone === 'success' ? 'bg-[#528068]' : 'bg-[#b28a42]'}`} />
        <div className="min-w-0 flex-1 text-[12px] leading-4 text-[#65716d]">{event.label}</div><time className="shrink-0 font-mono text-[11px] text-[#a0a195]">{event.time}</time>
      </div>)}</div> : <div className="flex items-center gap-2 py-1 text-[13px] text-[#8d928a]" data-testid="empty-activity"><Activity size={13} /> No actions recorded yet.</div>}
    </div>
  </div>;
}

function InlineError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#e5c9be] bg-[#fbefeb] px-3 py-2.5" role="alert" data-testid="status-error">
    <div className="flex min-w-0 items-center gap-2 text-[10px] text-[#914e41]"><AlertCircle size={13} className="shrink-0" /><span className="truncate">{text}</span></div>
    <button onClick={onRetry} className="inline-flex items-center gap-1.5 text-[9px] font-bold text-[#804236] hover:underline" data-testid="button-retry"><RefreshCw size={11} /> Retry</button>
  </div>;
}

function formatDuration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}
function formatDate(value: string | null) {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' });
}

export default App;
