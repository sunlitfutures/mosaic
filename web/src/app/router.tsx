// Hash routes (#/t/..., #/r/..., #/p/..., ...), so links to the page keep working.
import { useApp } from './state';
import { NotFound } from '@/components/mosaic';
import { A } from '@/components/mosaic';
import * as T from '@/pages/tables';
import * as P from '@/pages/proposals';
import * as E from '@/pages/propose';
import * as U from '@/pages/accounts';
import * as R from '@/pages/arbitration';

export function Router() {
  const { route } = useApp();
  const { parts, params } = route;
  const n = (x?: string) => (/^\d+$/.test(x ?? '') ? Number(x) : NaN);
  // ?v= and ?rev= are whole numbers from 1; anything else is a page that can't exist.
  const ver = (k: string) => { const x = params.get(k); return x === null || x === '' ? undefined : /^\d+$/.test(x) && Number(x) > 0 ? Number(x) : null; };
  const k = route.hash;
  const [a, b, c] = parts;
  const len = parts.length;
  if (a === 'r' && b && !/^[0-9a-hjkmnp-tv-z]{10}$/.test(b)) return <NotFound why={`there’s no row “${b}”`} />;
  if (a === 'r' && len === 2 && ver('v') === null) return <NotFound why={`a row has no version “${params.get('v')}”`} next={<A href={`#/r/${b}`}>See the row as it is now</A>} />;
  if (a === 'p' && len === 2 && !isNaN(n(b)) && ver('rev') === null) return <NotFound why={`#${b} has no revision “${params.get('rev')}”`} next={<A href={`#/p/${b}`}>See #{b} as it is now</A>} />;
  if (len === 0) return <T.Home key={k} />;
  if (a === 't' && b && c === 'new' && len === 3) return <E.NewRowPage key={k} table={b} />;
  if (a === 't' && b && len === 2) return <T.TablePage key={k} name={b} q={params.get('q')} />;
  if (a === 'r' && b && c === 'edit' && len === 3) return <E.EditRowPage key={k} id={b} del={false} />;
  if (a === 'r' && b && c === 'delete' && len === 3) return <E.EditRowPage key={k} id={b} del />;
  if (a === 'r' && b && len === 2) return <T.RowPage key={k} id={b} v={ver('v') ?? undefined} />;
  if (a === 'p' && !isNaN(n(b)) && c === 'suggest' && len === 3) return <E.SuggestPage key={k} num={n(b)} />;
  if (a === 'p' && !isNaN(n(b)) && c === 'edit' && len === 3) return <E.EditProposalPage key={k} num={n(b)} />;
  if (a === 'p' && !isNaN(n(b)) && c === 'update' && len === 3) return <E.UpdateSuggestionPage key={k} num={n(b)} />;
  if (a === 'p' && !isNaN(n(b)) && len === 2) return <P.ProposalPage key={k} num={n(b)} rev={ver('rev') ?? undefined} />;
  if (a === 'proposals' && len === 1) return <P.ProposalsPage key={k} state={params.get('state') ?? ''} person={params.get('person')} />;
  if (a === 'propose' && len === 1) return <E.ProposeTablesPage key={k} mode={params.get('mode')} />;
  if ((a === 'signin' || a === 'signup') && len === 1) return <U.AuthPage key={k} kind={a} by={params.get('by')} />;
  if (a === 'verify' && len === 1) return <U.VerifyPage key={k} />;
  if (a === 'log' && len === 1) return <T.LogPage key={k} />;
  if (a === 'keys' && len === 1) return <U.KeysPage key={k} />;
  if (a === 'cli' && b && len === 2) return <U.CliPage key={k} code={b} />;
  if (a === 'account' && len === 1) return <U.AccountPage key={k} />;
  if (a === 'people' && b && len === 2) return <U.PersonPage key={k} id={b} />;
  if (a === 'commit' && !isNaN(n(b)) && len === 2) return <T.CommitPage key={k} seq={n(b)} />;
  if (a === 'arbitration' && len === 1) return <R.ArbitrationPage key={k} item={params.get('item')} day={params.get('day')} />;
  return <NotFound />;
}
