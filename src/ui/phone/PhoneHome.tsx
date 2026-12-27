// The viewer's first screen: the projects on this phone and on the Google Drive as one list, the way to
// open a file, and the few settings a viewer has.
import { useCallback, useEffect, useState } from 'react';
import { APP_NAME } from '../../appInfo';
import { tr } from '../../i18n';
import { isApp } from '../../platform';
import { linkDriveToView, listPhoneProjects, pickToView, previewOf, removeFromPhone, setPrefs, unlinkDriveFromViewer, useEditor, viewProject } from '../../state/store';
import type { PhoneProject } from '../../state/store';
import { cancelLink, syncNow, useSyncStatus } from '../../sync/sync';
import { About } from '../About';
import { CloudIcon, Logo, MenuIcon, MoreIcon } from '../icons';
import { LanguageBox } from '../Language';
import { MenuItem } from '../Menu';
import { Popover } from '../Popover';
import { UnitsBox } from '../Units';
import { when } from '../when';

function Card({ item, opening, onOpen, onRemove }: { item: PhoneProject; opening: boolean; onOpen: () => void; onRemove: () => void }) {
  const { fetch } = item;
  const [fetched, setFetched] = useState<string | null>(null);
  useEffect(() => {
    if (!fetch) return setFetched(null);
    let gone = false;
    void previewOf(fetch).then((thumb) => !gone && setFetched(thumb));
    return () => void (gone = true);
  }, [fetch]);
  // An older copy's preview stands in until the newer one is here.
  const thumb = fetched ?? item.thumb;
  return (
    <li className="project">
      <button type="button" className="project-open" aria-label={tr('Open {name}', { name: item.name })} onClick={onOpen}>
        <span className="project-thumb">{opening ? <span className="spinner" /> : thumb ? <img src={thumb} alt="" /> : <Logo />}</span>
      </button>
      <div className="project-row">
        <span className="project-name clip">{item.name}</span>
        {item.key ? (
          <Popover className="icon-button" title={tr('Actions')} button={<MoreIcon />} align="right" fixed>
            {(close) => (
              <div className="menu" role="menu">
                <MenuItem label={tr('Remove from this phone…')} danger run={onRemove} close={close} />
              </div>
            )}
          </Popover>
        ) : (
          <span className="phone-cloud" role="img" aria-label={tr('In your Google Drive')}>
            <CloudIcon />
          </span>
        )}
      </div>
      <span className="project-when">{when(item.modified)}</span>
    </li>
  );
}

function DriveRow() {
  const sync = useSyncStatus();
  if (!sync.configured || !isApp()) return null;
  if (!sync.linked) {
    return (
      <div className="phone-drive">
        <span className={sync.error ? 'grow sync-error' : 'grow'}>{sync.error ?? tr('Link your Google Drive to see your projects here.')}</span>
        <button type="button" className="primary" onClick={() => (sync.busy ? cancelLink() : void linkDriveToView())}>
          {sync.busy ? tr('Cancel sign-in') : tr('Link Google Drive')}
        </button>
      </div>
    );
  }
  const state = sync.busy ? tr('Looking…') : sync.offline ? tr('Offline') : (sync.error ?? (sync.lastSync ? tr('Checked {when}', { when: when(sync.lastSync).toLowerCase() }) : tr('Not checked yet')));
  return (
    <div className="phone-drive">
      <span className={sync.error && !sync.busy ? 'clip grow sync-error' : 'clip grow'}>{tr('Google Drive: {state}', { state })}</span>
      <button type="button" className="chip" disabled={sync.busy} onClick={() => void syncNow()}>
        {tr('Refresh')}
      </button>
    </div>
  );
}

function HomeMenu() {
  const theme = useEditor((s) => s.prefs.theme);
  const { linked } = useSyncStatus();
  const [box, setBox] = useState<'about' | 'language' | 'units' | null>(null);
  const shut = (): void => setBox(null);
  return (
    <>
      <Popover className="icon-button" title={tr('Menu')} button={<MenuIcon />} align="right">
        {(close) => (
          <div className="menu" role="menu">
            <MenuItem label={theme === 'dark' ? tr('Switch to light theme') : tr('Switch to dark theme')} run={() => setPrefs({ theme: theme === 'dark' ? 'light' : 'dark' })} close={close} />
            <MenuItem label={tr('Units…')} run={() => setBox('units')} close={close} />
            <MenuItem label={tr('Language…')} run={() => setBox('language')} close={close} />
            {linked && <MenuItem label={tr('Unlink Google Drive…')} run={() => void unlinkDriveFromViewer()} close={close} />}
            <MenuItem label={tr('About {app}…', { app: APP_NAME })} run={() => setBox('about')} close={close} />
          </div>
        )}
      </Popover>
      <About open={box === 'about'} onClose={shut} />
      <LanguageBox open={box === 'language'} onClose={shut} />
      <UnitsBox open={box === 'units'} onClose={shut} />
    </>
  );
}

export function PhoneHome() {
  const ready = useEditor((s) => s.storage !== null);
  const { there } = useSyncStatus();
  const [items, setItems] = useState<PhoneProject[] | null>(null);
  const [query, setQuery] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const refresh = useCallback(() => {
    if (ready) void listPhoneProjects(there).then(setItems);
  }, [ready, there]);
  useEffect(refresh, [refresh]);

  const open = async (item: PhoneProject): Promise<void> => {
    setOpening(item.id);
    await viewProject(item);
    setOpening((now) => (now === item.id ? null : now));
  };
  const needle = query.trim().toLowerCase();
  const shown = items?.filter((i) => i.name.toLowerCase().includes(needle)) ?? [];
  return (
    <div className="phone-home">
      <header className="phone-head">
        <Logo />
        <h1 className="grow">{APP_NAME}</h1>
        <button type="button" className="chip" onClick={() => void pickToView()}>
          {tr('Open file…')}
        </button>
        <HomeMenu />
      </header>
      <DriveRow />
      {items !== null && items.length > 0 && (
        <input className="text-input phone-search" type="search" placeholder={tr('Search')} aria-label={tr('Search projects')} value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {items === null ? (
        <p className="empty">{tr('Loading…')}</p>
      ) : shown.length === 0 ? (
        <p className="empty">{items.length ? tr('No project has that name.') : tr('No projects yet. Open a design or a model file to look at it.')}</p>
      ) : (
        <ul className="projects-grid">
          {shown.map((item) => (
            <Card key={item.id} item={item} opening={opening === item.id} onOpen={() => void open(item)} onRemove={() => void removeFromPhone(item, there.some((f) => f.projectId === item.id)).then((gone) => gone && refresh())} />
          ))}
        </ul>
      )}
    </div>
  );
}
