import React from 'react';
import {
  Database,
  Image,
  ListChecks,
  Lock,
  MessageSquare,
  ScrollText,
  ShieldCheck,
  Sliders,
  Users,
  X,
  Zap,
} from 'lucide-react';

export type DashboardSection =
  | 'accounts'
  | 'publishing'
  | 'automation'
  | 'inbox'
  | 'oauth_setup'
  | 'vault'
  | 'queue'
  | 'logs'
  | 'architecture';

export interface SidebarItemMeta {
  id: DashboardSection;
  label: string;
  group: 'workspace' | 'config';
  badgeCount?: number;
}

interface SidebarNavProps {
  activeSection: DashboardSection;
  onSelectSection: (section: DashboardSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  accountsCount: number;
  activeTaskCount: number;
  userEmail?: string | null;
}

const SECTION_ICONS: Record<DashboardSection, React.FC<{ className?: string }>> = {
  accounts: Users,
  publishing: Image,
  automation: Zap,
  inbox: MessageSquare,
  oauth_setup: Sliders,
  vault: Lock,
  queue: ListChecks,
  logs: ScrollText,
  architecture: Database,
};

export const DASHBOARD_SECTION_TITLES: Record<DashboardSection, string> = {
  accounts: 'Accounts & OAuth Hub',
  publishing: 'Posts, Reels & Publishing',
  automation: 'Auto-DM & Keyword Rules',
  inbox: 'Live Inbox, Comments & Insights',
  oauth_setup: 'Meta OAuth & Webhooks Setup',
  vault: 'AES-256-GCM Token Vault',
  queue: 'Async Graph API Queues',
  logs: 'Activity & Webhook Logs',
  architecture: 'FastAPI & MySQL Architecture',
};

export const SidebarNav: React.FC<SidebarNavProps> = ({
  activeSection,
  onSelectSection,
  mobileOpen,
  onCloseMobile,
  accountsCount,
  activeTaskCount,
  userEmail,
}) => {
  const workspaceItems: SidebarItemMeta[] = [
    { id: 'accounts', label: 'Overview & Accounts', group: 'workspace', badgeCount: accountsCount },
    { id: 'publishing', label: 'Posts & Reels', group: 'workspace' },
    { id: 'automation', label: 'Auto-DM & Rules', group: 'workspace' },
    { id: 'inbox', label: 'Inbox & Insights', group: 'workspace' },
  ];

  const configItems: SidebarItemMeta[] = [
    { id: 'oauth_setup', label: 'OAuth & Webhooks', group: 'config' },
    { id: 'vault', label: 'Token Vault', group: 'config' },
    { id: 'queue', label: 'Task Queues', group: 'config', badgeCount: activeTaskCount },
    { id: 'logs', label: 'Activity Logs', group: 'config' },
    { id: 'architecture', label: 'Architecture', group: 'config' },
  ];

  const handleNavClick = (id: DashboardSection) => {
    onSelectSection(id);
    onCloseMobile();
  };

  const renderGroup = (title: string, items: SidebarItemMeta[]) => (
    <div className="space-y-1">
      <div className="px-3 py-1.5 text-[11px] font-medium text-slate-400 tracking-wide">
        {title}
      </div>
      <div className="space-y-0.5">
        {items.map((item) => {
          const Icon = SECTION_ICONS[item.id];
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id)}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-blue-400' : 'text-slate-400'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                <span
                  className={`font-mono tabular-nums text-[11px] ${
                    isActive ? 'text-blue-300' : 'text-slate-400'
                  }`}
                >
                  {item.badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  const sidebarContent = (
    <div className="h-full bg-[#0F172A] text-slate-100 flex flex-col border-r border-slate-800 w-64 select-none">
      {/* Sidebar Brand Header */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => handleNavClick('accounts')}
          className="flex items-center gap-2.5 text-left focus:outline-none"
        >
          <span className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4 text-white" />
          </span>
          <span className="text-base font-bold tracking-tight text-white font-display whitespace-nowrap">
            InstaPulse
          </span>
        </button>

        <button
          type="button"
          aria-label="Close navigation menu"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-md"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation Groups */}
      <nav
        aria-label="Dashboard Navigation"
        className="flex-1 overflow-y-auto px-3 py-4 space-y-6"
      >
        {renderGroup('Workspace', workspaceItems)}
        {renderGroup('Configuration & Security', configItems)}
      </nav>

      {/* Quiet Vault Identity Footer */}
      <div className="p-4 border-t border-slate-800 text-xs space-y-1 shrink-0">
        <div className="text-slate-200 font-medium truncate">
          {userEmail || 'Local Preview Mode'}
        </div>
        <div className="text-[11px] text-slate-400">
          Meta Graph API v22.0 · AES-256-GCM
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block shrink-0 w-64">
        <div className="fixed inset-y-0 left-0 w-64 z-30">{sidebarContent}</div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}
    </>
  );
};
