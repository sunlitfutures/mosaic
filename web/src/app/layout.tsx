// The frame around every page: the header (name, Preview tag, nav, Offline, the account at the right),
// the stale bar under it, and the preview footer.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { PersonAvatar } from '@/components/mosaic';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useApp } from './state';

const NAV = [['tables', '#/', 'Tables'], ['edits', '#/edits', 'Edits'], ['log', '#/log', 'Log']] as const;
const navOf = (p0?: string) => ({ edits: 'edits', 'edit-tables': 'tables', log: 'log', commit: 'log' } as Record<string, string>)[p0 ?? ''] ?? (p0 === undefined || p0 === 't' || p0 === 'r' ? 'tables' : '');

export function Layout({ children }: { children: ReactNode }) {
  const { route, mode, offline, stale, refreshFromBar } = useApp();
  const on = navOf(route.parts[0]);
  const [acctErr, setAcctErr] = useState<string | null>(null);
  // The stale bar sits under the header, whose height changes when it wraps on a narrow screen.
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = header.current!;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--hdr', `${el.getBoundingClientRect().height}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div className="min-h-svh">
    <header ref={header} className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-8 px-4 sm:px-6">
        <a href="#/" className="text-foreground py-3 font-serif text-[24px] leading-none">Mosaic</a>
        {mode === 'preview' ? <Badge variant="outline" className="hidden sm:inline-flex">Preview</Badge> : null}
        <nav className="order-3 -mb-px flex w-full gap-6 sm:order-none sm:w-auto sm:self-stretch">
          {NAV.map(([k, href, label]) => <a key={k} href={href} aria-current={on === k ? 'page' : undefined}
            className={cn('flex items-center border-b-2 border-transparent py-2.5 text-sm text-muted-foreground transition-colors hover:text-foreground', on === k && 'border-foreground font-semibold text-foreground')}>{label}</a>)}
        </nav>
        <div className="ml-auto flex items-center gap-3 py-2">
          {offline ? <span className="text-muted-foreground flex items-center gap-1.5 text-sm" title="Mosaic can’t be reached right now; this page keeps trying"><span className="bg-muted-foreground size-2 rounded-full" />Offline, retrying</span> : null}
          <AccountMenu onError={setAcctErr} />
        </div>
      </div>
      {acctErr ? <p role="alert" className="text-destructive mx-auto max-w-5xl px-4 pb-2 text-sm sm:px-6">{acctErr}</p> : null}
    </header>
    {stale ? <div className="sticky top-[var(--hdr,57px)] z-10 flex items-center justify-center gap-3 border-b bg-muted px-4 py-2 text-sm">
      <span>This page changed.</span><Button size="sm" variant="outline" onClick={refreshFromBar}>Refresh</Button>
    </div> : null}
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">{children}</main>
    <footer className="text-muted-foreground mx-auto max-w-5xl px-4 pb-8 text-xs sm:px-6"><div className="border-t pt-6">Mosaic is an open record. Its data is in the public domain (CC0); its code is Apache 2.0. <a href="https://sunlitfutures.com/privacy/" className="underline underline-offset-2">Privacy</a></div></footer>
    {mode === 'preview' ? <footer className="text-muted-foreground mx-auto max-w-5xl px-4 pb-8 text-xs sm:px-6">Preview with example data. It will be reset before Mosaic opens.</footer> : null}
  </div>;
}

// Switching or signing out rarely fails; when it does, the header says so, since the menu has closed by then.
function AccountMenu({ onError }: { onError: (msg: string | null) => void }) {
  const { me, setMe, refresh } = useApp();
  if (!me.current) return <Button asChild variant="outline" size="sm"><a href="#/signin">Sign in</a></Button>;
  const cur = me.current;
  const act = async (fn: () => Promise<any>) => { try { setMe(await fn()); onError(null); refresh(); } catch (x: any) { onError(x.message); } };
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="outline" size="sm" className="max-w-[160px] gap-1.5 rounded-full pl-1 sm:max-w-[280px]">
        <PersonAvatar person={cur.id} name={cur.name} size={22} />
        <span className="truncate">{cur.name}{cur.admin ? ' · admin' : ''}</span>
        <ChevronDown className="opacity-60" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-64">
      {me.accounts.map((a) => <DropdownMenuItem key={a.id} className={cn('flex-wrap gap-x-1.5 gap-y-0', a.id === cur.id && 'font-semibold')} onSelect={() => a.id !== cur.id && act(() => api('switch', { account: a.id }))}>
        {a.name} <span className="text-muted-foreground text-xs font-normal">@{a.username}{a.admin ? ' · admin' : ''}</span>
      </DropdownMenuItem>)}
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild><a href="#/signin">Add another account</a></DropdownMenuItem>
      <DropdownMenuItem asChild><a href={`#/people/${cur.id}`}>Your page</a></DropdownMenuItem>
      <DropdownMenuItem asChild><a href={`#/edits?person=${cur.id}`}>My edits</a></DropdownMenuItem>
      <DropdownMenuItem asChild><a href="#/account">Your account</a></DropdownMenuItem>
      <DropdownMenuItem asChild><a href="#/keys">Keys for agents</a></DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => act(() => api('signout', {}))}>Sign out of {cur.name}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}
