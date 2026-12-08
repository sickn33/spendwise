import { useRef, useState } from 'react';
import {
    BarChart3,
    Ellipsis,
    FileText,
    Keyboard,
    LayoutDashboard,
    List,
    Moon,
    PiggyBank,
    Settings as SettingsIcon,
    Sun,
    Tag,
    Target
} from 'lucide-react';
import { QuickAddWidget } from './QuickAddWidget';
import { PAGES, PAGE_LABELS } from '../hooks/usePageRoute';

export type Page = 'dashboard' | 'transactions' | 'categories' | 'budgets' | 'savings' | 'reports' | 'comparison' | 'settings';

interface SidebarProps {
    currentPage: Page;
    onNavigate: (page: Page) => void;
    hrefFor?: (page: Page) => string;
    theme: 'dark' | 'light';
    onThemeToggle: () => void;
    onTransactionAdded?: () => void;
    onShowShortcuts?: () => void;
}

const PAGE_ICONS = {
    dashboard: LayoutDashboard,
    transactions: List,
    budgets: PiggyBank,
    savings: Target,
    reports: FileText,
    comparison: BarChart3,
    categories: Tag,
    settings: SettingsIcon,
};

export function Sidebar({ currentPage, onNavigate, hrefFor = page => `?page=${page}`, theme, onThemeToggle, onTransactionAdded, onShowShortcuts }: SidebarProps) {
    const [showUtilities, setShowUtilities] = useState(false);
    const moreButtonRef = useRef<HTMLButtonElement>(null);

    return (
        <aside className="sidebar-v2" onKeyDown={event => {
            if (event.key !== 'Escape' || !showUtilities || document.querySelector('dialog[open]')) return;
            event.preventDefault();
            setShowUtilities(false);
            moreButtonRef.current?.focus();
        }}>
            <div className="sidebar-primary">
                <div className="sidebar-masthead">
                    <div className="branding">
                        <div className="brand-mark"></div>
                        <div className="brand-name">SPENDWISE</div>
                    </div>
                    <div className="version-tag">
                        <span className="text-muted">v1.1.0</span>
                        <div className="version-divider"></div>
                        <span className="text-muted">STABLE</span>
                    </div>
                </div>

                <div className="sidebar-navigation">
                    <nav className="sidebar-nav" aria-label="Main navigation">
                        {PAGES.map((page, index) => {
                            const isActive = currentPage === page;
                            const Icon = PAGE_ICONS[page];
                            return (
                                <a
                                    key={page}
                                    className={`nav-item-v2 ${isActive ? 'active' : ''}`}
                                    href={hrefFor(page)}
                                    onClick={event => {
                                        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                                        event.preventDefault();
                                        setShowUtilities(false);
                                        onNavigate(page);
                                    }}
                                    aria-current={isActive ? 'page' : undefined}
                                    aria-keyshortcuts={`Alt+${index + 1}`}
                                >
                                    <Icon size={18} strokeWidth={isActive ? 2 : 1.5} />
                                    <span className="nav-label">{PAGE_LABELS[page]}</span>
                                    {isActive && <div className="active-dot"></div>}
                                </a>
                            );
                        })}
                    </nav>
                    <button
                        ref={moreButtonRef}
                        type="button"
                        className="sidebar-more nav-item-v2"
                        aria-expanded={showUtilities}
                        aria-controls="sidebar-utilities"
                        onClick={() => setShowUtilities(previous => !previous)}
                    >
                        <Ellipsis size={18} />
                        <span className="nav-label">More</span>
                    </button>
                </div>
            </div>

            <div id="sidebar-utilities" className={`sidebar-utilities ${showUtilities ? 'is-open' : ''}`}>
                <div className="sidebar-quick-add custom-scrollbar">
                    <QuickAddWidget variant="sidebar" onTransactionAdded={onTransactionAdded} />
                </div>

                <div className="sidebar-footer">
                    <button type="button" onClick={onThemeToggle} className="theme-toggle">
                        <span className="flex items-center gap-sm">
                            {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
                            <span className="font-mono text-[11px] text-muted font-bold">
                                {theme === 'dark' ? 'DARK MODE' : 'LIGHT MODE'}
                            </span>
                        </span>
                        <span className={`w-2 h-2 border border-ink ${theme === 'dark' ? 'bg-ink' : 'bg-paper'}`}></span>
                    </button>
                    {onShowShortcuts && (
                        <button type="button" onClick={onShowShortcuts} className="theme-toggle">
                            <span className="flex items-center gap-sm">
                                <Keyboard size={16} />
                                <span className="font-mono text-[11px] text-muted font-bold">Keyboard shortcuts</span>
                            </span>
                        </button>
                    )}
                </div>
            </div>
        </aside>
    );
}
