// The Enara Spark app shell (docs/ux/UX_REDESIGN_PLAN.md, step 2): sidebar, top bar with "jump to"
// search, and the user menu with the switch back to the classic design. Shown only when the design
// switch is 'spark' (services/uiDesign.ts); the pages inside are the same pages the classic design shows.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { nameInitials } from '../../services/initials';
import { Compass, Heart, LayoutTemplate, LogOut, Menu, Search, X } from 'lucide-react';
import { EnaraLogo } from '../brand/EnaraLogo';
import { useSchoolBrand } from '../brand/SchoolLogo';
import { ProductTour, startTour } from '../ProductTour';
import { InterestsDialog, openInterests, useInterestsAvailable } from '../InterestPicker';
import { setUiDesign } from '../../services/uiDesign';
import { matchNav, type NavGroup } from './navGroups';
import './spark.css';
import './sparkSkin.css';

const FONTS_ID = 'spark-fonts';
const FONTS_HREF = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Noto+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@500;600&display=swap';

/** Loads the Spark fonts once, only when the Spark design is shown. */
function useSparkFonts() {
  useEffect(() => {
    if (document.getElementById(FONTS_ID)) return;
    const link = document.createElement('link');
    link.id = FONTS_ID;
    link.rel = 'stylesheet';
    link.href = FONTS_HREF;
    document.head.appendChild(link);
  }, []);
}

/** The shell's own words; English by default, Arabic for the Saudi tools (step 7). */
export interface ShellText {
  mainMenu: string; openMenu: string; closeMenu: string; helpTour: string; search: string; searchLabel: string;
  notifications: string; classic: string; signOut: string; yourSchool: string;
  /** Learners: opens the interest picker (docs/lms/INTEREST_PICKER.md). */
  myInterests: string;
}
const EN: ShellText = {
  mainMenu: 'Main menu', openMenu: 'Open menu', closeMenu: 'Close menu', helpTour: 'Help & tour', search: 'Search or jump to…',
  searchLabel: 'Search or jump to a page', notifications: 'Notifications', classic: 'Back to the classic design', signOut: 'Sign out', yourSchool: 'Your school', myInterests: 'My interests',
};
export const SHELL_TEXT_AR: ShellText = {
  mainMenu: 'القائمة الرئيسية', openMenu: 'فتح القائمة', closeMenu: 'إغلاق القائمة', helpTour: 'المساعدة والجولة', search: 'ابحث أو انتقل إلى…',
  searchLabel: 'ابحث أو انتقل إلى صفحة', notifications: 'الإشعارات', classic: 'العودة إلى التصميم الكلاسيكي', signOut: 'تسجيل الخروج', yourSchool: 'مدرستك', myInterests: 'اهتماماتي',
};

const initials = nameInitials;

export interface SparkShellProps {
  groups: NavGroup[];
  active: string;
  onNavigate: (id: string) => void;
  userName: string;
  /** Shown under the name and as the top bar's scope, e.g. "Teacher", "School admin". */
  roleLabel: string;
  scope?: 'student' | 'teacher' | 'school' | 'enara';
  onLogout: () => void;
  /** Bars that sit above the shell (LMS frame bar, preview banner). */
  banner?: React.ReactNode;
  /** Things beside the content (e.g. the AI assistant panel). */
  aside?: React.ReactNode;
  /** 'rtl' with Arabic text for the Saudi tools; the default is English, left to right. */
  dir?: 'ltr' | 'rtl';
  text?: ShellText;
  /** The product tour covers the main app's pages only. */
  showTour?: boolean;
  children: React.ReactNode;
}

export const SparkShell: React.FC<SparkShellProps> = ({
  groups, active, onNavigate, userName, roleLabel, scope = 'school', onLogout, banner, aside, dir = 'ltr', text = EN, showTour = true, children,
}) => {
  const t = text;
  const interestsOn = useInterestsAvailable(scope === 'student');
  useSparkFonts();
  const brand = useSchoolBrand();
  const [sideOpen, setSideOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => matchNav(groups, query).slice(0, 8), [groups, query]);
  const current = useMemo(() => groups.flatMap((g) => g.items).find((i) => i.id === active), [groups, active]);

  // Ctrl/⌘-K jumps to the search box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'Escape') { setMenuOpen(false); setSideOpen(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = (id: string) => { onNavigate(id); setSideOpen(false); setQuery(''); setSel(0); };
  const scopeClass = scope === 'school' ? 'inst' : scope === 'enara' ? 'ent' : '';
  const schoolName = scope === 'enara' ? 'ENARA' : brand?.name ?? t.yourSchool;

  return (
    <div className="spark sp-app" data-design="spark" dir={dir} lang={dir === 'rtl' ? 'ar' : undefined}>
      <div className={`sp-scrim${sideOpen ? ' open' : ''}`} onClick={() => setSideOpen(false)} />
      <aside className={`sp-side${sideOpen ? ' open' : ''}`} aria-label={t.mainMenu}>
        <div className="sp-brand">
          <EnaraLogo className="h-8 w-auto text-[#0b203c]" />
          <button type="button" className="sp-icon-btn sp-burger" style={{ marginInlineStart: 'auto' }} onClick={() => setSideOpen(false)} aria-label={t.closeMenu}><X size={18} /></button>
        </div>
        <div className="sp-ws">
          {brand?.logoDataUrl && scope !== 'enara'
            ? <img src={brand.logoDataUrl} alt="" style={{ width: 30, height: 30, objectFit: 'contain', borderRadius: 7 }} />
            : <span className="sq">{initials(schoolName)}</span>}
          <div style={{ minWidth: 0 }}>
            <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{schoolName}</b>
            <small>{roleLabel}</small>
          </div>
        </div>
        <nav className="sp-nav" data-tour="guide-menu">
          {groups.map((g, gi) => (
            <React.Fragment key={g.title ?? `g${gi}`}>
              {g.title && <div className="sp-nav-g">{g.title}</div>}
              {g.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button key={item.id} type="button" data-tour={item.id} data-nav={item.id}
                    aria-current={item.id === active ? 'page' : undefined} onClick={() => go(item.id)}>
                    <Icon size={17} />
                    <span style={{ flex: 1, minWidth: 0 }}>{item.label}</span>
                    {item.count ? <span className="sp-badge info">{item.count}</span> : null}
                  </button>
                );
              })}
            </React.Fragment>
          ))}
        </nav>
        {showTour && (
          <div className="sp-nav sp-foot">
            <button type="button" onClick={startTour} data-tour="tour-button"><Compass size={17} /><span>{t.helpTour}</span></button>
          </div>
        )}
      </aside>

      <div className="sp-main">
        {banner}
        <header className="sp-top">
          <button type="button" className="sp-icon-btn sp-burger" onClick={() => setSideOpen(true)} aria-label={t.openMenu}><Menu size={18} /></button>
          <span className="sp-crumbs">{current?.label ?? ''}</span>
          <span className={`sp-scope${scopeClass ? ` ${scopeClass}` : ''}`}>{roleLabel}</span>
          <div className="sp-search">
            <Search size={16} />
            <input ref={searchRef} value={query} placeholder={t.search} aria-label={t.searchLabel}
              role="combobox" aria-expanded={results.length > 0} aria-controls="sp-results"
              onChange={(e) => { setQuery(e.target.value); setSel(0); }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
                if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
                if (e.key === 'Enter' && results[sel]) go(results[sel].id);
                if (e.key === 'Escape') setQuery('');
              }} />
            <span className="sp-kbd" aria-hidden="true">⌘K</span>
            {results.length > 0 && (
              <div className="sp-results" id="sp-results" role="listbox">
                {results.map((r, i) => {
                  const Icon = r.icon;
                  return (
                    <button key={r.id} type="button" role="option" aria-selected={i === sel} onMouseDown={(e) => e.preventDefault()} onClick={() => go(r.id)}>
                      <Icon size={16} />{r.label}{r.group && <small>{r.group}</small>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {showTour && <ProductTour />}
          {scope === 'student' && <InterestsDialog />}
          <div className="sp-me">
            <button type="button" onClick={() => setMenuOpen((o) => !o)} aria-haspopup="menu" aria-expanded={menuOpen} data-tour="guide-account">
              <span className="sp-avatar">{initials(userName)}</span>
              <span className="who"><b>{userName}</b><span>{roleLabel}</span></span>
            </button>
            {menuOpen && (
              <div className="sp-menu" role="menu">
                {interestsOn && (
                  <button type="button" role="menuitem" data-testid="menu-interests" onClick={() => { setMenuOpen(false); openInterests(); }}>
                    <Heart size={16} /> {t.myInterests}
                  </button>
                )}
                <button type="button" role="menuitem" data-testid="design-classic" onClick={() => { setMenuOpen(false); setUiDesign('classic'); }}>
                  <LayoutTemplate size={16} /> {t.classic}
                </button>
                <hr />
                <button type="button" role="menuitem" className="danger" onClick={onLogout}><LogOut size={16} /> {t.signOut}</button>
              </div>
            )}
          </div>
        </header>
        <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
          <main className="sp-content" data-tour="guide-content">{children}</main>
          {aside}
        </div>
      </div>
    </div>
  );
};
