import { Globe, LogOut, Moon, Sun } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { useLanguage } from '../../hooks/useLanguage';
import { useTheme } from '../../hooks/useTheme';
import { canAcceptInvitation, ROLE_LABELS } from '../../security/permissions';

interface TopHeaderProps {
  activeView?: 'home' | 'invite';
  onNavigate?: (view: 'home' | 'invite') => void;
}

export function TopHeader({ activeView = 'home', onNavigate }: TopHeaderProps) {
  const { firebaseUser, profile, signOut } = useAuth();
  const { lang, t, toggleLanguage } = useLanguage();
  const { theme, toggleTheme } = useTheme();
  const showInviteNav = canAcceptInvitation(profile);

  return (
    <header className="w-full bg-white dark:bg-[#111E2E] border-b border-slate-200 dark:border-slate-800">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-6">
        {/* Zone 1: Brand mark */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="w-9 h-9 rounded-lg bg-[#10243A] dark:bg-[#1764FF] flex items-center justify-center shrink-0">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4 18V8.5L12 4L20 8.5V18"
                stroke="#FFFFFF"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M8.5 18V12.5L12 10.5L15.5 12.5V18"
                stroke="#08C99B"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <span className="text-lg font-bold tracking-tight text-[#10243A] dark:text-white whitespace-nowrap shrink-0">
            {t.brandName}
          </span>
        </div>

        {/* Zone 2: Single-line navigation links when authenticated */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
          {firebaseUser && profile && onNavigate ? (
            <>
              <button
                type="button"
                onClick={() => onNavigate('home')}
                className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                  activeView === 'home'
                    ? 'border-[#1764FF] text-[#10243A] dark:text-white font-semibold'
                    : 'border-transparent hover:text-[#10243A] dark:hover:text-white'
                }`}
              >
                {ROLE_LABELS[profile.role][lang]}
              </button>
              {showInviteNav && (
                <button
                  type="button"
                  onClick={() => onNavigate('invite')}
                  className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                    activeView === 'invite'
                      ? 'border-[#1764FF] text-[#10243A] dark:text-white font-semibold'
                      : 'border-transparent hover:text-[#10243A] dark:hover:text-white'
                  }`}
                >
                  {t.tabInvite}
                </button>
              )}
            </>
          ) : (
            <span className="text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
              {t.brandTagline}
            </span>
          )}
        </nav>

        {/* Zone 3: Language, Theme, and Sign Out action */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={toggleLanguage}
            aria-label={lang === 'ar' ? 'Switch to English' : 'التبديل إلى العربية'}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-[#10243A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{t.switchLang}</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'light' ? t.darkMode : t.lightMode}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-[#10243A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>

          {firebaseUser && (
            <button
              type="button"
              onClick={signOut}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-[#10243A] dark:bg-slate-800 text-white hover:bg-[#1A3554] dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t.signOutBtn}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
