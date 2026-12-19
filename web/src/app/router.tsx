// Hash routes (#/t/..., #/r/..., #/edits/..., ...), so links to the page keep working. Old proposal links
// (#/proposals, #/p/12 and its forms, #/propose) go on to the same edit or form.
import { useEffect } from 'react';
import { useApp } from './state';
import { NotFound } from '@/components/mosaic';
import { A } from '@/components/mosaic';
import * as T from '@/pages/tables';
import * as P from '@/pages/edits';
import * as E from '@/pages/edit';
import * as U from '@/pages/accounts';

/** An old address: go on to its new one, in its place in history. */
function Redirect({ to }: { to: string }) {
  useEffect(() => { location.replace(to); }, [to]);
  return null;
}

export function Router() {
  const { route } = useApp();
  const { parts, params } = route;
  const n = (x?: string) => (/^\d+$/.test(x ?? '') ? Number(x) : NaN);
  // ?v= is a whole number from 1; anything else is a page that can't exist.
  const ver = (k: string) => { const x = params.get(k); return x === null || x === '' ? undefined : /^\d+$/.test(x) && Number(x) > 0 ? Number(x) : null; };
  const k = route.hash;
  const [a, b, c] = parts;
  const len = parts.length;
  const person = params.get('person');
  const saved = n(params.get('saved') ?? undefined);
  // Old addresses from when edits were proposals.
  if (a === 'proposals' && len === 1) return <Redirect to={`#/edits${person ? `?person=${encodeURIComponent(person)}` : ''}`} />;
  if (a === 'p' && !isNaN(n(b)) && (len === 2 || (len === 3 && (c === 'edit' || c === 'suggest' || c === 'update')))) return <Redirect to={`#/edits/${n(b)}`} />;
  if (a === 'propose' && len === 1) return <Redirect to={`#/edit-tables${params.get('mode') ? `?mode=${encodeURIComponent(params.get('mode')!)}` : ''}`} />;

  if (a === 'r' && b && !/^[0-9a-hjkmnp-tv-z]{10}$/.test(b)) return <NotFound why={`there’s no row “${b}”`} />;
  if (a === 'r' && len === 2 && ver('v') === null) return <NotFound why={`a row has no version “${params.get('v')}”`} next={<A href={`#/r/${b}`}>See the row as it is now</A>} />;
  if (len === 0) return <T.Home key={k} />;
  if (a === 't' && b && c === 'new' && len === 3) return <E.NewRowPage key={k} table={b} />;
  if (a === 't' && b && len === 2) return <T.TablePage key={k} name={b} q={params.get('q')} />;
  if (a === 'r' && b && c === 'edit' && len === 3) return <E.EditRowPage key={k} id={b} del={false} />;
  if (a === 'r' && b && c === 'delete' && len === 3) return <E.EditRowPage key={k} id={b} del />;
  if (a === 'r' && b && len === 2) return <T.RowPage key={k} id={b} v={ver('v') ?? undefined} saved={isNaN(saved) ? undefined : saved} />;
  if (a === 'edits' && !isNaN(n(b)) && len === 2) return <P.EditPage key={k} num={n(b)} saved={params.get('saved') === '1'} />;
  if (a === 'edits' && len === 1) return <P.EditsPage key={k} person={person} />;
  if (a === 'edit-tables' && len === 1) return <E.EditTablesPage key={k} mode={params.get('mode')} />;
  if ((a === 'signin' || a === 'signup') && len === 1) return <U.AuthPage key={k} kind={a} by={params.get('by')} />;
  if (a === 'verify' && len === 1) return <U.VerifyPage key={k} />;
  if (a === 'log' && len === 1) return <T.LogPage key={k} />;
  if (a === 'keys' && len === 1) return <U.KeysPage key={k} />;
  if (a === 'cli' && b && len === 2) return <U.CliPage key={k} code={b} />;
  if (a === 'account' && len === 1) return <U.AccountPage key={k} />;
  if (a === 'people' && b && len === 2) return <U.PersonPage key={k} id={b} />;
  if (a === 'commit' && !isNaN(n(b)) && len === 2) return <T.CommitPage key={k} seq={n(b)} />;
  return <NotFound />;
}
