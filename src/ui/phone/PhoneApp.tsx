// The app on a phone: a viewer (see src/viewing.ts). A list of projects, and over it the design that was
// opened, with a bar of what can be done with it: look, measure, scale, export.
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { crashActions, Toast } from '../../App';
import { APP_NAME } from '../../appInfo';
import { tr, trx } from '../../i18n';
import * as platform from '../../platform';
import { clearMeasure, getState, hasUnseen, notify, openProjects, select, showAll, startViewer, stopMeasuring, toggleMeasuring, useEditor, viewFiles } from '../../state/store';
import type { ViewPreset } from '../../viewer/Viewer';
import { AskDialog } from '../AskDialog';
import { backOut } from '../back';
import { ErrorBoundary } from '../ErrorBoundary';
import { ExportPanel } from '../ExportPanel';
import { BackIcon, CloseIcon, DownloadIcon, FitIcon, RulerIcon, ScaleIcon, UnghostIcon, ViewsIcon } from '../icons';
import { initInput } from '../inputMode';
import { MenuItem } from '../Menu';
import { TOUCH_ENTRY } from '../outside';
import { Popover } from '../Popover';
import { TouchEntrySheet } from '../TouchEntry';
import { Viewport, viewerRef } from '../Viewport';
import { ObjectSheet, ScaleFields } from './ObjectSheet';
import { PhoneHome } from './PhoneHome';

/** What is open at the foot of the design, beside the word on what is picked. */
type Panel = 'scale' | 'export' | null;

const VIEWS: { id: ViewPreset; label: string }[] = [
  { id: 'iso', label: '3D' },
  { id: 'top', label: trx('view', 'Top') },
  { id: 'front', label: trx('view', 'Front') },
  { id: 'side', label: trx('view', 'Side') },
];

/** A button of the bar: its symbol with its name under it, as nothing hovers on a phone. */
function BarButton({ label, on, disabled, onClick, children }: { label: string; on?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={on ? 'phone-tool on' : 'phone-tool'} aria-pressed={on} disabled={disabled} onClick={onClick}>
      {children}
      <span>{label}</span>
    </button>
  );
}

export function PhoneApp() {
  const theme = useEditor((s) => s.prefs.theme);
  const home = useEditor((s) => s.browsing);
  const name = useEditor((s) => s.doc.name);
  const epoch = useEditor((s) => s.epoch);
  const empty = useEditor((s) => s.doc.scene.length === 0);
  const picked = useEditor((s) => s.selection.length > 0);
  const measuring = useEditor((s) => s.measuring !== null);
  const unseen = useEditor(hasUnseen);
  const [panel, setPanel] = useState<Panel>(null);
  const [details, setDetails] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  // Another design, or nothing picked: what was unfolded for the last one folds away.
  useEffect(() => {
    setPanel(null);
    setDetails(false);
  }, [epoch]);
  useEffect(() => {
    if (!picked) setDetails(false);
  }, [picked]);

  /** Back, a step at a time: whatever dropped down or asks something, a panel, the measuring, the selection, and then the list. */
  const goBack = (): boolean => {
    if (document.querySelector(`dialog[open], .popover.open, ${TOUCH_ENTRY}`)) return backOut();
    const s = getState();
    if (s.browsing) return false;
    if (panel) setPanel(null);
    else if (s.measuring?.picks.length) clearMeasure();
    else if (s.measuring) stopMeasuring();
    else if (details) setDetails(false);
    else if (s.selection.length) select([]);
    else openProjects();
    return true;
  };
  const back = useRef(goBack);
  useEffect(() => {
    back.current = goBack;
  });

  useEffect(() => {
    if (getState().epoch === 0) openProjects();
    void initInput();
    void startViewer();
    const unread = (reasons: string[]): void => notify(reasons.join(' '), 'error');
    const stopDrops = platform.onFilesDropped((files) => void viewFiles(files), unread);
    const stopOpened = platform.onFilesOpened((paths) => void Promise.all(paths.map((p) => platform.readPath(p))).then(viewFiles).catch((e: unknown) => unread([e instanceof Error ? e.message : String(e)])));
    const stopBack = platform.onBack(() => back.current());
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !document.querySelector(`dialog[open], .popover.open, ${TOUCH_ENTRY}`)) back.current();
    };
    window.addEventListener('keydown', onKey);
    const noMenu = (e: MouseEvent): void => {
      if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
    };
    window.addEventListener('contextmenu', noMenu);
    return () => {
      stopDrops();
      stopOpened();
      stopBack();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('contextmenu', noMenu);
    };
  }, []);
  useEffect(() => platform.setWindowTitle(home ? APP_NAME : `${name} – ${APP_NAME}`), [home, name]);

  const toggle = (which: Exclude<Panel, null>): void => {
    if (measuring) stopMeasuring();
    setPanel(panel === which ? null : which);
  };
  return (
    <div className="phone-app">
      {/* The view stays under the list, out of reach: the design is there again the moment the list goes. */}
      <div className="phone-view" inert={home}>
        <header className="phone-head">
          <button type="button" className="icon-button" title={tr('Projects')} aria-label={tr('Projects')} onClick={openProjects}>
            <BackIcon />
          </button>
          <h1 className="clip grow">{name}</h1>
          <button type="button" className="icon-button" title={tr('Fit to view')} aria-label={tr('Fit to view')} onClick={() => viewerRef.current?.fit()}>
            <FitIcon />
          </button>
        </header>
        <div className="phone-body">
        <main className="stage">
          <ErrorBoundary frame="viewport" {...crashActions}>
            <Viewport />
          </ErrorBoundary>
        </main>
          <div className={panel || (details && picked && !measuring) ? 'phone-foot beside' : 'phone-foot'}>
            {panel ? (
              <section className="phone-sheet panel" aria-label={panel === 'scale' ? tr('Scale') : tr('Export')}>
                <button type="button" className="icon-button phone-sheet-close" title={tr('Close')} aria-label={tr('Close')} onClick={() => setPanel(null)}>
                  <CloseIcon />
                </button>
                {panel === 'scale' ? <ScaleFields node={null} /> : <ExportPanel />}
              </section>
            ) : (
              !measuring && <ObjectSheet open={details} onOpen={setDetails} />
            )}
          </div>
        </div>
        <nav className="phone-bar" aria-label={tr('Tools')}>
          <Popover
            className="phone-tool"
            title={tr('Camera view')}
            side="up"
            button={
              <>
                <ViewsIcon />
                <span>{trx('camera', 'View')}</span>
              </>
            }
          >
            {(close) => (
              <div className="menu" role="menu">
                {VIEWS.map((v) => (
                  <MenuItem key={v.id} label={v.label} run={() => viewerRef.current?.setView(v.id)} close={close} />
                ))}
              </div>
            )}
          </Popover>
          <BarButton
            label={tr('Measure')}
            on={measuring}
            disabled={empty}
            onClick={() => {
              setPanel(null);
              toggleMeasuring();
            }}
          >
            <RulerIcon />
          </BarButton>
          <BarButton label={tr('Show all')} disabled={!unseen} onClick={showAll}>
            <UnghostIcon />
          </BarButton>
          <BarButton label={tr('Scale')} on={panel === 'scale'} disabled={empty} onClick={() => toggle('scale')}>
            <ScaleIcon />
          </BarButton>
          <BarButton label={tr('Export')} on={panel === 'export'} disabled={empty} onClick={() => toggle('export')}>
            <DownloadIcon />
          </BarButton>
        </nav>
      </div>
      {home && <PhoneHome />}
      <TouchEntrySheet />
      <AskDialog />
      <Toast />
    </div>
  );
}
